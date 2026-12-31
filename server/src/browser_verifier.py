"""Localhost-only headless browser verifier using Playwright.

Designed to be safe, bounded, and resilient:
- Allows ONLY http://localhost:* and http://127.0.0.1:* URLs.
- Gracefully handles missing Playwright / Chromium without crashing the server.
- Enforces hard overall (30s) and per-action (8s) timeouts with guaranteed cleanup.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional
from urllib.parse import urlparse

def _env_float(name: str, default: float, min_value: float = 1.0) -> float:
    raw = str(os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
        return val if val >= min_value else default
    except ValueError:
        return default


def _env_int(name: str, default: int, min_value: int = 1) -> int:
    raw = str(os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
        return val if val >= min_value else default
    except ValueError:
        return default


def _is_idle_timed_out(last_progress_ts: float, now_ts: float, idle_timeout_s: float) -> bool:
    """Return True only when no browser/planner progress occurred for idle_timeout_s seconds."""
    if idle_timeout_s <= 0:
        return False
    return (now_ts - last_progress_ts) >= idle_timeout_s


DEFAULT_OVERALL_TIMEOUT_S = _env_float("AI_BROWSER_OVERALL_TIMEOUT_S", 180.0, 5.0)
DEFAULT_SUBAGENT_IDLE_TIMEOUT_S = _env_float("AI_BROWSER_IDLE_TIMEOUT_S", 120.0, 5.0)
DEFAULT_SUBAGENT_TIMEOUT_S = _env_float("AI_BROWSER_OVERALL_TIMEOUT_S", 300.0, 5.0)
DEFAULT_ACTION_TIMEOUT_MS = _env_int("AI_BROWSER_ACTION_TIMEOUT_MS", 15000, 1000)
MAX_TEXT_EXCERPT_CHARS = 2000
MAX_CAPTURED_ERRORS = 50
ALLOWED_ACTIONS = ("click", "fill", "wait_for_selector", "press")
SUBAGENT_ACTIONS = (
    "navigate",
    "reload",
    "back",
    "forward",
    "click",
    "fill",
    "press",
    "hover",
    "select_option",
    "check",
    "uncheck",
    "scroll",
    "wait",
    "upload_file",
    "drag_and_drop",
    "resize_viewport",
    "evaluate",
    "get_network_requests",
    "get_console_logs",
    "new_tab",
    "switch_tab",
    "close_tab",
    "extract_dom_summary",
    "finish",
)

_ACTIVE_BROWSER_SUBAGENTS: Dict[str, asyncio.Event] = {}
_ACTIVE_BROWSER_SUBAGENT_ROOTS: Dict[str, str] = {}
import contextvars
_BROWSER_RUNTIME_CTX: contextvars.ContextVar[Optional[Dict[str, Any]]] = contextvars.ContextVar("_BROWSER_RUNTIME_CTX", default=None)


def extract_url_origin(url: str) -> str:
    """Validate localhost URL and return normalized host:port origin."""
    validated = validate_localhost_url(url)
    parsed = urlparse(validated)
    host = (parsed.hostname or "localhost").lower()
    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    return f"{host}:{port}"


async def _goto_with_cold_start_retry(
    target_page: Any,
    target_url: str,
    action_timeout_ms: int,
) -> Any:
    """Navigate with a generous initial timeout and one cold-start timeout retry."""
    initial_timeout = max(int(action_timeout_ms or 10000), 20000)
    try:
        return await target_page.goto(target_url, wait_until="domcontentloaded", timeout=initial_timeout)
    except Exception as exc:
        if _classify_navigation_error(exc) != "ERR_CONNECTION_TIMED_OUT":
            raise
        await asyncio.sleep(0.6)
        return await target_page.goto(target_url, wait_until="domcontentloaded", timeout=initial_timeout)


def _probe_http_ok(url: str, timeout: float = 0.6) -> bool:
    """Return True when a local HTTP URL responds with status < 400."""
    import urllib.request
    import urllib.error

    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(getattr(resp, "status", 200) or 200) < 400
    except urllib.error.HTTPError as err:
        return int(getattr(err, "code", 500) or 500) < 400
    except Exception:
        return False



def _detect_already_live_webroot_url(
    project_root: str,
    port_probe: Any = None,
    http_probe: Any = None,
) -> Optional[str]:
    """Detect if project_root sits under an htdocs/www root and is already live on localhost:80."""
    root_path = Path(str(project_root or "").strip())
    if not root_path.is_dir():
        return None
    parts = root_path.parts
    rel_parts: Optional[tuple[str, ...]] = None
    for idx, seg in enumerate(parts):
        if seg.lower() in ("htdocs", "www") and idx + 1 < len(parts):
            rel_parts = parts[idx + 1 :]
    if not rel_parts:
        return None
    check_port = port_probe or _probe_loopback_url
    if not check_port(80, 0.2):
        return None
    rel_url = "/".join(seg.strip("/") for seg in rel_parts if seg.strip("/"))
    if not rel_url:
        return None
    candidates: List[str] = []
    for doc_sub in ("web", "public"):
        if (root_path / doc_sub / "index.php").is_file() or (root_path / doc_sub / "index.html").is_file():
            candidates.append(f"http://localhost/{rel_url}/{doc_sub}/")
    candidates.append(f"http://localhost/{rel_url}/")
    check_http = http_probe or _probe_http_ok
    for cand in candidates:
        if check_http(cand):
            return cand
    return None


def register_browser_subagent_cancel(run_id: str, project_root: Optional[str] = None) -> asyncio.Event:
    ev = asyncio.Event()
    _ACTIVE_BROWSER_SUBAGENTS[run_id] = ev
    if project_root:
        _ACTIVE_BROWSER_SUBAGENT_ROOTS[run_id] = _norm_root_key(project_root)
    return ev


def unregister_browser_subagent_cancel(run_id: str) -> None:
    _ACTIVE_BROWSER_SUBAGENTS.pop(run_id, None)
    _ACTIVE_BROWSER_SUBAGENT_ROOTS.pop(run_id, None)


def request_browser_subagent_stop(
    run_id: Optional[str] = None,
    project_root: Optional[str] = None,
) -> Dict[str, Any]:
    """Signal one, project-scoped, or all active browser tester subagents to stop immediately."""
    stopped_ids: List[str] = []
    if run_id and run_id in _ACTIVE_BROWSER_SUBAGENTS:
        _ACTIVE_BROWSER_SUBAGENTS[run_id].set()
        stopped_ids.append(run_id)
    elif project_root:
        target_key = _norm_root_key(project_root)
        for rid, ev in list(_ACTIVE_BROWSER_SUBAGENTS.items()):
            if _ACTIVE_BROWSER_SUBAGENT_ROOTS.get(rid) == target_key:
                ev.set()
                stopped_ids.append(rid)
    elif not run_id:
        for rid, ev in list(_ACTIVE_BROWSER_SUBAGENTS.items()):
            ev.set()
            stopped_ids.append(rid)
    return {"ok": True, "stoppedRunIds": stopped_ids}


def validate_localhost_url(url: str) -> str:
    """Validate that url is strictly an http://localhost:* or http://127.0.0.1:* URL."""
    raw = str(url or "").strip()
    if not raw:
        raise ValueError("URL is required for browser verification.")
    parsed = urlparse(raw)
    scheme = (parsed.scheme or "").lower()
    if scheme != "http":
        raise ValueError(
            f"Blocked URL scheme '{scheme or 'missing'}': only http://localhost:* or http://127.0.0.1:* is allowed."
        )
    host = (parsed.hostname or "").lower()
    if host not in ("localhost", "127.0.0.1"):
        raise ValueError(
            f"Blocked non-localhost host '{host}': only localhost or 127.0.0.1 is allowed."
        )
    return raw


def _save_temp_screenshot(png_bytes: bytes) -> str:
    artifact_dir = Path(tempfile.gettempdir()) / "ai_help_agent_browser_artifacts"
    artifact_dir.mkdir(parents=True, exist_ok=True)
    file_path = artifact_dir / f"verify_{int(time.time() * 1000)}_{uuid.uuid4().hex[:8]}.png"
    file_path.write_bytes(png_bytes)
    try:
        now = time.time()
        existing = sorted(artifact_dir.glob("verify_*.png"), key=lambda p: p.stat().st_mtime, reverse=True)
        for idx, old_file in enumerate(existing):
            if idx >= 30 or (now - old_file.stat().st_mtime) > 86400:
                old_file.unlink(missing_ok=True)
    except Exception:
        pass
    return str(file_path)


def _ensure_staged_playwright_browsers_path() -> None:
    """Prefer staged repo/packaged playwright-browsers when PLAYWRIGHT_BROWSERS_PATH is unset."""
    if os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        return
    repo_staged = Path(__file__).resolve().parents[2] / "resources" / "playwright-browsers"
    try:
        if repo_staged.is_dir() and any(repo_staged.iterdir()):
            os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(repo_staged)
    except OSError:
        pass


async def _run_browser_session(
    url: str,
    actions: Optional[List[Dict[str, Any]]],
    capture_screenshot: bool,
    action_timeout_ms: int,
) -> Dict[str, Any]:
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        return {
            "ok": False,
            "available": False,
            "url": url,
            "finalUrl": url,
            "title": "",
            "consoleErrors": [],
            "httpErrors": [],
            "textExcerpt": "",
            "error": (
                "Playwright is not installed in this Python environment. "
                "Install it with: pip install playwright && playwright install chromium"
            ),
        }

    console_errors: List[str] = []
    http_errors: List[Dict[str, Any]] = []
    browser = None
    context = None
    page = None

    _ensure_staged_playwright_browsers_path()
    try:
        async with async_playwright() as p:
            try:
                from embedded_browser import launch_chromium_with_fallback
                browser = await launch_chromium_with_fallback(p, headless=True)
            except Exception as launch_exc:
                msg = str(launch_exc)
                if "Executable doesn't exist" in msg or "playwright install" in msg.lower():
                    return {
                        "ok": False,
                        "available": False,
                        "url": url,
                        "finalUrl": url,
                        "title": "",
                        "consoleErrors": [],
                        "httpErrors": [],
                        "textExcerpt": "",
                        "error": (
                            "Playwright Chromium browser is not installed. "
                            "Install it with: playwright install chromium"
                        ),
                    }
                raise

            context = await browser.new_context(viewport={"width": 1280, "height": 800})
            page = await context.new_page()
            page.set_default_timeout(action_timeout_ms)

            def _on_console(msg: Any) -> None:
                try:
                    if getattr(msg, "type", "") == "error" and len(console_errors) < MAX_CAPTURED_ERRORS:
                        console_errors.append(str(getattr(msg, "text", "") or "console.error"))
                except Exception:
                    pass

            def _on_pageerror(err: Any) -> None:
                if len(console_errors) < MAX_CAPTURED_ERRORS:
                    console_errors.append(f"pageerror: {err}")

            def _on_response(resp: Any) -> None:
                try:
                    status = int(getattr(resp, "status", 0) or 0)
                    if status >= 400 and len(http_errors) < MAX_CAPTURED_ERRORS:
                        http_errors.append({
                            "url": str(getattr(resp, "url", "")),
                            "status": status,
                            "statusText": str(getattr(resp, "status_text", "") or ""),
                        })
                except Exception:
                    pass

            page.on("console", _on_console)
            page.on("pageerror", _on_pageerror)
            page.on("response", _on_response)

            await _goto_with_cold_start_retry(page, url, action_timeout_ms)
            try:
                await page.wait_for_load_state("networkidle", timeout=min(4000, action_timeout_ms))
            except Exception:
                # Dev servers with HMR/websockets stay active; domcontentloaded is sufficient.
                pass

            for step in (actions or []):
                if not isinstance(step, dict):
                    continue
                action_type = str(step.get("type") or step.get("action") or "").strip().lower()
                selector = str(step.get("selector") or "").strip()
                if action_type not in ALLOWED_ACTIONS:
                    raise ValueError(f"Unsupported browser verification action '{action_type}'.")
                if not selector and action_type in ("click", "fill", "wait_for_selector", "press"):
                    raise ValueError(f"Browser action '{action_type}' requires a non-empty 'selector'.")

                if action_type == "click":
                    await page.click(selector, timeout=action_timeout_ms)
                elif action_type == "fill":
                    await page.fill(selector, str(step.get("value") or ""), timeout=action_timeout_ms)
                elif action_type == "wait_for_selector":
                    await page.wait_for_selector(selector, timeout=action_timeout_ms)
                elif action_type == "press":
                    key = str(step.get("key") or step.get("value") or "Enter")
                    await page.press(selector, key, timeout=action_timeout_ms)

            title = str(await page.title() or "")
            final_url = str(page.url or url)
            try:
                visible_text = await page.evaluate(
                    "() => (document.body && document.body.innerText ? document.body.innerText : '').trim()"
                )
            except Exception:
                visible_text = ""
            text_excerpt = str(visible_text or "")[:MAX_TEXT_EXCERPT_CHARS]

            screenshot_path: Optional[str] = None
            screenshot_b64: Optional[str] = None
            if capture_screenshot:
                png_bytes = await page.screenshot(type="png", full_page=False, timeout=action_timeout_ms)
                screenshot_path = _save_temp_screenshot(png_bytes)
                screenshot_b64 = base64.b64encode(png_bytes).decode("ascii")

            return {
                "ok": len(console_errors) == 0 and len(http_errors) == 0,
                "available": True,
                "url": url,
                "finalUrl": final_url,
                "title": title,
                "consoleErrors": console_errors,
                "httpErrors": http_errors,
                "consoleErrorCount": len(console_errors),
                "httpErrorCount": len(http_errors),
                "textExcerpt": text_excerpt,
                **({"screenshotPath": screenshot_path, "screenshotBase64": screenshot_b64} if screenshot_path else {}),
            }
    finally:
        for handle in (page, context, browser):
            if handle is not None:
                try:
                    await handle.close()
                except Exception:
                    pass


