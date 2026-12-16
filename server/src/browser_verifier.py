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
            """() => {
                const title = document.title || '';
                const text = (document.body && document.body.innerText ? document.body.innerText : '').trim().slice(0, 1800);
                const interactive = [];
                const els = document.querySelectorAll('a, button, input, select, textarea, [role="button"]');
                for (const el of Array.from(els).slice(0, 35)) {
                    const rect = el.getBoundingClientRect();
                    if (rect.width === 0 && rect.height === 0) continue;
                    interactive.push({
                        tag: el.tagName.toLowerCase(),
                        type: el.getAttribute('type') || undefined,
                        id: el.id || undefined,
                        name: el.getAttribute('name') || undefined,
                        placeholder: el.getAttribute('placeholder') || undefined,
                        ariaLabel: el.getAttribute('aria-label') || undefined,
                        text: (el.innerText || el.value || '').trim().slice(0, 60) || undefined,
                        href: el.getAttribute('href') || undefined,
                    });
                }
                return { title, url: window.location.href, textExcerpt: text, interactiveElements: interactive };
            }"""
        )
        return summary if isinstance(summary, dict) else {"title": "", "url": "", "textExcerpt": "", "interactiveElements": []}
    except Exception:
        return {"title": "", "url": str(getattr(page, "url", "") or ""), "textExcerpt": "", "interactiveElements": []}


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
    await on_event({
        "type": "browser_subagent_frame",
        "runId": run_id,
        "url": str(getattr(page, "url", "") or ""),
        "title": title,
        "imageBase64": b64,
        "viewport": {"width": 1280, "height": 800},
        "cursor": cursor,
        "loadError": load_error,
    })
    return b64 or None


