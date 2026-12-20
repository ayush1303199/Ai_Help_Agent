"""Localhost-only headless browser verifier using Playwright.

Designed to be safe, bounded, and resilient:
- Allows ONLY http://localhost:* and http://127.0.0.1:* URLs.
- Gracefully handles missing Playwright / Chromium without crashing the server.
- Enforces hard overall (30s) and per-action (8s) timeouts with guaranteed cleanup.
"""

from __future__ import annotations

import asyncio
import base64
import os
import re
import shlex
import socket
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional
from urllib.parse import urlparse

DEFAULT_OVERALL_TIMEOUT_S = 30.0
DEFAULT_SUBAGENT_TIMEOUT_S = 60.0
DEFAULT_ACTION_TIMEOUT_MS = 8000
MAX_TEXT_EXCERPT_CHARS = 2000
MAX_CAPTURED_ERRORS = 50
ALLOWED_ACTIONS = ("click", "fill", "wait_for_selector", "press")
SUBAGENT_ACTIONS = (
    "navigate",
    "reload",
    "click",
    "fill",
    "press",
    "wait",
    "upload_file",
    "drag_and_drop",
    "extract_dom_summary",
    "finish",
)

_ACTIVE_BROWSER_SUBAGENTS: Dict[str, asyncio.Event] = {}


def extract_url_origin(url: str) -> str:
    """Validate localhost URL and return normalized host:port origin."""
    validated = validate_localhost_url(url)
    parsed = urlparse(validated)
    host = (parsed.hostname or "localhost").lower()
    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    return f"{host}:{port}"


def register_browser_subagent_cancel(run_id: str) -> asyncio.Event:
    ev = asyncio.Event()
    _ACTIVE_BROWSER_SUBAGENTS[run_id] = ev
    return ev


def unregister_browser_subagent_cancel(run_id: str) -> None:
    _ACTIVE_BROWSER_SUBAGENTS.pop(run_id, None)