async def verify_in_browser(
    url: str,
    actions: Optional[List[Dict[str, Any]]] = None,
    capture_screenshot: bool = False,
    overall_timeout_s: float = DEFAULT_OVERALL_TIMEOUT_S,
    action_timeout_ms: int = DEFAULT_ACTION_TIMEOUT_MS,
) -> Dict[str, Any]:
    """Run a localhost-only headless browser verification with strict timeouts and cleanup."""
    validated_url = validate_localhost_url(url)
    timeout_s = max(1.0, float(overall_timeout_s or _env_float("AI_BROWSER_OVERALL_TIMEOUT_S", DEFAULT_OVERALL_TIMEOUT_S, 5.0)))
    per_action_ms = max(1000, int(action_timeout_ms or _env_int("AI_BROWSER_ACTION_TIMEOUT_MS", DEFAULT_ACTION_TIMEOUT_MS, 1000)))
    try:
        return await asyncio.wait_for(
            _run_browser_session(
                url=validated_url,
                actions=actions,
                capture_screenshot=bool(capture_screenshot),
                action_timeout_ms=per_action_ms,
            ),
            timeout=timeout_s,
        )
    except asyncio.TimeoutError:
        return {
            "ok": False,
            "available": True,
            "url": validated_url,
            "finalUrl": validated_url,
            "title": "",
            "consoleErrors": [f"Browser verification timed out after {timeout_s:.0f}s."],
            "httpErrors": [],
            "consoleErrorCount": 1,
            "httpErrorCount": 0,
            "textExcerpt": "",
            "error": f"Browser verification timed out after {timeout_s:.0f}s.",
        }


def _classify_navigation_error(exc: Exception) -> str:
    msg = str(exc or "")
    upper = msg.upper()
    if "ERR_CONNECTION_REFUSED" in upper:
        return "ERR_CONNECTION_REFUSED"
    if "ERR_CONNECTION_TIMED_OUT" in upper or "TIMEOUT" in upper:
        return "ERR_CONNECTION_TIMED_OUT"
    if "ERR_NAME_NOT_RESOLVED" in upper:
        return "ERR_NAME_NOT_RESOLVED"
    return msg[:300] or "NAVIGATION_ERROR"


async def _extract_dom_summary(page: Any) -> Dict[str, Any]:
    try:
        summary = await page.evaluate(
            r"""() => {
                const title = (document.title || '').trim().slice(0, 80);
                const url = window.location.href || '';
                const headings = Array.from(document.querySelectorAll('h1, h2'))
                    .map(h => (h.innerText || '').trim())
                    .filter(Boolean)
                    .slice(0, 4)
                    .map(t => t.slice(0, 60));
                const explicitStatuses = Array.from(document.querySelectorAll('[role="status"], [role="alert"], .status, .alert, .toast, .message, .error, .invalid-feedback'))
                    .map(n => (n.innerText || '').trim())
                    .filter(t => t && t.length <= 160);
                const paraStatuses = Array.from(document.querySelectorAll('p'))
                    .map(n => (n.innerText || '').trim())
                    .filter(t => t && t.length <= 120);
                const statusNodes = [];
                for (const s of [...explicitStatuses, ...paraStatuses]) {
                    if (!statusNodes.includes(s)) statusNodes.push(s);
                    if (statusNodes.length >= 5) break;
                }
                const alertErrors = Array.from(document.querySelectorAll('[role="alert"], [aria-invalid="true"], .error, .invalid-feedback'))
                    .map(n => (n.innerText || n.getAttribute('aria-errormessage') || '').trim())
                    .filter(Boolean)
                    .slice(0, 6);
                const interactive = [];
                const lines = [];
                const rawEls = Array.from(document.querySelectorAll('input, textarea, select, button, a, [role="button"], [role="tab"], canvas, iframe'));
                const scoredEls = [];
                for (let i = 0; i < rawEls.length; i++) {
                    const el = rawEls[i];
                    const rect = el.getBoundingClientRect();
                    if (rect.width === 0 && rect.height === 0) continue;
                    const tag = el.tagName.toLowerCase();
                    const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
                    const rawVal = isField ? String(el.value || '').trim() : '';
                    const txt = ((el.innerText || el.value || '') + '').trim().toLowerCase();
                    let score = 0;
                    if (el.closest('[role="dialog"], dialog[open], [aria-modal="true"], .modal.show')) score += 100;
                    if (el.closest('form, main, [role="main"]')) score += 40;
                    if (isField && (!rawVal || el.getAttribute('aria-invalid') === 'true')) score += 35;
                    else if (isField) score += 20;
                    if (tag === 'button' && (el.getAttribute('type') === 'submit' || /save|submit|add|next|prev|login|sign|confirm|continue|create/.test(txt))) score += 30;
                    if (el.getAttribute('role') === 'tab' || /page|next|prev/.test(txt)) score += 15;
                    if (el.closest('header, nav') && !el.closest('form, main')) score -= 10;
                    scoredEls.push({ el, score, idx: i });
                }
                scoredEls.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
                for (const { el } of scoredEls.slice(0, 28)) {
                    const tag = el.tagName.toLowerCase();
                    const type = el.getAttribute('type') || '';
                    const id = el.id || '';
                    const name = el.getAttribute('name') || '';
                    const dataField = el.getAttribute('data-field') || '';
                    const dataScalar = el.getAttribute('data-scalar') || '';
                    const placeholder = el.getAttribute('placeholder') || '';
                    const ariaLabel = el.getAttribute('aria-label') || '';
                    const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ').trim();
                    let labelEl = el.closest('label');
                    if (!labelEl && id) {
                        try { labelEl = document.querySelector('label[for="' + esc(id) + '"]'); } catch (_) {}
                    }
                    let labelText = labelEl ? ((labelEl.innerText || '').split('\n')[0] || '').trim().slice(0, 32) : '';
                    if (!labelText) {
                        const labelledBy = el.getAttribute('aria-labelledby') || '';
                        if (labelledBy) {
                            const refEl = document.getElementById(labelledBy.split(/\s+/)[0]);
                            if (refEl) labelText = (refEl.innerText || '').trim().slice(0, 32);
                        }
                    }
                    const text = ((el.innerText || el.value || '') + '').trim().slice(0, 50);
                    const href = el.getAttribute('href') || '';
                    const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
                    let exactSelector = tag;
                    if (id) {
                        exactSelector = '#' + id;
                    } else if (name) {
                        exactSelector = tag + '[name="' + esc(name) + '"]';
                    } else if (dataField) {
                        const baseSel = tag + '[data-field="' + esc(dataField) + '"]';
                        const matches = document.querySelectorAll(baseSel);
                        if (matches.length > 1) {
                            const idx = Array.from(matches).indexOf(el);
                            exactSelector = baseSel + ' (row ' + Math.max(0, idx) + ')';
                        } else {
                            exactSelector = baseSel;
                        }
                    } else if (dataScalar) {
                        exactSelector = tag + '[data-scalar="' + esc(dataScalar) + '"]';
                    } else if (isField && labelText) {
                        const baseLblSel = 'label:has-text("' + esc(labelText) + '") ' + tag;
                        const lblMatches = Array.from(document.querySelectorAll('label')).filter(l => (l.innerText || '').includes(labelText));
                        if (lblMatches.length > 1 && labelEl) {
                            const idx = lblMatches.indexOf(labelEl);
                            exactSelector = baseLblSel + ' (row ' + Math.max(0, idx) + ')';
                        } else {
                            exactSelector = baseLblSel;
                        }
                    } else if (isField && placeholder) {
                        exactSelector = tag + '[placeholder="' + esc(placeholder) + '"]';
                    } else if (tag === 'button' && type === 'submit') {
                        exactSelector = 'button[type="submit"]';
                    } else if (tag === 'button' && text) {
                        exactSelector = 'button:has-text("' + esc(text) + '")';
                    }
                    const rawVal = isField ? String(el.value || '').trim() : '';
                    const valNote = isField ? (rawVal ? ('val="' + rawVal.slice(0, 24) + '"') : 'EMPTY') : '';
                    const boxRect = (tag === 'canvas' || tag === 'iframe') ? el.getBoundingClientRect() : null;
                    const boxHint = boxRect
                        ? ('center=(' + Math.round(boxRect.left + boxRect.width / 2) + ',' + Math.round(boxRect.top + boxRect.height / 2) + ') box=' + Math.round(boxRect.width) + 'x' + Math.round(boxRect.height))
                        : '';
                    interactive.push({ tag, type, id, name, dataField, placeholder, ariaLabel, label: labelText, selector: exactSelector, value: rawVal, text, href });
                    const meta = [
                        type ? ('type=' + type) : '',
                        (labelText || ariaLabel || placeholder) ? ('label="' + (labelText || ariaLabel || placeholder) + '"') : '',
                        valNote,
                        boxHint,
                        href ? ('href="' + href.slice(0, 32) + '"') : '',
                    ].filter(Boolean).join(' ');
                    lines.push(exactSelector + (meta ? (' [' + meta + ']') : '') + (!isField && text ? (' "' + text + '"') : ''));
                }
                const fullBodyText = (document.body && document.body.innerText ? document.body.innerText : '').trim();
                const text = fullBodyText.slice(0, 600);
                const fullTextForValidation = fullBodyText.slice(0, 6000);
                const digestParts = [
                    title ? `Title: ${title}` : '',
                    `URL: ${url}`,
                    headings.length ? `Headings: ${headings.join(' | ')}` : '',
                    statusNodes.length ? `Status: ${statusNodes.join(' | ')}` : '',
                    lines.length ? `Interactive:\n${lines.join('\n')}` : '',
                ].filter(Boolean);
                const digest = digestParts.join('\n').slice(0, 1400);
                return { title, url, textExcerpt: text, fullTextForValidation, alertErrors, statusText: statusNodes.join(' | '), interactiveElements: interactive, digest };
            }"""
        )
        if isinstance(summary, dict):
            try:
                frames = [f for f in (getattr(page, "frames", None) or []) if f is not getattr(page, "main_frame", None)]
                if frames and len(str(summary.get("digest") or "")) < 1200:
                    frame_notes: List[str] = []
                    for f_idx, fr in enumerate(frames[:2]):
                        try:
                            fr_items = await fr.evaluate(
                                """() => Array.from(document.querySelectorAll('input, textarea, select, button, a'))
                                    .slice(0, 5)
                                    .map(el => {
                                        const t = el.tagName.toLowerCase();
                                        const id = el.id ? '#' + el.id : (el.getAttribute('name') ? t + '[name="' + el.getAttribute('name') + '"]' : t);
                                        const txt = ((el.innerText || el.placeholder || el.value || '') + '').trim().slice(0, 28);
                                        return txt ? (id + ' "' + txt + '"') : id;
                                    })"""
                            )
                            if isinstance(fr_items, list) and fr_items:
                                fr_label = str(getattr(fr, "name", "") or f"iframe-{f_idx}")[:24]
                                frame_notes.append(f"[{fr_label}] " + ", ".join(str(x) for x in fr_items))
                        except Exception:
                            continue
                    if frame_notes:
                        combined_digest = (str(summary.get("digest") or "") + "\nFrames:\n" + "\n".join(frame_notes)).strip()
                        summary["digest"] = combined_digest[:1400]
            except Exception:
                pass
            return summary
        return {"title": "", "url": "", "textExcerpt": "", "interactiveElements": [], "digest": ""}
    except Exception as dom_exc:
        print(f"[DOM_SUMMARY_ERR] {type(dom_exc).__name__}: {dom_exc}", flush=True)
        return {"title": "", "url": str(getattr(page, "url", "") or ""), "textExcerpt": "", "interactiveElements": [], "digest": ""}


_OVERLAY_SEQ = 0


def _next_overlay_seq() -> int:
    global _OVERLAY_SEQ
    _OVERLAY_SEQ += 1
    return _OVERLAY_SEQ


def _page_viewport_dims(page: Any) -> tuple[int, int]:
    try:
        vp = getattr(page, "viewport_size", None)
        if isinstance(vp, dict):
            w = int(vp.get("width") or 1280)
            h = int(vp.get("height") or 800)
            if w > 0 and h > 0:
                return w, h
    except Exception:
        pass
    return 1280, 800