async def _execute_subagent_step(
    page: Any,
    step: Dict[str, Any],
    action_timeout_ms: int,
    on_event: Optional[Callable[[Dict[str, Any]], Awaitable[None]]],
    run_id: str,
) -> Dict[str, Any]:
    action_type = str(step.get("type") or step.get("action") or "").strip().lower()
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
            cursor = {"x": float(x_val), "y": float(y_val), "label": label_hint or "Click"}
            await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
            await page.mouse.click(float(x_val), float(y_val))
        else:
            locator = page.get_by_text(str(step["text"]), exact=False).first if step.get("text") and not selector else page.locator(selector).first
            box = await locator.bounding_box(timeout=action_timeout_ms)
            cursor = {
                "x": round(box["x"] + box["width"] / 2, 1),
                "y": round(box["y"] + box["height"] / 2, 1),
                "label": label_hint or "Click",
            } if box else None
            await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
            await locator.click(timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"clicked": label_hint or "coordinates"}

    if action_type == "fill":
        val = str(step.get("value") or "")
        if on_event:
            await on_event({
                "type": "browser_subagent_status",
                "runId": run_id,
                "phase": "using_browser",
                "label": f'Filling {label_hint or "field"} with "{val[:40]}"...',
            })
        locator = page.get_by_label(str(step["label"]), exact=False).first if step.get("label") and not selector else page.locator(selector).first
        box = await locator.bounding_box(timeout=action_timeout_ms)
        cursor = {
            "x": round(box["x"] + box["width"] / 2, 1),
            "y": round(box["y"] + box["height"] / 2, 1),
            "label": label_hint or "Fill",
        } if box else None
        await _emit_subagent_frame(page, on_event, run_id, cursor=cursor)
        await locator.fill(val, timeout=action_timeout_ms)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"filled": label_hint}

    if action_type == "press":
        key = str(step.get("key") or step.get("value") or "Enter")
        if selector:
            await page.press(selector, key, timeout=action_timeout_ms)
        else:
            await page.keyboard.press(key)
        await _emit_subagent_frame(page, on_event, run_id)
        return {"pressed": key}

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
) -> Dict[str, Any]:
    """Run an interactive, cancellable Playwright Browser Tester subagent."""
    validated_url = validate_localhost_url(url)
    origin = extract_url_origin(validated_url)
    active_run_id = run_id or f"browser-{uuid.uuid4().hex[:10]}"
    ev = cancel_event or register_browser_subagent_cancel(active_run_id)
    if cancel_event is not None:
        _ACTIVE_BROWSER_SUBAGENTS[active_run_id] = cancel_event

    console_errors: List[str] = []
    http_errors: List[Dict[str, Any]] = []
    executed_steps: List[Dict[str, Any]] = []
    browser = None
    context = None
    page = None

    async def _emit(payload: Dict[str, Any]) -> None:
        if on_event:
            try:
                await on_event(payload)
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

        async with async_playwright() as p:
            if ev.is_set():
                await _emit({"type": "browser_subagent_status", "runId": active_run_id, "phase": "stopped", "label": "Stopped by user."})
                return {"ok": False, "stopped": True, "runId": active_run_id, "url": validated_url, "origin": origin}

            browser = await p.chromium.launch(headless=True)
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

            try:
                await page.goto(validated_url, wait_until="domcontentloaded", timeout=action_timeout_ms)
            except Exception as nav_exc:
                code = _classify_navigation_error(nav_exc)
                await _emit_subagent_frame(page, on_event, active_run_id, load_error=code)
                await _emit({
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
                await page.wait_for_load_state("networkidle", timeout=min(3000, action_timeout_ms))
            except Exception:
                pass

            await _emit_subagent_frame(page, on_event, active_run_id)

            deadline = time.monotonic() + max(5.0, float(overall_timeout_s or DEFAULT_SUBAGENT_TIMEOUT_S))
            for hint_step in (actions_hint or []):
                if ev.is_set() or time.monotonic() >= deadline:
                    break
                if not isinstance(hint_step, dict):
                    continue
                res = await _execute_subagent_step(page, hint_step, action_timeout_ms, on_event, active_run_id)
                executed_steps.append({"step": hint_step, "result": res})
                if res.get("finished"):
                    break

            if step_callback is not None and not ev.is_set():
                for round_idx in range(8):
                    if ev.is_set() or time.monotonic() >= deadline:
                        break
                    await _emit({
                        "type": "browser_subagent_status",
                        "runId": active_run_id,
                        "phase": "thinking",
                        "label": "Thinking...",
                    })
                    dom_summary = await _extract_dom_summary(page)
                    next_step = await step_callback(dom_summary, round_idx, executed_steps)
                    if not isinstance(next_step, dict) or not next_step:
                        break
                    res = await _execute_subagent_step(page, next_step, action_timeout_ms, on_event, active_run_id)
                    executed_steps.append({"step": next_step, "result": res})
                    if res.get("finished"):
                        break

            if ev.is_set():
                await _emit({"type": "browser_subagent_status", "runId": active_run_id, "phase": "stopped", "label": "Stopped by user."})
                return {
                    "ok": False,
                    "stopped": True,
                    "runId": active_run_id,
                    "url": validated_url,
                    "finalUrl": str(page.url or validated_url),
                    "origin": origin,
                    "executedSteps": executed_steps,
                    "consoleErrors": console_errors,
                    "httpErrors": http_errors,
                }

            final_dom = await _extract_dom_summary(page)
            await _emit_subagent_frame(page, on_event, active_run_id)
            ok = len(console_errors) == 0 and len(http_errors) == 0
            await _emit({
                "type": "browser_subagent_status",
                "runId": active_run_id,
                "phase": "completed",
                "label": f"Completed {len(executed_steps)} browser step(s)" if executed_steps else "Inspected live page",
            })
            return {
                "ok": ok,
                "available": True,
                "runId": active_run_id,
                "url": validated_url,
                "finalUrl": str(page.url or validated_url),
                "origin": origin,
                "title": final_dom.get("title") or "",
                "textExcerpt": str(final_dom.get("textExcerpt") or "")[:MAX_TEXT_EXCERPT_CHARS],
                "interactiveElements": (final_dom.get("interactiveElements") or [])[:20],
                "executedSteps": executed_steps,
                "consoleErrors": console_errors,
                "httpErrors": http_errors,
                "consoleErrorCount": len(console_errors),
                "httpErrorCount": len(http_errors),
                "goal": goal,
            }
    finally:
        unregister_browser_subagent_cancel(active_run_id)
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

    proc = subprocess.Popen(
        parts,
        cwd=str(root_path),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        shell=False,
    )
    key = _norm_root_key(str(root_path))
    _PREVIEW_SERVERS.setdefault(key, []).append({
        "pid": proc.pid,
        "proc": proc,
        "port": port,
        "command": cmd_str,
    })

    deadline = time.monotonic() + max(2.0, min(20.0, float(timeout_s)))
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            out_tail = ""
            try:
                if proc.stdout:
                    out_tail = (proc.stdout.read() or "")[-800:]
            except Exception:
                pass
            return {
                "ok": False,
                "pid": proc.pid,
                "port": port,
                "exitCode": proc.returncode,
                "error": f"Preview server exited early with code {proc.returncode}: {out_tail.strip()}",
            }
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.35):
                return {
                    "ok": True,
                    "pid": proc.pid,
                    "port": port,
                    "url": f"http://127.0.0.1:{port}",
                    "command": cmd_str,
                }
        except OSError:
            await asyncio.sleep(0.25)

    return {
        "ok": False,
        "pid": proc.pid,
        "port": port,
        "error": f"Preview server did not open 127.0.0.1:{port} within {timeout_s:.0f}s.",
    }