def request_browser_subagent_stop(run_id: Optional[str] = None) -> Dict[str, Any]:
    """Signal one or all active browser tester subagents to stop immediately."""
    stopped_ids: List[str] = []
    if run_id and run_id in _ACTIVE_BROWSER_SUBAGENTS:
        _ACTIVE_BROWSER_SUBAGENTS[run_id].set()
        stopped_ids.append(run_id)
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
    return str(file_path)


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

    try:
        async with async_playwright() as p:
            try:
                browser = await p.chromium.launch(headless=True)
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

            await page.goto(url, wait_until="domcontentloaded", timeout=action_timeout_ms)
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
    timeout_s = max(1.0, min(60.0, float(overall_timeout_s or DEFAULT_OVERALL_TIMEOUT_S)))
    per_action_ms = max(1000, min(20000, int(action_timeout_ms or DEFAULT_ACTION_TIMEOUT_MS)))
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
                const statusNodes = Array.from(document.querySelectorAll('[role="status"], [role="alert"], .status, .alert, .message, p'))
                    .map(n => (n.innerText || '').trim())
                    .filter(t => t && t.length <= 120)
                    .slice(0, 4);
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
                    const labelEl = el.closest('label');
                    const labelText = labelEl ? ((labelEl.innerText || '').split('\n')[0] || '').trim().slice(0, 32) : '';
                    const text = ((el.innerText || el.value || '') + '').trim().slice(0, 50);
                    const href = el.getAttribute('href') || '';
                    const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
                    let exactSelector = tag;
                    if (id) {
                        exactSelector = '#' + id;
                    } else if (name) {
                        exactSelector = tag + '[name="' + name + '"]';
                    } else if (dataField) {
                        const baseSel = tag + '[data-field="' + dataField + '"]';
                        const matches = document.querySelectorAll(baseSel);
                        if (matches.length > 1) {
                            const idx = Array.from(matches).indexOf(el);
                            exactSelector = baseSel + ' (row ' + Math.max(0, idx) + ')';
                        } else {
                            exactSelector = baseSel;
                        }
                    } else if (dataScalar) {
                        exactSelector = tag + '[data-scalar="' + dataScalar + '"]';
                    } else if (isField && labelText) {
                        exactSelector = 'label:has-text("' + labelText.replace(/"/g, '\\"') + '") ' + tag;
                    } else if (isField && placeholder) {
                        exactSelector = tag + '[placeholder="' + placeholder.replace(/"/g, '\\"') + '"]';
                    } else if (tag === 'button' && type === 'submit') {
                        exactSelector = 'button[type="submit"]';
                    } else if (tag === 'button' && text) {
                        exactSelector = 'button:has-text("' + text.replace(/"/g, '\\"') + '")';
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
                const text = (document.body && document.body.innerText ? document.body.innerText : '').trim().slice(0, 600);
                const digestParts = [
                    title ? `Title: ${title}` : '',
                    `URL: ${url}`,
                    headings.length ? `Headings: ${headings.join(' | ')}` : '',
                    statusNodes.length ? `Status: ${statusNodes.join(' | ')}` : '',
                    lines.length ? `Interactive:\n${lines.join('\n')}` : '',
                ].filter(Boolean);
                const digest = digestParts.join('\n').slice(0, 1400);
                return { title, url, textExcerpt: text, statusText: statusNodes.join(' | '), interactiveElements: interactive, digest };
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
    await on_event({
        "type": "browser_subagent_frame",
        "runId": run_id,
        "url": raw_u,
        "title": title,
        "imageBase64": b64,
        "viewport": {"width": 1280, "height": 800},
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
    """Detect unresolved visible validation/error messages when no success indicator is present."""
    text_excerpt = str(dom_summary.get("textExcerpt") or "")
    digest = str(dom_summary.get("digest") or "")
    combined = f"{text_excerpt}\n{digest}"
    if "saved successfully" in combined.lower():
        return []
    val_re = re.compile(
        r"(?:\bis\s+required\b|\bmust\s+contain\b|\bmust\s+be\b|\bcannot\s+be\s+empty\b|\bfailed\s+to\b|\bvalidation\s+error\b|\binvalid\s+(?:input|value|number|field)\b)",
        re.I,
    )
    found: List[str] = []
    for raw_line in text_excerpt.splitlines():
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
                const docW = document.documentElement.scrollWidth || vw;
                if (docW > vw + 8) {
                    found.push({
                        severity: 'medium',
                        type: 'horizontal_overflow',
                        area: 'document',
                        description: `Page scrollWidth (${docW}px) exceeds viewport width (${vw}px).`,
                    });
                }
                const nodes = Array.from(document.querySelectorAll('h1, h2, h3, button, input, select, textarea, a, [role="button"]')).slice(0, 40);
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
                    if ((style.overflow === 'hidden' || style.overflowX === 'hidden' || style.overflow === 'clip') && (el.scrollWidth > el.clientWidth + 6 || el.scrollHeight > el.clientHeight + 6)) {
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
                            if (hGap >= -2 && hGap <= 2) {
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
                    const lefts = inputs.map((b) => Math.round(b.r.left));
                    const uniqueLefts = new Set(lefts);
                    if (uniqueLefts.size >= 3) {
                        found.push({
                            severity: 'medium',
                            type: 'alignment_glitch',
                            area: 'form_inputs',
                            description: `Form inputs are unevenly aligned across ${uniqueLefts.size} horizontal offsets (wrapping/inline crowding).`,
                        });
                    }
                }
                return found.slice(0, 8);
            }"""
        )
        return [i for i in (issues or []) if isinstance(i, dict)]
    except Exception:
        return []


async def _execute_subagent_step(
    page: Any,
    step: Dict[str, Any],
    action_timeout_ms: int,
    on_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]],
    run_id: str,
    project_root: Optional[str] = None,
) -> Dict[str, Any]:
    action_type = str(step.get("type") or step.get("action") or "").strip().lower()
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
            return {"skipped": "empty action"}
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
        await page.goto(nav_url, wait_until="domcontentloaded", timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"navigated": nav_url}

    if action_type == "reload":
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": "Reloading page...",
            })
        await page.reload(wait_until="domcontentloaded", timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"reloaded": True}

    if action_type == "wait":
        ms = max(50, min(5000, int(step.get("ms") or 500)))
        await asyncio.sleep(ms / 1000.0)
        return {"waitedMs": ms}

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
                    const proto = el.tagName === 'TEXTAREA'
                        ? window.HTMLTextAreaElement?.prototype
                        : window.HTMLInputElement?.prototype;
                    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                    if (setter && el.value !== v) setter.call(el, v);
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

    if action_type == "press":
        key = str(step.get("key") or step.get("value") or "Enter")
        if selector:
            await page.press(selector, key, timeout=action_timeout_ms)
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
        src_loc = page.locator(src_sel).first
        tgt_loc = page.locator(tgt_sel).first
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
    ev = cancel_event or register_browser_subagent_cancel(active_run_id)
    if cancel_event is not None:
        _ACTIVE_BROWSER_SUBAGENTS[active_run_id] = cancel_event

    console_errors: List[str] = []
    page_errors: List[Dict[str, Any]] = []
    http_errors: List[Dict[str, Any]] = []
    failed_requests: List[Dict[str, Any]] = []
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
                if getattr(msg, "type", "") == "error" and len(console_errors) < MAX_CAPTURED_ERRORS:
                    txt = str(getattr(msg, "text", "") or "console.error")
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
                if status >= 400 and len(http_errors) < MAX_CAPTURED_ERRORS:
                    req = getattr(resp, "request", None)
                    method = str(getattr(req, "method", "") or "GET") if req else "GET"
                    entry: Dict[str, Any] = {
                        "method": method,
                        "url": str(getattr(resp, "url", "")),
                        "status": status,
                        "statusText": str(getattr(resp, "status_text", "") or ""),
                    }
                    http_errors.append(entry)
                    failed_requests.append(entry)
                    try:
                        pending_resp_tasks.append(asyncio.create_task(_capture_failed_resp(resp, entry)))
                    except Exception:
                        pass
            except Exception:
                pass

        target_page.on("console", _on_console)
        target_page.on("pageerror", _on_pageerror)
        target_page.on("response", _on_response)
        try:
            try:
                await target_page.goto(validated_url, wait_until="domcontentloaded", timeout=action_timeout_ms)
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

            deadline = time.monotonic() + max(5.0, float(overall_timeout_s or DEFAULT_SUBAGENT_TIMEOUT_S))
            for hint_step in (actions_hint or []):
                if ev.is_set() or time.monotonic() >= deadline:
                    break
                if not isinstance(hint_step, dict):
                    continue
                res = await _execute_subagent_step(target_page, hint_step, action_timeout_ms, eff_on_event, active_run_id)
                executed_steps.append({"step": hint_step, "result": res})
                if res.get("finished"):
                    break

            if eff_step_cb is not None and not ev.is_set():
                add_item_clicks = 0
                goal_lower = str(goal or "").lower()
                is_complex_goal = any(
                    k in goal_lower
                    for k in ("multi", "page", "paginat", "modal", "drawer", "tab", "login", "auth", "filter", "search", "wizard", "flow")
                )
                effective_max_rounds = max(
                    1,
                    min(10, int(max_rounds) if isinstance(max_rounds, int) and max_rounds > 0 else (8 if is_complex_goal else 6)),
                )
                for round_idx in range(effective_max_rounds):
                    if ev.is_set() or time.monotonic() >= deadline:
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
                            add_res = await _execute_subagent_step(target_page, add_step, action_timeout_ms, eff_on_event, active_run_id)
                            executed_steps.append({"step": add_step, "result": add_res})
                            dom_summary = await _extract_dom_summary(target_page)
                        except Exception:
                            pass
                    if round_idx == 0 and not dom_summary.get("screenshotDataUrl"):
                        shot_url = await _capture_compressed_screenshot_b64(target_page)
                        if shot_url:
                            dom_summary["screenshotDataUrl"] = shot_url
                    next_step = await eff_step_cb(dom_summary, round_idx, executed_steps)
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
                        if ev.is_set() or time.monotonic() >= deadline:
                            break
                        try:
                            res = await _execute_subagent_step(target_page, batch_step, action_timeout_ms, eff_on_event, active_run_id, project_root=project_root)
                            executed_steps.append({"step": batch_step, "result": res})
                            act_l = str(batch_step.get("action") or batch_step.get("type") or "").strip().lower()
                            if act_l in ("click", "navigate", "reload") and len(checkpoint_screenshots) < 5:
                                mid_shot = await _capture_compressed_screenshot_b64(target_page)
                                if mid_shot:
                                    lbl = str(batch_step.get("text") or batch_step.get("url") or batch_step.get("selector") or act_l)[:28]
                                    checkpoint_screenshots.append({"label": f'{act_l.capitalize()}: {lbl}', "dataUrl": mid_shot})
                            if res.get("finished"):
                                finished_batch = True
                                break
                        except Exception as step_exc:
                            executed_steps.append({"step": batch_step, "result": {"ok": False, "error": str(step_exc)}})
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
                    "consoleErrors": console_errors,
                    "httpErrors": http_errors,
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
            for es in executed_steps:
                st = es.get("step") if isinstance(es, dict) else None
                if not isinstance(st, dict):
                    continue
                act_name = str(st.get("action") or st.get("type") or "").strip().lower()
                if act_name == "fill":
                    tgt = str(st.get("selector") or st.get("label") or "field")
                    val_preview = str(st.get("value") or "")[:24]
                    sub_step_logs.append(f'Filled {tgt} = "{val_preview}"')
                elif act_name == "click":
                    tgt = str(st.get("text") or st.get("selector") or "element")
                    sub_step_logs.append(f'Clicked "{tgt}"')
                elif act_name in ("navigate", "reload", "press"):
                    sub_step_logs.append(f"{act_name.capitalize()} {st.get('url') or st.get('key') or ''}".strip())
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
            blank_page = (
                not str(final_dom.get("textExcerpt") or "").strip()
                and not (final_dom.get("interactiveElements") or [])
            )
            ok = (
                len(console_errors) == 0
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
                "digest": str(final_dom.get("digest") or "")[:800],
                "interactiveElements": (final_dom.get("interactiveElements") or [])[:12],
                "executedSteps": executed_steps,
                "subSteps": sub_step_logs,
                "checkpointScreenshots": checkpoint_screenshots[:6],
                "consoleErrors": console_errors,
                "pageErrors": page_errors,
                "httpErrors": http_errors,
                "failedRequests": failed_requests,
                "validationErrors": validation_errors,
                "visualIssues": visual_issues,
                **({"screenshotDataUrl": final_screenshot} if final_screenshot else {}),
                "blankPage": blank_page,
                "consoleErrorCount": len(console_errors),
                "httpErrorCount": len(http_errors),
                "goal": goal,
            }
        finally:
            await _emit_agent_overlay(project_root, _build_agent_overlay_payload(active=False))
            try:
                target_page.remove_listener("console", _on_console)
                target_page.remove_listener("pageerror", _on_pageerror)
                target_page.remove_listener("response", _on_response)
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

        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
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
    if not cmd_str or any(ch in cmd_str for ch in (";", "|", "&", "`", ">", "<", "\n", "\r")):
        return {"ok": False, "error": "Preview server command must be a single safe start command without shell chaining."}

    parts = shlex.split(cmd_str, posix=(os.name != "nt"))
    if not parts:
        return {"ok": False, "error": "Preview server command is empty."}
    exe = parts[0].lower()
    if os.name == "nt" and exe in ("npm", "npx", "pnpm", "yarn"):
        parts[0] = f"{exe}.cmd"

    if restart:
        stop_local_preview_servers(str(root_path))
        await asyncio.sleep(0.35)
    else:
        # If port is already listening, return immediately without spawning a duplicate.
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.4):
                return {
                    "ok": True,
                    "alreadyRunning": True,
                    "port": port,
                    "url": f"http://127.0.0.1:{port}",
                }
        except OSError:
            pass

    candidate_ports = [port] + [p for p in (5000, 3000, 5173, 4173, 8000, 8080) if p != port]
    initially_open: set[int] = set()
    for cp in candidate_ports:
        try:
            with socket.create_connection(("127.0.0.1", cp), timeout=0.15):
                initially_open.add(cp)
        except OSError:
            pass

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

    key = _norm_root_key(str(root_path))
    _PREVIEW_SERVERS.setdefault(key, []).append({
        "pid": proc.pid,
        "proc": proc,
        "port": port,
        "command": cmd_str,
    })

    deadline = time.monotonic() + max(2.0, min(20.0, float(timeout_s)))
    while time.monotonic() < deadline:
        for dp in list(detected_ports_from_output):
            try:
                with socket.create_connection(("127.0.0.1", dp), timeout=0.25):
                    return {
                        "ok": True,
                        "pid": proc.pid,
                        "port": dp,
                        "url": f"http://127.0.0.1:{dp}/",
                        "command": cmd_str,
                        **({"note": f"Server started on detected port {dp} instead of requested {port}."} if dp != port else {}),
                    }
            except OSError:
                pass
        if proc.poll() is not None:
            await asyncio.sleep(0.1)
            out_tail = "".join(output_lines)[-800:]
            m_addr = re.search(r"EADDRINUSE[^\d]*(?:127\.0\.0\.1|localhost|0\.0\.0\.0|::):(\d{2,5})", out_tail)
            if m_addr:
                used_port = int(m_addr.group(1))
                owned_ports = {
                    int(entry.get("port") or 0)
                    for entry in _PREVIEW_SERVERS.get(key, [])[:-1]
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
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    return {
                        "ok": True,
                        "pid": proc.pid,
                        "port": port,
                        "url": f"http://127.0.0.1:{port}/",
                        "command": cmd_str,
                    }
            except OSError:
                pass
        if time.monotonic() >= deadline - max(1.0, float(timeout_s) - 1.5):
            for cp in candidate_ports:
                if cp == port or cp in initially_open:
                    continue
                try:
                    with socket.create_connection(("127.0.0.1", cp), timeout=0.2):
                        return {
                            "ok": True,
                            "pid": proc.pid,
                            "port": cp,
                            "url": f"http://127.0.0.1:{cp}/",
                            "command": cmd_str,
                            "note": f"Server started on detected port {cp} instead of requested {port}.",
                        }
                except OSError:
                    pass
        await asyncio.sleep(0.25)

    return {
        "ok": False,
        "pid": proc.pid,
        "port": port,
        "error": f"Preview server did not open 127.0.0.1:{port} within {timeout_s:.0f}s.",
    }