def _build_agent_overlay_payload(
    *,
    active: bool,
    phase: str = "thinking",
    label: str = "",
    target_box: Optional[Dict[str, float]] = None,
    click_point: Optional[Dict[str, float]] = None,
    viewport_w: int = 1280,
    viewport_h: int = 800,
    elapsed_sec: Optional[int] = None,
    pending_url: Optional[str] = None,
    seq: Optional[int] = None,
) -> Dict[str, Any]:
    if not active:
        return {"active": False, "seq": seq if seq is not None else _next_overlay_seq()}
    payload: Dict[str, Any] = {
        "active": True,
        "phase": phase,
        "label": str(label or "")[:120],
        "viewportW": int(viewport_w or 1280),
        "viewportH": int(viewport_h or 800),
        "seq": seq if seq is not None else _next_overlay_seq(),
    }
    if target_box:
        payload["targetBox"] = {
            "x": round(float(target_box.get("x", 0)), 1),
            "y": round(float(target_box.get("y", 0)), 1),
            "width": round(float(target_box.get("width", 0)), 1),
            "height": round(float(target_box.get("height", 0)), 1),
        }
    if click_point:
        payload["clickPoint"] = {
            "x": round(float(click_point.get("x", 0)), 1),
            "y": round(float(click_point.get("y", 0)), 1),
        }
    if elapsed_sec is not None:
        payload["elapsedSec"] = max(0, int(elapsed_sec))
    if pending_url:
        payload["pendingUrl"] = str(pending_url)[:300]
    return payload


async def _emit_agent_overlay(project_root: Optional[str], payload: Dict[str, Any]) -> None:
    try:
        from embedded_browser import EMBEDDED_BROWSER
        await EMBEDDED_BROWSER.broadcast_overlay(project_root, payload)
    except Exception:
        pass


async def _emit_subagent_frame(
    page: Any,
    on_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]],
    run_id: str,
    cursor: Optional[Dict[str, Any]] = None,
    load_error: Optional[str] = None,
) -> Optional[str]:
    if not on_event:
        return None
    try:
        jpg_bytes = await page.screenshot(type="jpeg", quality=70, full_page=False, timeout=5000)
        b64 = base64.b64encode(jpg_bytes).decode("ascii")
    except Exception:
        b64 = ""
    try:
        title = str(await page.title() or "")
    except Exception:
        title = ""
    raw_u = str(getattr(page, "url", "") or "")
    if raw_u.startswith("chrome-error://"):
        raw_u = ""
    vw_frame, vh_frame = _page_viewport_dims(page)
    await on_event({
        "type": "browser_subagent_frame",
        "runId": run_id,
        "url": raw_u,
        "title": title,
        "imageBase64": b64,
        "viewport": {"width": vw_frame, "height": vh_frame},
        "cursor": cursor,
        "loadError": load_error,
    })
    return b64 or None


async def _resolve_locator_in_scope(
    scope: Any,
    clean_sel: str,
    key_hint: str,
    step: Dict[str, Any],
    action_type: str,
) -> Optional[Any]:
    if clean_sel:
        try:
            cand = scope.locator(clean_sel).first
            if await cand.count() > 0:
                return cand
        except Exception:
            pass
    if key_hint:
        for fb_sel in (
            f'[data-field="{key_hint}"]',
            f'#{key_hint}',
            f'[id*="{key_hint}" i]',
            f'[placeholder*="{key_hint}" i]',
            f'[name="{key_hint}"]',
            f'[data-scalar="{key_hint}"]',
        ):
            try:
                cand = scope.locator(fb_sel).first
                if await cand.count() > 0:
                    return cand
            except Exception:
                pass
        try:
            cand = scope.get_by_label(re.compile(re.escape(key_hint), re.I)).first
            if await cand.count() > 0:
                return cand
        except Exception:
            pass
        if action_type == "click":
            for getter in (
                lambda: scope.get_by_role("button", name=re.compile(re.escape(key_hint), re.I)).first,
                lambda: scope.get_by_text(re.compile(re.escape(key_hint), re.I)).first,
            ):
                try:
                    cand = getter()
                    if await cand.count() > 0:
                        return cand
                except Exception:
                    pass
    return None


async def _resolve_fallback_locator(
    page: Any,
    selector: str,
    step: Dict[str, Any],
    action_type: str = "fill",
) -> Any:
    """Resolve a Playwright locator with smart attribute/label/iframe fallbacks when CSS selectors miss."""
    clean_sel = re.sub(r"\s*\(row\s+\d+\)\s*$", "", str(selector or "")).strip()
    key_hint = ""
    m_key = re.search(
        r'(?:name|data-field|data-scalar|id|label|placeholder|aria-label)\s*=\s*["\']?([A-Za-z0-9_.-]+)',
        clean_sel,
    )
    if m_key:
        key_hint = m_key.group(1)
    elif clean_sel and re.fullmatch(r"#?[A-Za-z0-9_.-]+", clean_sel):
        key_hint = clean_sel.lstrip("#")
    elif step.get("name"):
        key_hint = str(step["name"]).strip()
    elif step.get("text"):
        key_hint = str(step["text"]).strip()
    elif step.get("label"):
        key_hint = str(step["label"]).strip()

    frame_sel = str(step.get("frame") or step.get("frameSelector") or "").strip()
    if frame_sel and hasattr(page, "frame_locator"):
        try:
            floc = page.frame_locator(frame_sel)
            resolved = await _resolve_locator_in_scope(floc, clean_sel, key_hint, step, action_type)
            if resolved is not None:
                return resolved
        except Exception:
            pass

    resolved = await _resolve_locator_in_scope(page, clean_sel, key_hint, step, action_type)
    if resolved is not None:
        return resolved

    for fr in (getattr(page, "frames", None) or [])[1:4]:
        try:
            resolved = await _resolve_locator_in_scope(fr, clean_sel, key_hint, step, action_type)
            if resolved is not None:
                return resolved
        except Exception:
            continue

    if step.get("label"):
        return page.get_by_label(str(step["label"]), exact=False).first
    if step.get("placeholder"):
        return page.get_by_placeholder(str(step["placeholder"]), exact=False).first
    if action_type == "click" and step.get("text"):
        return page.get_by_text(str(step["text"]), exact=False).first
    return page.locator(clean_sel).first if clean_sel else page.locator("input, textarea").first


def _extract_validation_errors(dom_summary: Dict[str, Any]) -> List[str]:
    """Detect unresolved visible validation/error messages even if stale success text also appears."""
    alert_errors = [str(e).strip() for e in (dom_summary.get("alertErrors") or []) if str(e).strip()]
    full_text = str(dom_summary.get("fullTextForValidation") or dom_summary.get("textExcerpt") or "")
    val_re = re.compile(
        r"(?:\bis\s+required\b|\bmust\s+contain\b|\bmust\s+be\b|\bcannot\s+be\s+empty\b|\bfailed\s+to\b|\bvalidation\s+error\b|\binvalid\s+(?:input|value|number|field)\b)",
        re.I,
    )
    found: List[str] = []
    for err in alert_errors:
        if err not in found:
            found.append(err[:200])
            if len(found) >= 5:
                return found
    for raw_line in full_text.splitlines():
        line = raw_line.strip()
        if line and val_re.search(line) and line not in found:
            found.append(line[:200])
            if len(found) >= 5:
                break
    return found


async def _capture_compressed_screenshot_b64(page: Any, quality: int = 65) -> Optional[str]:
    """Capture a compact JPEG data URL for multimodal vision inspection."""
    try:
        jpg_bytes = await page.screenshot(type="jpeg", quality=max(40, min(85, int(quality))), full_page=False, timeout=4000)
        if not jpg_bytes:
            return None
        return f"data:image/jpeg;base64,{base64.b64encode(jpg_bytes).decode('ascii')}"
    except Exception:
        return None


async def _inspect_dom_layout_issues(page: Any) -> List[Dict[str, str]]:
    """Detect layout overlap, clipped/overflowing text, horizontal overflow, and off-screen controls."""
    try:
        issues = await page.evaluate(
            r"""() => {
                const found = [];
                const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
                const vh = window.innerHeight || document.documentElement.clientHeight || 800;
                const docW = document.documentElement.scrollWidth || vw;
                if (docW > vw + 8) {
                    found.push({
                        severity: 'medium',
                        type: 'horizontal_overflow',
                        area: 'document',
                        description: `Page scrollWidth (${docW}px) exceeds viewport width (${vw}px).`,
                    });
                }
                const primaryNodes = Array.from(document.querySelectorAll('h1, h2, h3, button, input, select, textarea, a, [role="button"]'));
                const footerNodes = Array.from(document.querySelectorAll('footer a, footer span, footer p, .footer a, .footer span, .footer p')).filter((el) => el.children.length === 0 && (el.innerText || '').trim().length > 0);
                const seenNodes = new Set();
                const rawNodes = [];
                for (const el of primaryNodes.concat(footerNodes)) {
                    if (!seenNodes.has(el)) {
                        seenNodes.add(el);
                        rawNodes.push(el);
                    }
                }
                rawNodes.sort((a, b) => {
                    const ra = a.getBoundingClientRect();
                    const rb = b.getBoundingClientRect();
                    const inA = ra.top >= 0 && ra.top <= vh ? 0 : 1;
                    const inB = rb.top >= 0 && rb.top <= vh ? 0 : 1;
                    return inA - inB;
                });
                const nodes = rawNodes.slice(0, 110);
                const boxes = [];
                for (const el of nodes) {
                    const style = window.getComputedStyle(el);
                    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) continue;
                    const label = (el.innerText || el.getAttribute('name') || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 32);
                    if (r.right < -2 || r.left > vw + 2 || r.bottom < -2) {
                        found.push({
                            severity: 'high',
                            type: 'offscreen_control',
                            area: label || el.tagName.toLowerCase(),
                            description: `Element "${label}" is positioned off-screen (${Math.round(r.left)}, ${Math.round(r.top)}).`,
                        });
                    }
                    const isIntentionalEllipsis = style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap';
                    if (!isIntentionalEllipsis && (style.overflow === 'hidden' || style.overflowX === 'hidden' || style.overflow === 'clip') && (el.scrollWidth > el.clientWidth + 6 || el.scrollHeight > el.clientHeight + 6)) {
                        found.push({
                            severity: 'high',
                            type: 'clipped_text',
                            area: label || el.tagName.toLowerCase(),
                            description: `Element "${label}" clips content (${el.scrollWidth}x${el.scrollHeight} inside ${el.clientWidth}x${el.clientHeight}).`,
                        });
                    }
                    boxes.push({ el, r, label });
                }
                for (let i = 0; i < boxes.length && found.length < 8; i++) {
                    for (let j = i + 1; j < boxes.length && found.length < 8; j++) {
                        const a = boxes[i], b = boxes[j];
                        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
                        const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
                        const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
                        if (ox > 8 && oy > 8) {
                            found.push({
                                severity: 'high',
                                type: 'overlap',
                                area: `${a.label} / ${b.label}`,
                                description: `Elements "${a.label}" and "${b.label}" overlap by ${Math.round(ox)}x${Math.round(oy)}px.`,
                            });
                            continue;
                        }
                        if (oy > 6) {
                            const hGap = Math.max(a.r.left, b.r.left) - Math.min(a.r.right, b.r.right);
                            const sharedGroup = a.el.closest('.input-group, .btn-group, [role="group"]') && a.el.closest('.input-group, .btn-group, [role="group"]') === b.el.closest('.input-group, .btn-group, [role="group"]');
                            if (hGap >= -2 && hGap <= 2 && !(sharedGroup && hGap >= 0)) {
                                found.push({
                                    severity: 'medium',
                                    type: 'cramped_spacing',
                                    area: `${a.label} / ${b.label}`,
                                    description: `Controls "${a.label}" and "${b.label}" are touching/cramped (${Math.round(hGap)}px horizontal gap).`,
                                });
                            }
                        }
                    }
                }
                const inputs = boxes.filter((b) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(b.el.tagName));
                if (inputs.length >= 2 && found.length < 8) {
                    const rowTopBuckets = new Map();
                    for (const inp of inputs) {
                        const tBucket = Math.round(inp.r.top / 8) * 8;
                        rowTopBuckets.set(tBucket, (rowTopBuckets.get(tBucket) || 0) + 1);
                    }
                    const hasMultiColRows = Array.from(rowTopBuckets.values()).some((c) => c >= 2);
                    const leftBuckets = [];
                    for (const inp of inputs) {
                        const l = Math.round(inp.r.left);
                        if (!leftBuckets.some((b) => Math.abs(b - l) <= 10)) leftBuckets.push(l);
                    }
                    if (!hasMultiColRows && leftBuckets.length >= 3) {
                        found.push({
                            severity: 'medium',
                            type: 'alignment_glitch',
                            area: 'form_inputs',
                            description: `Form inputs are unevenly aligned across ${leftBuckets.length} horizontal offsets (wrapping/inline crowding).`,
                        });
                    }
                }
                return found.slice(0, 8);
            }"""
        )
        return [i for i in (issues or []) if isinstance(i, dict)]
    except Exception:
        return []


def _ensure_localhost_after_nav(page: Any) -> None:
    cur_url = str(getattr(page, "url", "") or "").strip()
    if cur_url and cur_url != "about:blank" and not cur_url.startswith("chrome-error://"):
        validate_localhost_url(cur_url)


async def _execute_subagent_step(
    page: Any,
    step: Dict[str, Any],
    action_timeout_ms: int,
    on_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]],
    run_id: str,
    project_root: Optional[str] = None,
) -> Dict[str, Any]:
    runtime_ctx = _BROWSER_RUNTIME_CTX.get()
    if "type" in step and "action" not in step:
        step["action"] = step.get("type")
    action_type = str(step.get("action") or step.get("type") or "").strip().lower()
    if not action_type:
        if step.get("url"):
            action_type = "navigate"
        elif "value" in step:
            action_type = "fill"
        elif step.get("selector") or step.get("text") or ("x" in step and "y" in step):
            action_type = "click"
        elif step.get("report") or step.get("summary"):
            action_type = "finish"
        else:
            return {"skipped": "empty action", "ok": False}
    if action_type not in SUBAGENT_ACTIONS:
        raise ValueError(f"Unsupported browser subagent action '{action_type}'.")

    if action_type == "finish":
        return {"finished": True, "report": step.get("report") or step.get("summary") or ""}

    if action_type == "navigate":
        nav_url = validate_localhost_url(str(step.get("url") or ""))
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": f"Navigate to {nav_url}...",
            })
        await _goto_with_cold_start_retry(page, nav_url, action_timeout_ms)
        _ensure_localhost_after_nav(page)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"navigated": nav_url}

    if action_type == "reload":
        hard_reload = bool(step.get("hard") or step.get("hardReload"))
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": "Hard reloading page..." if hard_reload else "Reloading page...",
            })
        if hard_reload:
            try:
                cdp = await page.context.new_cdp_session(page)
                await cdp.send("Page.reload", {"ignoreCache": True})
                await page.wait_for_load_state("domcontentloaded", timeout=action_timeout_ms)
            except Exception:
                await page.reload(wait_until="domcontentloaded", timeout=action_timeout_ms)
        else:
            await page.reload(wait_until="domcontentloaded", timeout=action_timeout_ms)
        _ensure_localhost_after_nav(page)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"reloaded": True, "hard": hard_reload}

    if action_type == "back":
        await page.go_back(wait_until="domcontentloaded", timeout=action_timeout_ms)
        _ensure_localhost_after_nav(page)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"navigatedBack": True}

    if action_type == "forward":
        await page.go_forward(wait_until="domcontentloaded", timeout=action_timeout_ms)
        _ensure_localhost_after_nav(page)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"navigatedForward": True}

    if action_type == "scroll":
        dx = float(step.get("deltaX") or step.get("x") or 0)
        dy = float(step.get("deltaY") or step.get("y") or 400)
        await page.mouse.wheel(dx, dy)
        await asyncio.sleep(0.12)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"scrolled": {"dx": dx, "dy": dy}}

    if action_type == "wait":
        wait_sel = str(step.get("selector") or "").strip()
        load_state = str(step.get("loadState") or "").strip().lower()
        if wait_sel:
            await page.wait_for_selector(wait_sel, timeout=action_timeout_ms)
            return {"waitedSelector": wait_sel}
        if load_state in ("networkidle", "domcontentloaded", "load"):
            await page.wait_for_load_state(load_state, timeout=action_timeout_ms)
            return {"waitedLoadState": load_state}
        ms = max(50, min(5000, int(step.get("ms") or 500)))
        await asyncio.sleep(ms / 1000.0)
        return {"waitedMs": ms}

    if action_type == "resize_viewport":
        vw_new = max(320, min(3840, int(step.get("width") or 1280)))
        vh_new = max(240, min(2160, int(step.get("height") or 800)))
        await page.set_viewport_size({"width": vw_new, "height": vh_new})
        await asyncio.sleep(0.1)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"resized": {"width": vw_new, "height": vh_new}}

    if action_type == "evaluate":
        expr = str(step.get("script") or step.get("expression") or step.get("js") or "").strip()
        if not expr:
            raise ValueError("evaluate requires 'script' or 'expression'.")
        if len(expr) > 4000:
            raise ValueError("evaluate script exceeds 4000-char limit.")
        eval_res = await page.evaluate(expr)
        try:
            eval_json = json.dumps(eval_res, ensure_ascii=False, default=str)
        except Exception:
            eval_json = str(eval_res)
        if len(eval_json) > 4000:
            eval_json = eval_json[:3997] + "..."
        return {"evaluated": True, "result": eval_json}

    if action_type == "get_network_requests":
        reqs = list((runtime_ctx or {}).get("network_requests") or [])
        flt = str(step.get("filter") or "").strip().lower()
        if flt:
            reqs = [r for r in reqs if flt in str(r.get("url") or "").lower() or flt in str(r.get("method") or "").lower()]
        return {"networkRequests": reqs[-40:], "count": len(reqs)}

    if action_type == "get_console_logs":
        logs = list((runtime_ctx or {}).get("console_logs") or [])
        return {"consoleLogs": logs[-40:], "count": len(logs)}

    if action_type == "new_tab":
        tab_url = validate_localhost_url(str(step.get("url") or ""))
        new_pg = await page.context.new_page()
        new_pg.set_default_timeout(action_timeout_ms)
        attach_fn = (runtime_ctx or {}).get("attach_page_hooks")
        if callable(attach_fn):
            attach_fn(new_pg)
        await _goto_with_cold_start_retry(new_pg, tab_url, action_timeout_ms)
        _ensure_localhost_after_nav(new_pg)
        if isinstance(runtime_ctx, dict):
            runtime_ctx["active_page"] = new_pg
        await _emit_subagent_frame(new_pg, on_event, run_id)
        return {"openedTab": tab_url, "tabCount": len(page.context.pages)}

    if action_type == "switch_tab":
        pages = list(page.context.pages)
        url_sub = str(step.get("urlContains") or step.get("url") or "").strip().lower()
        idx_raw = step.get("index")
        chosen = None
        if url_sub:
            chosen = next((p for p in pages if url_sub in str(getattr(p, "url", "") or "").lower()), None)
        elif isinstance(idx_raw, int) and 0 <= idx_raw < len(pages):
            chosen = pages[idx_raw]
        elif len(pages) > 1:
            chosen = pages[-1]
        if chosen is None:
            return {"skipped": "No matching tab found.", "ok": False}
        try:
            await chosen.bring_to_front()
        except Exception:
            pass
        if isinstance(runtime_ctx, dict):
            runtime_ctx["active_page"] = chosen
        await _emit_subagent_frame(chosen, on_event, run_id)
        return {"switchedTab": str(getattr(chosen, "url", "") or "")}

    if action_type == "close_tab":
        pages = list(page.context.pages)
        if len(pages) <= 1:
            return {"skipped": "Cannot close the only open tab.", "ok": False}
        await page.close()
        remaining = list(page.context.pages)
        fallback_pg = remaining[-1]
        if isinstance(runtime_ctx, dict):
            runtime_ctx["active_page"] = fallback_pg
        await _emit_subagent_frame(fallback_pg, on_event, run_id)
        return {"closedTab": True, "activeUrl": str(getattr(fallback_pg, "url", "") or "")}

    if action_type == "extract_dom_summary":
        return {"domSummary": await _extract_dom_summary(page)}

    selector = str(step.get("selector") or "").strip()
    label_hint = str(step.get("label") or step.get("text") or selector).strip()

    if action_type == "click":
        x_val = step.get("x")
        y_val = step.get("y")
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": f"Clicking {label_hint or 'element'}...",
            })
        if isinstance(x_val, (int, float)) and isinstance(y_val, (int, float)):
            vw, vh = _page_viewport_dims(page)
            pt = {"x": float(x_val), "y": float(y_val)}
            cursor = {"x": float(x_val), "y": float(y_val), "label": label_hint or "Click"}
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="moving",
                label=f'Clicking "{label_hint or "element"}"',
                click_point=pt,
                viewport_w=vw,
                viewport_h=vh,
            ))
            await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
            await asyncio.sleep(0.18)
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="clicking",
                label=f'Clicking "{label_hint or "element"}"',
                click_point=pt,
                viewport_w=vw,
                viewport_h=vh,
            ))
            await page.mouse.click(float(x_val), float(y_val))
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="thinking",
                label="Updating page...",
                viewport_w=vw,
                viewport_h=vh,
            ))
            await asyncio.sleep(0.14)
        else:
            locator = await _resolve_fallback_locator(page, selector, step, action_type="click")
            try:
                btn_txt = (await locator.inner_text(timeout=1000) or "").strip().lower()
                if btn_txt in ("remove", "delete") and not step.get("_allowRemoveRow"):
                    return {"skipped": f"Skipped destructive button '{btn_txt}'."}
                if "add item" in btn_txt and not step.get("_allowAddItem"):
                    existing_items = await page.locator(
                        '[data-field="itemName"], [name="itemName"], label:has-text("itemName") input, fieldset .item-row input'
                    ).count()
                    if existing_items > 0:
                        return {"skipped": "Skipped Add item because item row already exists."}
            except Exception:
                btn_txt = ""
            try:
                if not await locator.is_visible():
                    raise RuntimeError(
                        f"Element '{label_hint or selector}' is currently hidden (not visible). "
                        "If it is inside a collapsed navbar/hamburger menu, accordion, or dropdown, click the toggle button first."
                    )
            except RuntimeError:
                raise
            except Exception:
                pass
            box = await locator.bounding_box(timeout=action_timeout_ms)
            vw, vh = _page_viewport_dims(page)
            pt = {
                "x": round(box["x"] + box["width"] / 2, 1),
                "y": round(box["y"] + box["height"] / 2, 1),
            } if box else None
            cursor = {
                "x": pt["x"],
                "y": pt["y"],
                "label": label_hint or "Click",
            } if pt else None
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="moving",
                label=f'Clicking "{label_hint or "element"}"',
                target_box=box,
                click_point=pt,
                viewport_w=vw,
                viewport_h=vh,
            ))
            await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
            await asyncio.sleep(0.20)
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="clicking",
                label=f'Clicking "{label_hint or "element"}"',
                target_box=box,
                click_point=pt,
                viewport_w=vw,
                viewport_h=vh,
            ))
            await locator.click(timeout=action_timeout_ms)
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="thinking",
                label="Updating page...",
                viewport_w=vw,
                viewport_h=vh,
            ))
            await asyncio.sleep(0.18 if "add item" not in btn_txt else 0.25)
        _ensure_localhost_after_nav(page)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"clicked": label_hint or "coordinates"}

    if action_type == "fill":
        val = str(step.get("value") or "")
        x_val = step.get("x")
        y_val = step.get("y")
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": f'Filling {label_hint or "field"} with "{val[:40]}"...',
            })
        if isinstance(x_val, (int, float)) and isinstance(y_val, (int, float)):
            vw, vh = _page_viewport_dims(page)
            pt = {"x": float(x_val), "y": float(y_val)}
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="typing",
                label=f'Typing "{val[:20]}" at ({int(x_val)}, {int(y_val)})',
                click_point=pt,
                viewport_w=vw,
                viewport_h=vh,
            ))
            await page.mouse.click(float(x_val), float(y_val))
            await page.keyboard.type(val)
            await _emit_subagent_frame(page, on_event, run_id)
            return {"filled": f"({int(x_val)},{int(y_val)})"}
        locator = await _resolve_fallback_locator(page, selector, step, action_type="fill")
        box = await locator.bounding_box(timeout=action_timeout_ms)
        vw, vh = _page_viewport_dims(page)
        pt = {
            "x": round(box["x"] + box["width"] / 2, 1),
            "y": round(box["y"] + box["height"] / 2, 1),
        } if box else None
        cursor = {
            "x": pt["x"],
            "y": pt["y"],
            "label": label_hint or "Fill",
        } if pt else None
        type_label = f'Typing "{val[:20]}" into {label_hint or "field"}'
        await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
            active=True,
            phase="moving",
            label=type_label,
            target_box=box,
            click_point=pt,
            viewport_w=vw,
            viewport_h=vh,
        ))
        await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
        await asyncio.sleep(0.18)
        await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
            active=True,
            phase="typing",
            label=type_label,
            target_box=box,
            click_point=pt,
            viewport_w=vw,
            viewport_h=vh,
        ))
        await locator.fill(val, timeout=action_timeout_ms)
        try:
            await locator.evaluate(
                """(el, v) => {
                    if (el.value === v) return;
                    const proto = el.tagName === 'TEXTAREA'
                        ? window.HTMLTextAreaElement?.prototype
                        : window.HTMLInputElement?.prototype;
                    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                    if (setter) setter.call(el, v);
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                }""",
                val,
            )
        except Exception:
            pass
        await _emit_subagent_frame(page, on_event, run_id)
        await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
            active=True,
            phase="thinking",
            label="Thinking...",
            viewport_w=vw,
            viewport_h=vh,
        ))
        return {"filled": label_hint}

    if action_type == "select_option":
        val = str(step.get("value") or step.get("label") or "")
        locator = await _resolve_fallback_locator(page, selector, step, action_type="fill")
        await locator.select_option(val, timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"selected": val}

    if action_type == "check":
        locator = await _resolve_fallback_locator(page, selector, step, action_type="click")
        await locator.check(timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"checked": label_hint}

    if action_type == "uncheck":
        locator = await _resolve_fallback_locator(page, selector, step, action_type="click")
        await locator.uncheck(timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"unchecked": label_hint}

    if action_type == "press":
        key = str(step.get("key") or step.get("value") or "Enter")
        if selector:
            locator = await _resolve_fallback_locator(page, selector, step, action_type="fill")
            try:
                box = await locator.bounding_box(timeout=action_timeout_ms)
                vw, vh = _page_viewport_dims(page)
                if box:
                    await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                        active=True,
                        phase="typing",
                        label=f'Pressing {key} on {label_hint or selector}',
                        target_box=box,
                        click_point={"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2},
                        viewport_w=vw,
                        viewport_h=vh,
                    ))
            except Exception:
                pass
            await locator.press(key, timeout=action_timeout_ms)
        else:
            await page.keyboard.press(key)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"pressed": key}

    if action_type == "upload_file":
        rel_path = str(step.get("relativePath") or step.get("path") or step.get("file") or "").strip()
        if not project_root or not rel_path:
            raise ValueError("upload_file requires project_root and a relativePath inside the workspace.")
        root_resolved = Path(project_root).resolve()
        candidate = (root_resolved / rel_path).resolve()
        try:
            candidate.relative_to(root_resolved)
        except ValueError as exc:
            raise ValueError(f"upload_file rejected path outside workspaceRoot: {rel_path}") from exc
        if Path(rel_path).is_absolute() or ".." in Path(rel_path).parts:
            raise ValueError(f"upload_file rejected traversal or absolute path: {rel_path}")
        if not candidate.is_file():
            raise ValueError(f"upload_file target does not exist: {rel_path}")
        locator = await _resolve_fallback_locator(page, selector or 'input[type="file"]', step, action_type="fill")
        await locator.set_input_files(str(candidate), timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"uploaded": rel_path}

    if action_type == "hover":
        x_val = step.get("x")
        y_val = step.get("y")
        if isinstance(x_val, (int, float)) and isinstance(y_val, (int, float)):
            await page.mouse.move(float(x_val), float(y_val))
            await _emit_subagent_frame(page, on_event, run_id)
            return {"hovered": f"({int(x_val)},{int(y_val)})"}
        locator = await _resolve_fallback_locator(page, selector, step, action_type="click")
        await locator.hover(timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"hovered": label_hint}

    if action_type == "drag_and_drop":
        sx = step.get("sourceX")
        sy = step.get("sourceY")
        tx = step.get("targetX")
        ty = step.get("targetY")
        if all(isinstance(v, (int, float)) for v in (sx, sy, tx, ty)):
            await page.mouse.move(float(sx), float(sy))
            await page.mouse.down()
            await page.mouse.move(float(tx), float(ty), steps=8)
            await page.mouse.up()
            await _emit_subagent_frame(page, on_event, run_id)
            return {"dragged": f"({int(sx)},{int(sy)}) -> ({int(tx)},{int(ty)})"}
        src_sel = str(step.get("sourceSelector") or step.get("source") or selector or "").strip()
        tgt_sel = str(step.get("targetSelector") or step.get("target") or "").strip()
        if not src_sel or not tgt_sel:
            raise ValueError("drag_and_drop requires sourceSelector and targetSelector.")
        src_loc = await _resolve_fallback_locator(page, src_sel, {"selector": src_sel}, action_type="click")
        tgt_loc = await _resolve_fallback_locator(page, tgt_sel, {"selector": tgt_sel}, action_type="click")
        try:
            s_box = await src_loc.bounding_box(timeout=action_timeout_ms)
            vw, vh = _page_viewport_dims(page)
            if s_box:
                await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                    active=True,
                    phase="moving",
                    label=f"Dragging {src_sel}",
                    target_box=s_box,
                    click_point={"x": s_box["x"] + s_box["width"] / 2, "y": s_box["y"] + s_box["height"] / 2},
                    viewport_w=vw,
                    viewport_h=vh,
                ))
        except Exception:
            pass
        try:
            await src_loc.drag_to(tgt_loc, timeout=action_timeout_ms)
        except Exception:
            s_box = await src_loc.bounding_box(timeout=action_timeout_ms)
            t_box = await tgt_loc.bounding_box(timeout=action_timeout_ms)
            if not s_box or not t_box:
                raise
            await page.mouse.move(s_box["x"] + s_box["width"] / 2, s_box["y"] + s_box["height"] / 2)
            await page.mouse.down()
            await page.mouse.move(t_box["x"] + t_box["width"] / 2, t_box["y"] + t_box["height"] / 2, steps=8)
            await page.mouse.up()
        await _emit_subagent_frame(page, on_event, run_id)
        return {"dragged": f"{src_sel} -> {tgt_sel}"}

    return {}


async def run_browser_tester_subagent(
    url: str,
    goal: str = "Inspect and test the live web UI.",
    actions_hint: Optional[List[Dict[str, Any]]] = None,
    step_callback: Optional[Callable[[Dict[str, Any], int, List[Dict[str, Any]]], Awaitable[Optional[Dict[str, Any]]]]] = None,
    on_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]] = None,
    run_id: Optional[str] = None,
    cancel_event: Optional[asyncio.Event] = None,
    overall_timeout_s: float = DEFAULT_SUBAGENT_TIMEOUT_S,
    action_timeout_ms: int = DEFAULT_ACTION_TIMEOUT_MS,
    project_root: Optional[str] = None,
    max_rounds: Optional[int] = None,
) -> Dict[str, Any]:
    """Run an interactive, cancellable Playwright Browser Tester subagent."""
    validated_url = validate_localhost_url(url)
    origin = extract_url_origin(validated_url)
    active_run_id = run_id or f"browser-{uuid.uuid4().hex[:10]}"
    ev = cancel_event or register_browser_subagent_cancel(active_run_id, project_root=project_root)
    if cancel_event is not None:
        _ACTIVE_BROWSER_SUBAGENTS[active_run_id] = cancel_event
        if project_root:
            _ACTIVE_BROWSER_SUBAGENT_ROOTS[active_run_id] = _norm_root_key(project_root)

    console_errors: List[str] = []
    console_logs: List[Dict[str, str]] = []
    page_errors: List[Dict[str, Any]] = []
    http_errors: List[Dict[str, Any]] = []
    ignored_http_errors: List[Dict[str, Any]] = []
    failed_requests: List[Dict[str, Any]] = []
    network_requests: List[Dict[str, Any]] = []
    pending_resp_tasks: List[asyncio.Task[Any]] = []
    executed_steps: List[Dict[str, Any]] = []
    browser = None
    context = None
    page = None
    emb_state = None
    emb_tab = None

    async def _emit(payload: Dict[str, Any]) -> None:
        if on_event:
            try:
                await on_event(payload)
            except Exception:
                pass

    async def _drive_page_with_hooks(
        target_page: Any,
        on_evt: Optional[Callable[[Dict[str, Any]], Awaitable[None]]] = None,
        step_cb: Optional[Callable[[Dict[str, Any], int, List[Dict[str, Any]]], Awaitable[Optional[Dict[str, Any]]]]] = None,
    ) -> Dict[str, Any]:
        eff_on_event = on_evt if on_evt is not None else on_event
        eff_step_cb = step_cb if step_cb is not None else step_callback

        async def _emit_eff(payload: Dict[str, Any]) -> None:
            if eff_on_event:
                try:
                    await eff_on_event(payload)
                except Exception:
                    pass

        target_page.set_default_timeout(action_timeout_ms)

        def _on_console(msg: Any) -> None:
            try:
                m_type = str(getattr(msg, "type", "") or "log")
                txt = str(getattr(msg, "text", "") or "console")
                if len(console_logs) < 80:
                    console_logs.append({"level": m_type, "text": txt[:300]})
                if m_type == "error" and len(console_errors) < MAX_CAPTURED_ERRORS:
                    loc = getattr(msg, "location", None)
                    if isinstance(loc, dict) and loc.get("url"):
                        txt = f"{txt} ({loc.get('url')}:{loc.get('lineNumber', '')})"
                    console_errors.append(txt[:500])
            except Exception:
                pass

        def _on_pageerror(err: Any) -> None:
            msg = str(err or "pageerror")
            stack = str(getattr(err, "stack", "") or "")[:600]
            if len(console_errors) < MAX_CAPTURED_ERRORS:
                console_errors.append(f"pageerror: {msg}"[:500])
            if len(page_errors) < MAX_CAPTURED_ERRORS:
                page_errors.append({"message": msg[:300], "stack": stack})

        async def _capture_failed_resp(resp: Any, entry: Dict[str, Any]) -> None:
            try:
                body_txt = await resp.text()
                if body_txt:
                    entry["responseBodySnippet"] = str(body_txt).strip()[:400]
            except Exception:
                pass

        def _on_response(resp: Any) -> None:
            try:
                status = int(getattr(resp, "status", 0) or 0)
                req = getattr(resp, "request", None)
                method = str(getattr(req, "method", "") or "GET") if req else "GET"
                resp_url = str(getattr(resp, "url", ""))
                res_type = str(getattr(req, "resource_type", "") or "") if req else ""
                if resp_url.startswith(("http://localhost", "http://127.0.0.1", "https://localhost", "https://127.0.0.1")):
                    if len(network_requests) >= 120:
                        del network_requests[0]
                    network_requests.append({
                        "method": method,
                        "url": resp_url[:240],
                        "status": status,
                        "resourceType": res_type,
                        "isAjax": res_type in ("xhr", "fetch"),
                    })
                if status >= 400:
                    entry: Dict[str, Any] = {
                        "method": method,
                        "url": resp_url,
                        "status": status,
                        "statusText": str(getattr(resp, "status_text", "") or ""),
                    }
                    parsed_resp = urlparse(resp_url)
                    if status == 404 and (parsed_resp.path or "").lower().endswith("/favicon.ico"):
                        if len(ignored_http_errors) < MAX_CAPTURED_ERRORS:
                            ignored_http_errors.append(entry)
                        return
                    if len(http_errors) < MAX_CAPTURED_ERRORS:
                        http_errors.append(entry)
                        failed_requests.append(entry)
                        try:
                            pending_resp_tasks.append(asyncio.create_task(_capture_failed_resp(resp, entry)))
                        except Exception:
                            pass
            except Exception:
                pass

        def _attach_page_hooks(pg: Any) -> None:
            pg.on("console", _on_console)
            pg.on("pageerror", _on_pageerror)
            pg.on("response", _on_response)

        _attach_page_hooks(target_page)
        runtime_ctx: Dict[str, Any] = {
            "active_page": target_page,
            "network_requests": network_requests,
            "console_logs": console_logs,
            "attach_page_hooks": _attach_page_hooks,
        }
        _rt_token = _BROWSER_RUNTIME_CTX.set(runtime_ctx)
        try:
            try:
                nav_resp = await _goto_with_cold_start_retry(target_page, validated_url, action_timeout_ms)
                if nav_resp is not None:
                    nav_status = int(getattr(nav_resp, "status", 0) or 0)
                    if nav_status >= 400:
                        nav_url = str(getattr(nav_resp, "url", "") or validated_url)
                        if not any(
                            isinstance(e, dict) and e.get("url") == nav_url and int(e.get("status") or 0) == nav_status
                            for e in http_errors
                        ):
                            nav_entry = {
                                "method": "GET",
                                "url": nav_url,
                                "status": nav_status,
                                "statusText": str(getattr(nav_resp, "status_text", "") or ""),
                            }
                            if len(http_errors) < MAX_CAPTURED_ERRORS:
                                http_errors.append(nav_entry)
                                failed_requests.append(nav_entry)
                if emb_state is not None and emb_tab is not None:
                    emb_tab.intended_url = validated_url
                    emb_tab.url = str(getattr(target_page, "url", "") or validated_url)
                    emb_tab.load_error = None
                    try:
                        from embedded_browser import EMBEDDED_BROWSER
                        await EMBEDDED_BROWSER._refresh_tab_meta(emb_state, emb_tab, emit_frame=False)
                    except Exception:
                        pass
            except Exception as nav_exc:
                code = _classify_navigation_error(nav_exc)
                if emb_state is not None and emb_tab is not None:
                    emb_tab.intended_url = validated_url
                    emb_tab.url = validated_url
                    emb_tab.load_error = code
                await _emit_subagent_frame(target_page, eff_on_event, active_run_id, load_error=code)
                await _emit_eff({
                    "type": "browser_subagent_status",
                    "runId": active_run_id,
                    "phase": "error",
                    "label": f"Connection failed: {code}",
                })
                return {
                    "ok": False,
                    "available": True,
                    "runId": active_run_id,
                    "url": validated_url,
                    "origin": origin,
                    "connectionError": code,
                    "loadError": code,
                    "consoleErrors": console_errors,
                    "httpErrors": http_errors,
                    "error": f"{code} while navigating to {validated_url}: {nav_exc}",
                }

            try:
                await target_page.wait_for_load_state("networkidle", timeout=min(3000, action_timeout_ms))
            except Exception:
                pass

            await _emit_subagent_frame(target_page, eff_on_event, active_run_id)
            sub_step_logs: List[str] = [f"Navigated to {validated_url}"]
            checkpoint_screenshots: List[Dict[str, str]] = []
            initial_shot = await _capture_compressed_screenshot_b64(target_page)
            if initial_shot:
                checkpoint_screenshots.append({"label": "Initial load", "dataUrl": initial_shot})
                sub_step_logs.append("Captured DOM + screenshot")
            await _emit_eff({
                "type": "browser_subagent_status",
                "runId": active_run_id,
                "phase": "using_browser",
                "label": f"Navigated to {validated_url}",
                "stepDetail": f"Navigated to {validated_url}",
            })

            def _format_sub_step_log(st: Dict[str, Any], res: Dict[str, Any]) -> Optional[str]:
                if not isinstance(st, dict):
                    return None
                act_name = str(st.get("action") or st.get("type") or "").strip().lower()
                if res.get("skipped"):
                    return f"Skipped: {str(res['skipped'])[:80]}"
                if res.get("ok") is False or res.get("error"):
                    return f"Failed {act_name}: {str(res.get('error') or 'error')[:80]}"
                if act_name == "fill":
                    tgt = str(st.get("selector") or st.get("label") or res.get("filled") or "field")
                    val_preview = str(st.get("value") or "")[:24]
                    return f'Filled {tgt} = "{val_preview}"'
                if act_name == "click":
                    tgt = str(st.get("text") or st.get("selector") or res.get("clicked") or "element")
                    return f'Clicked "{tgt}"'
                if act_name in ("navigate", "reload", "press", "back", "forward"):
                    detail = st.get("url") or st.get("key") or ""
                    return f"{act_name.capitalize()} {detail}".strip()
                if act_name in ("hover", "select_option", "check", "uncheck", "scroll", "wait", "upload_file", "drag_and_drop", "resize_viewport", "evaluate", "get_network_requests", "get_console_logs", "new_tab", "switch_tab", "close_tab"):
                    detail = (
                        res.get("uploaded")
                        or res.get("dragged")
                        or res.get("selected")
                        or res.get("hovered")
                        or res.get("openedTab")
                        or res.get("switchedTab")
                        or res.get("waitedSelector")
                        or res.get("waitedLoadState")
                        or (f"{res['resized']['width']}x{res['resized']['height']}" if isinstance(res.get("resized"), dict) else "")
                        or st.get("selector")
                        or st.get("label")
                        or ""
                    )
                    return f"{act_name.replace('_', ' ').capitalize()} {detail}".strip()
                return None

            idle_timeout_s = max(
                5.0,
                float(
                    _env_float(
                        "AI_BROWSER_IDLE_TIMEOUT_S",
                        float(overall_timeout_s or DEFAULT_SUBAGENT_IDLE_TIMEOUT_S),
                        5.0,
                    )
                ),
            )
            last_progress_ts = time.monotonic()
            timed_out = False
            explicit_creds_provided = has_explicit_auth_credentials(actions_hint, goal)
            auth_required = False
            auth_blocked_fields: List[Dict[str, str]] = []
            for hint_step in (actions_hint or []):
                if ev.is_set():
                    break
                if _is_idle_timed_out(last_progress_ts, time.monotonic(), idle_timeout_s):
                    timed_out = True
                    break
                last_progress_ts = time.monotonic()
                if not isinstance(hint_step, dict):
                    continue
                if not (
                    str(hint_step.get("action") or hint_step.get("type") or "").strip()
                    or hint_step.get("url")
                    or "value" in hint_step
                    or hint_step.get("selector")
                    or hint_step.get("text")
                    or ("x" in hint_step and "y" in hint_step)
                    or hint_step.get("report")
                    or hint_step.get("summary")
                ):
                    continue
                if should_block_auth_fill(hint_step, None, has_explicit_credentials=explicit_creds_provided, from_actions_hint=True):
                    auth_required = True
                    tgt_lbl = str(hint_step.get("selector") or hint_step.get("label") or "auth field")
                    sub_step_logs.append(f"Blocked placeholder auth fill on {tgt_lbl} (valid credentials required)")
                    break
                res = await _execute_subagent_step(
                    runtime_ctx["active_page"],
                    hint_step,
                    action_timeout_ms,
                    eff_on_event,
                    active_run_id,
                    project_root=project_root,
                )
                target_page = runtime_ctx["active_page"]
                executed_steps.append({"step": hint_step, "result": res})
                log_line = _format_sub_step_log(hint_step, res)
                if log_line:
                    sub_step_logs.append(log_line)
                if res.get("finished"):
                    break

            if eff_step_cb is not None and not ev.is_set() and not timed_out and not auth_required:
                add_item_clicks = 0
                need_vision_refresh = True
                goal_lower = str(goal or "").lower()
                is_complex_goal = any(
                    k in goal_lower
                    for k in ("multi", "page", "paginat", "modal", "drawer", "tab", "login", "auth", "filter", "search", "wizard", "flow", "audit", "debug", "css", "layout", "network", "ajax", "redirect", "datepicker", "select2", "step")
                )
                effective_max_rounds = max(
                    1,
                    min(24, int(max_rounds) if isinstance(max_rounds, int) and max_rounds > 0 else (18 if is_complex_goal else 8)),
                )
                for round_idx in range(effective_max_rounds):
                    if ev.is_set():
                        break
                    wrapup_margin = 6.0 if round_idx > 0 else 0.0
                    if time.monotonic() >= (deadline - wrapup_margin):
                        if round_idx == 0:
                            timed_out = True
                        break
                    await _emit_eff({
                        "type": "browser_subagent_status",
                        "runId": active_run_id,
                        "phase": "thinking",
                        "label": "Thinking...",
                    })
                    vw_cur, vh_cur = _page_viewport_dims(target_page)
                    await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                        active=True,
                        phase="thinking",
                        label=f"Thinking (step {round_idx + 1})...",
                        viewport_w=vw_cur,
                        viewport_h=vh_cur,
                    ))
                    dom_summary = await _extract_dom_summary(target_page)
                    combined_dom_text = f"{dom_summary.get('textExcerpt') or ''}\n{dom_summary.get('digest') or ''}".lower()
                    dom_elems = dom_summary.get("interactiveElements") if isinstance(dom_summary.get("interactiveElements"), list) else []
                    has_item_input = any(
                        isinstance(el, dict)
                        and (
                            str(el.get("dataField") or el.get("name") or "").lower() in ("itemname", "quantity", "price")
                            or str(el.get("label") or "").strip().lower() in ("itemname", "quantity", "price")
                        )
                        for el in dom_elems
                    )
                    missing_row_msg = any(
                        k in combined_dom_text
                        for k in ("at least one item", "add an item", "is required at index 0")
                    )
                    add_item_btn = next(
                        (
                            el for el in dom_elems
                            if isinstance(el, dict)
                            and el.get("tag") == "button"
                            and "add item" in str(el.get("text") or "").lower()
                        ),
                        None,
                    )
                    if missing_row_msg and not has_item_input and add_item_btn is not None and add_item_clicks < 1:
                        try:
                            add_item_clicks += 1
                            add_step = {"action": "click", "text": str(add_item_btn.get("text") or "Add item"), "_allowAddItem": True}
                            add_res = await _execute_subagent_step(target_page, add_step, action_timeout_ms, eff_on_event, active_run_id, project_root=project_root)
                            executed_steps.append({"step": add_step, "result": add_res})
                            log_line = _format_sub_step_log(add_step, add_res)
                            if log_line:
                                sub_step_logs.append(log_line)
                            need_vision_refresh = True
                            dom_summary = await _extract_dom_summary(target_page)
                        except Exception:
                            pass
                    if (round_idx == 0 or need_vision_refresh) and not dom_summary.get("screenshotDataUrl"):
                        shot_url = await _capture_compressed_screenshot_b64(target_page)
                        if shot_url:
                            dom_summary["screenshotDataUrl"] = shot_url
                    need_vision_refresh = False
                    last_progress_ts = time.monotonic()
                    next_step = await eff_step_cb(dom_summary, round_idx, executed_steps)
                    last_progress_ts = time.monotonic()
                    if isinstance(next_step, dict) and isinstance(next_step.get("actions") or next_step.get("steps"), list):
                        batch = [s for s in (next_step.get("actions") or next_step.get("steps")) if isinstance(s, dict)]
                    elif isinstance(next_step, list):
                        batch = [s for s in next_step if isinstance(s, dict)]
                    elif isinstance(next_step, dict) and next_step:
                        batch = [next_step]
                    else:
                        batch = []
                    if not batch:
                        break
                    finished_batch = False
                    for batch_step in batch[:8]:
                        if ev.is_set():
                            break
                        if _is_idle_timed_out(last_progress_ts, time.monotonic(), idle_timeout_s):
                            timed_out = True
                            break
                        last_progress_ts = time.monotonic()
                        if should_block_auth_fill(batch_step, dom_summary, has_explicit_credentials=explicit_creds_provided, from_actions_hint=False):
                            auth_required = True
                            auth_blocked_fields = is_login_form_dom(dom_summary)
                            tgt_lbl = str(batch_step.get("selector") or batch_step.get("label") or "auth field")
                            sub_step_logs.append(f"Blocked unprovided auth fill on {tgt_lbl} (valid credentials required)")
                            finished_batch = True
                            break
                        try:
                            res = await _execute_subagent_step(
                                runtime_ctx["active_page"],
                                batch_step,
                                action_timeout_ms,
                                eff_on_event,
                                active_run_id,
                                project_root=project_root,
                            )
                            target_page = runtime_ctx["active_page"]
                            executed_steps.append({"step": batch_step, "result": res})
                            log_line = _format_sub_step_log(batch_step, res)
                            if log_line:
                                sub_step_logs.append(log_line)
                                await _emit_eff({
                                    "type": "browser_subagent_status",
                                    "runId": active_run_id,
                                    "phase": "using_browser",
                                    "label": log_line,
                                    "stepDetail": log_line,
                                    "subSteps": list(sub_step_logs[-20:]),
                                })
                            act_l = str(batch_step.get("action") or batch_step.get("type") or "").strip().lower()
                            if act_l in ("click", "navigate", "reload", "back", "forward"):
                                need_vision_refresh = True
                                if len(checkpoint_screenshots) < 5:
                                    mid_shot = await _capture_compressed_screenshot_b64(target_page)
                                    if mid_shot:
                                        lbl = str(batch_step.get("text") or batch_step.get("url") or batch_step.get("selector") or act_l)[:28]
                                        checkpoint_screenshots.append({"label": f'{act_l.capitalize()}: {lbl}', "dataUrl": mid_shot})
                            elif act_l in ("fill", "select_option", "check", "press") and len(checkpoint_screenshots) < 4:
                                fill_shots = sum(1 for s in checkpoint_screenshots if str(s.get("label") or "").startswith(("Fill:", "Select_option:", "Check:", "Press:")))
                                if fill_shots < 2:
                                    mid_shot = await _capture_compressed_screenshot_b64(target_page)
                                    if mid_shot:
                                        lbl = str(batch_step.get("selector") or batch_step.get("key") or act_l)[:28]
                                        checkpoint_screenshots.append({"label": f'{act_l.capitalize()}: {lbl}', "dataUrl": mid_shot})
                            if res.get("finished"):
                                finished_batch = True
                                break
                        except Exception as step_exc:
                            err_res = {"ok": False, "error": str(step_exc)}
                            executed_steps.append({"step": batch_step, "result": err_res})
                            log_line = _format_sub_step_log(batch_step, err_res)
                            if log_line:
                                sub_step_logs.append(log_line)
                            break
                    if finished_batch:
                        break

            if ev.is_set():
                await _emit_eff({"type": "browser_subagent_status", "runId": active_run_id, "phase": "stopped", "label": "Stopped by user."})
                return {
                    "ok": False,
                    "stopped": True,
                    "runId": active_run_id,
                    "url": validated_url,
                    "finalUrl": str(target_page.url or validated_url),
                    "origin": origin,
                    "executedSteps": executed_steps,
                    "subSteps": sub_step_logs,
                    "consoleErrors": console_errors,
                    "httpErrors": http_errors,
                    "assetWarnings": ignored_http_errors,
                }

            if pending_resp_tasks:
                try:
                    await asyncio.wait_for(asyncio.gather(*pending_resp_tasks, return_exceptions=True), timeout=1.5)
                except Exception:
                    pass
            final_dom = await _extract_dom_summary(target_page)
            final_screenshot = await _capture_compressed_screenshot_b64(target_page)
            if final_screenshot and len(checkpoint_screenshots) < 6:
                checkpoint_screenshots.append({"label": "Final state", "dataUrl": final_screenshot})
            vw_fin, vh_fin = _page_viewport_dims(target_page)
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="inspecting",
                label="Inspecting visual layout...",
                viewport_w=vw_fin,
                viewport_h=vh_fin,
            ))
            visual_issues = await _inspect_dom_layout_issues(target_page)
            high_visual_issues = [v for v in visual_issues if v.get("severity") == "high"]
            sub_step_logs.append(f"Inspected visual layout ({len(visual_issues)} issue{'s' if len(visual_issues) != 1 else ''})")
            sub_step_logs.append(f"Checked console ({len(console_errors)}) & network ({len(http_errors)})")
            await _emit_eff({
                "type": "browser_subagent_status",
                "runId": active_run_id,
                "phase": "using_browser",
                "label": f"Inspected visual layout ({len(visual_issues)} issues)",
                "stepDetail": f"Inspected visual layout ({len(visual_issues)} issues) · Console ({len(console_errors)}) · Network ({len(http_errors)})",
            })
            await _emit_subagent_frame(target_page, eff_on_event, active_run_id)
            validation_errors = _extract_validation_errors(final_dom)
            captcha_detected = _detect_captcha_gate(final_dom, str(target_page.url or validated_url))
            final_login_fields = is_login_form_dom(final_dom)
            if has_auth_rejection_text(final_dom) or (final_login_fields and not explicit_creds_provided):
                auth_required = True
            blank_page = (
                not str(final_dom.get("textExcerpt") or "").strip()
                and not (final_dom.get("interactiveElements") or [])
            )
            ok = (
                not timed_out
                and not auth_required
                and len(console_errors) == 0
                and len(page_errors) == 0
                and len(http_errors) == 0
                and len(validation_errors) == 0
                and len(high_visual_issues) == 0
                and not blank_page
            )
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(
                active=True,
                phase="passed" if ok else "failed",
                label="Verification passed" if ok else "Verification found issues",
                viewport_w=vw_fin,
                viewport_h=vh_fin,
            ))
            await asyncio.sleep(0.25)
            await _emit_eff({
                "type": "browser_subagent_status",
                "runId": active_run_id,
                "phase": "completed",
                "label": f"Completed {len(sub_step_logs)} browser step(s)",
                "subSteps": sub_step_logs,
            })
            return {
                "ok": ok,
                "verified": ok,
                "available": True,
                "runId": active_run_id,
                "url": validated_url,
                "finalUrl": str(target_page.url or validated_url),
                "origin": origin,
                "title": final_dom.get("title") or "",
                "textExcerpt": str(final_dom.get("textExcerpt") or "")[:600],
                "digest": str(final_dom.get("digest") or "")[:1400],
                "interactiveElements": (final_dom.get("interactiveElements") or [])[:28],
                "executedSteps": executed_steps,
                "subSteps": sub_step_logs,
                "checkpointScreenshots": checkpoint_screenshots[:6],
                "consoleErrors": console_errors,
                "pageErrors": page_errors,
                "httpErrors": http_errors,
                "networkRequests": network_requests[-30:],
                "assetWarnings": ignored_http_errors,
                "failedRequests": failed_requests,
                "validationErrors": validation_errors,
                "captchaDetected": captcha_detected,
                "visualIssues": visual_issues,
                **({"authRequired": True, "loginUrl": str(target_page.url or validated_url), "fields": auth_blocked_fields or final_login_fields, "hasCaptcha": captcha_detected} if auth_required else {}),
                **({"screenshotDataUrl": final_screenshot} if final_screenshot else {}),
                "blankPage": blank_page,
                "timedOut": timed_out,
                **({"error": "Valid credentials required to complete login."} if auth_required else ({"error": f"Browser verification exceeded {overall_timeout_s:.0f}s deadline before finishing."} if timed_out else {})),
                "consoleErrorCount": len(console_errors),
                "httpErrorCount": len(http_errors),
                "goal": goal,
            }
        finally:
            try:
                target_page.remove_listener("console", _on_console)
                target_page.remove_listener("pageerror", _on_pageerror)
                target_page.remove_listener("response", _on_response)
            except Exception:
                pass
            for ptask in list(pending_resp_tasks):
                if not ptask.done():
                    ptask.cancel()
            if pending_resp_tasks:
                try:
                    await asyncio.gather(*pending_resp_tasks, return_exceptions=True)
                except Exception:
                    pass
            try:
                await _emit_agent_overlay(project_root, _build_agent_overlay_payload(active=False))
            except Exception:
                pass

    try:
        try:
            from playwright.async_api import async_playwright
        except ImportError:
            err = "Playwright is not installed. Install with: pip install playwright && playwright install chromium"
            await _emit({"type": "browser_subagent_status", "runId": active_run_id, "phase": "error", "label": err})
            return {
                "ok": False,
                "available": False,
                "runId": active_run_id,
                "url": validated_url,
                "origin": origin,
                "consoleErrors": [],
                "httpErrors": [],
                "error": err,
            }

        await _emit({
            "type": "browser_subagent_status",
            "runId": active_run_id,
            "phase": "started",
            "label": f"Navigate to {validated_url} and inspect initial page content...",
            "url": validated_url,
            "origin": origin,
        })

        if ev.is_set():
            await _emit({"type": "browser_subagent_status", "runId": active_run_id, "phase": "stopped", "label": "Stopped by user."})
            return {"ok": False, "stopped": True, "runId": active_run_id, "url": validated_url, "origin": origin}

        if project_root:
            from embedded_browser import EMBEDDED_BROWSER
            caller_loop = asyncio.get_running_loop()

            async def _bridged_on_event(evt: Dict[str, Any]) -> None:
                if not on_event:
                    return
                if asyncio.get_running_loop() is caller_loop:
                    await on_event(evt)
                else:
                    await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(on_event(evt), caller_loop))

            async def _bridged_step_cb(dom_s: Dict[str, Any], r_idx: int, prior_s: List[Dict[str, Any]]) -> Any:
                if not step_callback:
                    return None
                if asyncio.get_running_loop() is caller_loop:
                    return await step_callback(dom_s, r_idx, prior_s)
                return await asyncio.wrap_future(
                    asyncio.run_coroutine_threadsafe(step_callback(dom_s, r_idx, prior_s), caller_loop)
                )

            async def _run_on_embedded_tab() -> Dict[str, Any]:
                nonlocal emb_state, emb_tab
                emb_state, emb_tab = await EMBEDDED_BROWSER.acquire_agent_tab(project_root, validated_url)
                try:
                    return await _drive_page_with_hooks(
                        emb_tab.page,
                        on_evt=_bridged_on_event if on_event else None,
                        step_cb=_bridged_step_cb if step_callback else None,
                    )
                finally:
                    if emb_state is not None and emb_tab is not None:
                        await EMBEDDED_BROWSER.release_agent_tab(emb_state, emb_tab)
                        emb_state = None
                        emb_tab = None

            return await EMBEDDED_BROWSER.run_on_loop(_run_on_embedded_tab())

        _ensure_staged_playwright_browsers_path()
        async with async_playwright() as p:
            from embedded_browser import launch_chromium_with_fallback
            browser = await launch_chromium_with_fallback(p, headless=True)
            context = await browser.new_context(viewport={"width": 1280, "height": 800})
            page = await context.new_page()
            return await _drive_page_with_hooks(page)
    finally:
        unregister_browser_subagent_cancel(active_run_id)
        if emb_state is not None and emb_tab is not None:
            try:
                from embedded_browser import EMBEDDED_BROWSER
                await EMBEDDED_BROWSER.release_agent_tab(emb_state, emb_tab)
            except Exception:
                pass
        for handle in (page, context, browser):
            if handle is not None:
                try:
                    await handle.close()
                except Exception:
                    pass


_PREVIEW_SERVERS: Dict[str, List[Dict[str, Any]]] = {}


def _norm_root_key(project_root: str) -> str:
    try:
        return str(Path(project_root).resolve()).lower()
    except Exception:
        return str(project_root or "").strip().lower()


def list_local_preview_servers(project_root: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return tracked local preview server entries (sanitized, no secrets) for Background Tasks UI."""
    items: List[Dict[str, Any]] = []
    keys = [_norm_root_key(project_root)] if project_root else list(_PREVIEW_SERVERS.keys())
    for key in keys:
        for entry in _PREVIEW_SERVERS.get(key, []):
            proc = entry.get("proc")
            is_alive = proc is not None and proc.poll() is None
            port = int(entry.get("port") or 0)
            cmd = str(entry.get("command") or "")
            items.append({
                "id": f"preview:{key}:{port}:{entry.get('pid') or 0}",
                "projectRoot": key,
                "command": cmd[:120],
                "port": port,
                "url": f"http://127.0.0.1:{port}" if port else "",
                "pid": entry.get("pid") if isinstance(entry.get("pid"), int) else None,
                "status": "running" if is_alive else "stopped",
            })
    return items


def stop_local_preview_servers(project_root: Optional[str] = None) -> Dict[str, Any]:
    """Terminate tracked local preview server processes cleanly."""
    stopped_pids: List[int] = []
    keys = [_norm_root_key(project_root)] if project_root else list(_PREVIEW_SERVERS.keys())
    for key in keys:
        entries = _PREVIEW_SERVERS.pop(key, [])
        for entry in entries:
            proc = entry.get("proc")
            pid = entry.get("pid")
            if proc is not None and proc.poll() is None:
                try:
                    if os.name == "nt" and isinstance(pid, int):
                        subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True, timeout=5)
                    else:
                        proc.terminate()
                        proc.wait(timeout=2.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                if isinstance(pid, int):
                    stopped_pids.append(pid)
    return {"ok": True, "stoppedPids": stopped_pids}


def _resolve_php_executable() -> Optional[str]:
    """Locate php executable from PATH or common Windows XAMPP installation."""
    found = shutil.which("php")
    if found:
        return found
    if os.name == "nt":
        for candidate in (r"C:\xampp\php\php.exe", r"C:\php\php.exe"):
            if os.path.isfile(candidate):
                return candidate
    return None


def detect_project_preview_config(project_root: str) -> Dict[str, Any]:
    """Dynamically detect the best local preview server command, port, and stack for any project."""
    root_path = Path(str(project_root or "").strip())
    if not root_path.is_dir():
        return {"stack": "unknown", "command": "", "port": 5000, "docroot": "."}

    already_live_url = _detect_already_live_webroot_url(str(root_path))

    def _with_live(cfg: Dict[str, Any]) -> Dict[str, Any]:
        if already_live_url:
            cfg["alreadyLiveUrl"] = already_live_url
        return cfg

    pkg_path = root_path / "package.json"
    if pkg_path.is_file():
        try:
            pkg = json.loads(pkg_path.read_text(encoding="utf-8", errors="ignore"))
            scripts = pkg.get("scripts") if isinstance(pkg.get("scripts"), dict) else {}
            if isinstance(scripts.get("dev"), str) and scripts["dev"].strip():
                dev_cmd = scripts["dev"].lower()
                port = 5173 if "vite" in dev_cmd else (3000 if ("next" in dev_cmd or "react-scripts" in dev_cmd) else 5000)
                return _with_live({"stack": "node", "command": "npm run dev", "port": port, "docroot": "."})
            if isinstance(scripts.get("start"), str) and scripts["start"].strip():
                start_cmd = scripts["start"].lower()
                port = 3000 if ("next" in start_cmd or "react-scripts" in start_cmd) else 5000
                return _with_live({"stack": "node", "command": "npm start", "port": port, "docroot": "."})
            if isinstance(scripts.get("preview"), str) and scripts["preview"].strip():
                return _with_live({"stack": "node", "command": "npm run preview", "port": 4173, "docroot": "."})
        except Exception:
            pass

    if (root_path / "artisan").is_file():
        if _resolve_php_executable():
            return _with_live({"stack": "php-laravel", "command": "php artisan serve --host=127.0.0.1 --port=8000", "port": 8000, "docroot": "public"})

    if (root_path / "web" / "index.php").is_file():
        if _resolve_php_executable():
            return _with_live({"stack": "php-yii2", "command": "php -S 127.0.0.1:8080 -t web", "port": 8080, "docroot": "web"})

    if (root_path / "public" / "index.php").is_file():
        if _resolve_php_executable():
            return _with_live({"stack": "php", "command": "php -S 127.0.0.1:8080 -t public", "port": 8080, "docroot": "public"})

    if (root_path / "index.php").is_file():
        if _resolve_php_executable():
            return _with_live({"stack": "php", "command": "php -S 127.0.0.1:8080", "port": 8080, "docroot": "."})

    if (root_path / "manage.py").is_file():
        return _with_live({"stack": "python-django", "command": "python manage.py runserver 127.0.0.1:8000", "port": 8000, "docroot": "."})

    for entry in ("app.py", "main.py", "server.py"):
        if (root_path / entry).is_file():
            return _with_live({"stack": "python", "command": f"python {entry}", "port": 8000, "docroot": "."})

    for subdir in (".", "dist", "build", "public", "web"):
        target = root_path if subdir == "." else (root_path / subdir)
        if (target / "index.html").is_file():
            dir_flag = "" if subdir == "." else f" --directory {subdir}"
            return _with_live({"stack": "static", "command": f"python -m http.server 8080 --bind 127.0.0.1{dir_flag}", "port": 8080, "docroot": subdir})

    return _with_live({"stack": "static", "command": "python -m http.server 8080 --bind 127.0.0.1", "port": 8080, "docroot": "."})


def _detect_captcha_gate(dom_summary: Optional[Dict[str, Any]], url: str = "") -> bool:
    """Return True when the page presents a CAPTCHA or anti-bot verification gate."""
    if re.search(r"[?&](?:captcha|recaptcha|turnstile|hcaptcha)=", str(url or ""), re.I):
        return True
    if not isinstance(dom_summary, dict):
        return False
    for el in (dom_summary.get("interactiveElements") or []):
        if not isinstance(el, dict):
            continue
        blob = " ".join(
            str(el.get(k) or "")
            for k in ("id", "name", "placeholder", "ariaLabel", "label", "selector")
        ).lower()
        if any(tok in blob for tok in ("captcha", "recaptcha", "hcaptcha", "turnstile")):
            return True
    return False


_AUTH_CREDENTIAL_FIELD_RE = re.compile(
    r"\b(?:user|username|userid|login|email|password|passwd|pwd|otp|captcha|pin|token)\b",
    re.I,
)
_DUMMY_AUTH_PLACEHOLDER_RE = re.compile(
    r"^(?:test\s*item|john\s*doe|jane\s*doe|sample|testuser|dummy|placeholder|changeme|password123|123456)$",
    re.I,
)
_AUTH_REJECTION_TEXT_RE = re.compile(
    r"\b(?:incorrect\s+username\s+or\s+password|invalid\s+(?:credentials|username|password|login)|authentication\s+failed|login\s+failed|wrong\s+password)\b",
    re.I,
)


def is_auth_credential_field(item: Any) -> bool:
    """Return True when a DOM element or action step targets an auth/credential input."""
    if not isinstance(item, dict):
        return False
    if str(item.get("type") or "").strip().lower() == "password":
        return True
    blob = " ".join(
        str(item.get(k) or "")
        for k in ("selector", "name", "id", "label", "placeholder", "ariaLabel", "dataField")
    )
    normalized_blob = re.sub(r"([a-z])([A-Z])", r"\1 \2", re.sub(r"[_\-]+", " ", blob))
    return bool(_AUTH_CREDENTIAL_FIELD_RE.search(normalized_blob))


def is_login_form_dom(dom_summary: Optional[Dict[str, Any]]) -> List[Dict[str, str]]:
    """Extract auth/credential inputs when the DOM represents a login/authentication form."""
    if not isinstance(dom_summary, dict):
        return []
    elems = dom_summary.get("interactiveElements") or []
    auth_fields: List[Dict[str, str]] = []
    has_password = False
    for el in elems:
        if not isinstance(el, dict):
            continue
        if el.get("tag") not in ("input", "textarea", None):
            continue
        el_type = str(el.get("type") or "text").strip().lower()
        if el_type in ("hidden", "submit", "button", "checkbox", "radio"):
            continue
        if is_auth_credential_field(el):
            if el_type == "password":
                has_password = True
            auth_fields.append({
                "selector": re.sub(r"\s*\(row\s+\d+\)\s*$", "", str(el.get("selector") or "")).strip(),
                "type": el_type,
                "label": str(el.get("label") or el.get("placeholder") or el.get("name") or el.get("id") or "")[:80],
            })
    if has_password or len(auth_fields) >= 2:
        return auth_fields
    return []


def has_auth_rejection_text(dom_summary: Optional[Dict[str, Any]]) -> bool:
    """Return True when the page displays an authentication failure message."""
    if not isinstance(dom_summary, dict):
        return False
    blob = "\n".join(
        str(dom_summary.get(k) or "")
        for k in ("textExcerpt", "digest", "fullTextForValidation")
    )
    return bool(_AUTH_REJECTION_TEXT_RE.search(blob))


def has_explicit_auth_credentials(actions_hint: Optional[List[Dict[str, Any]]] = None, goal: str = "") -> bool:
    """Return True only when explicit non-placeholder auth values were provided by caller or user."""
    for st in (actions_hint or []):
        if not isinstance(st, dict):
            continue
        act = str(st.get("action") or st.get("type") or "").strip().lower()
        if act != "fill" or not is_auth_credential_field(st):
            continue
        val = str(st.get("value") or "").strip()
        if val and not _DUMMY_AUTH_PLACEHOLDER_RE.match(val):
            return True
    goal_str = str(goal or "")
    if re.search(r"(?:username|user|email|password|passwd|pwd)\s*[:=]\s*['\"]?[^\s'\"]+", goal_str, re.I):
        return True
    return False


def should_block_auth_fill(
    step: Dict[str, Any],
    dom_summary: Optional[Dict[str, Any]] = None,
    *,
    has_explicit_credentials: bool = False,
    from_actions_hint: bool = False,
) -> bool:
    """Block unprovided or placeholder fills on auth/credential inputs."""
    if not isinstance(step, dict):
        return False
    act = str(step.get("action") or step.get("type") or "").strip().lower()
    if act != "fill":
        return False
    targets_auth = is_auth_credential_field(step)
    if not targets_auth and isinstance(dom_summary, dict):
        step_sel = re.sub(r"\s*\(row\s+\d+\)\s*$", "", str(step.get("selector") or "")).strip()
        step_lbl = str(step.get("label") or "").strip().lower()
        for el in (dom_summary.get("interactiveElements") or []):
            if not isinstance(el, dict):
                continue
            el_sel = re.sub(r"\s*\(row\s+\d+\)\s*$", "", str(el.get("selector") or "")).strip()
            el_lbl = str(el.get("label") or "").strip().lower()
            if (step_sel and el_sel and step_sel == el_sel) or (step_lbl and el_lbl and step_lbl == el_lbl):
                if is_auth_credential_field(el):
                    targets_auth = True
                    break
    if not targets_auth:
        return False
    val = str(step.get("value") or "").strip()
    if _DUMMY_AUTH_PLACEHOLDER_RE.match(val):
        return True
    if not has_explicit_credentials and not from_actions_hint:
        return True
    if not has_explicit_credentials:
        return True
    return False


def _probe_loopback_url(port: int, timeout: float = 0.25) -> Optional[str]:
    """Return a reachable loopback URL for port (IPv4 127.0.0.1 first, then IPv6 ::1)."""
    for host, url_host in (("127.0.0.1", "127.0.0.1"), ("::1", "localhost")):
        try:
            with socket.create_connection((host, port), timeout=timeout):
                return f"http://{url_host}:{port}/"
        except OSError:
            continue
    return None


async def start_local_preview_server(
    project_root: str,
    command: str,
    port: int,
    timeout_s: float = 12.0,
    restart: bool = False,
) -> Dict[str, Any]:
    """Start a user-approved local loopback preview server and wait until port accepts TCP."""
    root_path = Path(str(project_root or "").strip())
    if not root_path.is_dir():
        return {"ok": False, "error": f"Project root directory does not exist: {project_root}"}
    if not isinstance(port, int) or port < 1 or port > 65535:
        return {"ok": False, "error": f"Invalid preview server port: {port}"}
    cmd_str = str(command or "").strip()
    if not cmd_str or cmd_str.lower() == "auto":
        detected = detect_project_preview_config(str(root_path))
        cmd_str = str(detected.get("command") or "")
        if not port:
            port = int(detected.get("port") or 8080)
    elif re.search(r"\bhttp\.server\b", cmd_str, re.I) and not (root_path / "index.html").is_file():
        detected = detect_project_preview_config(str(root_path))
        if str(detected.get("stack") or "").startswith("php") and _resolve_php_executable():
            docroot = str(detected.get("docroot") or ".")
            cmd_str = f"php -S 127.0.0.1:{port}" + (f" -t {docroot}" if docroot != "." else "")
    elif re.match(r"^(?:php\s+)?yii\s+serve\b", cmd_str, re.I) and (root_path / "web" / "index.php").is_file() and _resolve_php_executable():
        cmd_str = f"php -S 127.0.0.1:{port} -t web"
    elif re.search(r"\bphp\s+-S\b", cmd_str, re.I):
        cmd_str = re.sub(r"\b(php\s+-S\s+)localhost:", r"\g<1>127.0.0.1:", cmd_str, flags=re.I)
        if not re.search(r"(?:^|\s)-t\s+\S+", cmd_str):
            detected_php = detect_project_preview_config(str(root_path))
            php_docroot = str(detected_php.get("docroot") or ".")
            if php_docroot != ".":
                cmd_str = f"{cmd_str} -t {php_docroot}"
    if not cmd_str or any(ch in cmd_str for ch in (";", "|", "&", "`", ">", "<", "\n", "\r", "%", "^", "!", "(", ")")):
        return {"ok": False, "error": "Preview server command must be a single safe start command without shell chaining or metacharacters."}

    parts = shlex.split(cmd_str, posix=(os.name != "nt"))
    if os.name == "nt":
        parts = [tok[1:-1] if len(tok) >= 2 and tok[0] == tok[-1] and tok[0] in ('"', "'") else tok for tok in parts]
    if not parts:
        return {"ok": False, "error": "Preview server command is empty."}
    exe = parts[0].lower()
    if os.name == "nt" and exe in ("npm", "npx", "pnpm", "yarn"):
        parts[0] = f"{exe}.cmd"
    elif exe == "php":
        php_exe = _resolve_php_executable()
        if php_exe:
            parts[0] = php_exe

    key = _norm_root_key(str(root_path))
    if restart:
        stop_local_preview_servers(str(root_path))
        await asyncio.sleep(0.35)
    else:
        # If port is already listening, only reuse if owned by an alive preview server for this project_root.
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.4):
                owned_alive = any(
                    entry.get("proc") is not None
                    and entry["proc"].poll() is None
                    and int(entry.get("port") or 0) == port
                    for entry in _PREVIEW_SERVERS.get(key, [])
                )
                if owned_alive:
                    return {
                        "ok": True,
                        "alreadyRunning": True,
                        "port": port,
                        "url": f"http://127.0.0.1:{port}",
                    }
                return {
                    "ok": False,
                    "portConflict": True,
                    "port": port,
                    "error": f"Port {port} is already occupied by an external process. Stop that process or start on a different port.",
                }
        except OSError:
            pass

    candidate_ports = [port] + [p for p in (5000, 3000, 5173, 4173, 8000, 8080) if p != port]
    initially_open: set[int] = set()
    for cp in candidate_ports:
        if _probe_loopback_url(cp, timeout=0.15):
            initially_open.add(cp)

    proc = subprocess.Popen(
        parts,
        cwd=str(root_path),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        shell=False,
    )
    output_lines: List[str] = []
    detected_ports_from_output: List[int] = []

    def _drain_output() -> None:
        if not proc.stdout:
            return
        try:
            for line in proc.stdout:
                output_lines.append(line)
                for pat in (
                    r"https?://(?:localhost|127\.0\.0\.1):(\d{2,5})(?:/[^\s\"'<>]*)?",
                    r"listening on[^\d]*(?:port\s*|:)(\d{2,5})\b",
                ):
                    for m in re.finditer(pat, line, re.I):
                        try:
                            pnum = int(m.group(1))
                            if 1 <= pnum <= 65535 and pnum not in detected_ports_from_output:
                                detected_ports_from_output.append(pnum)
                        except ValueError:
                            pass
        except Exception:
            pass

    import threading as _threading
    _threading.Thread(target=_drain_output, daemon=True).start()

    server_entry: Dict[str, Any] = {
        "pid": proc.pid,
        "proc": proc,
        "port": port,
        "command": cmd_str,
    }
    _PREVIEW_SERVERS.setdefault(key, []).append(server_entry)

    def _remove_server_entry() -> None:
        entries = _PREVIEW_SERVERS.get(key)
        if entries and server_entry in entries:
            entries.remove(server_entry)
            if not entries:
                _PREVIEW_SERVERS.pop(key, None)

    deadline = time.monotonic() + max(2.0, min(20.0, float(timeout_s)))
    while time.monotonic() < deadline:
        for dp in list(detected_ports_from_output):
            dp_url = _probe_loopback_url(dp, timeout=0.25)
            if dp_url:
                server_entry["port"] = dp
                return {
                    "ok": True,
                    "pid": proc.pid,
                    "port": dp,
                    "url": dp_url,
                    "command": cmd_str,
                    **({"note": f"Server started on detected port {dp} instead of requested {port}."} if dp != port else {}),
                }
        if proc.poll() is not None:
            await asyncio.sleep(0.1)
            out_tail = "".join(output_lines)[-800:]
            _remove_server_entry()
            m_addr = re.search(
                r"(?:EADDRINUSE|EACCES|WinError\s*10048|Address already in use)[^\d]*(?:(?:127\.0\.0\.1|localhost|0\.0\.0\.0|::):|\bport\s*)?(\d{2,5})",
                out_tail,
                re.I,
            )
            if m_addr:
                used_port = int(m_addr.group(1))
                owned_ports = {
                    int(entry.get("port") or 0)
                    for entry in _PREVIEW_SERVERS.get(key, [])
                    if entry.get("proc") is not None and entry["proc"].poll() is None
                }
                if used_port not in owned_ports:
                    return {
                        "ok": False,
                        "portConflict": True,
                        "pid": proc.pid,
                        "port": used_port,
                        "exitCode": proc.returncode,
                        "error": f"Port {used_port} is already occupied by another process (EADDRINUSE). Stop that process or run on a different port.",
                    }
                try:
                    with socket.create_connection(("127.0.0.1", used_port), timeout=0.4):
                        return {
                            "ok": True,
                            "alreadyRunning": True,
                            "port": used_port,
                            "url": f"http://127.0.0.1:{used_port}/",
                            "command": cmd_str,
                        }
                except OSError:
                    pass
            return {
                "ok": False,
                "pid": proc.pid,
                "port": port,
                "exitCode": proc.returncode,
                "error": f"Preview server exited early with code {proc.returncode}: {out_tail.strip()}",
            }
        if port not in initially_open:
            port_url = _probe_loopback_url(port, timeout=0.25)
            if port_url:
                server_entry["port"] = port
                return {
                    "ok": True,
                    "pid": proc.pid,
                    "port": port,
                    "url": port_url,
                    "command": cmd_str,
                }
        if time.monotonic() >= deadline - max(1.0, float(timeout_s) - 1.5):
            for cp in candidate_ports:
                if cp == port or cp in initially_open:
                    continue
                cp_url = _probe_loopback_url(cp, timeout=0.2)
                if cp_url:
                    server_entry["port"] = cp
                    return {
                        "ok": True,
                        "pid": proc.pid,
                        "port": cp,
                        "url": cp_url,
                        "command": cmd_str,
                        "note": f"Server started on detected port {cp} instead of requested {port}.",
                    }
        await asyncio.sleep(0.25)

    # Terminate hung process on startup timeout and clean up tracking entry.
    if proc.poll() is None:
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=5)
            else:
                proc.terminate()
                proc.wait(timeout=2.0)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    _remove_server_entry()
    return {
        "ok": False,
        "pid": proc.pid,
        "port": port,
        "error": f"Preview server did not open 127.0.0.1:{port} within {timeout_s:.0f}s.",
    }
