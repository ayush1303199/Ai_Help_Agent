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
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

DEFAULT_OVERALL_TIMEOUT_S = 30.0
DEFAULT_ACTION_TIMEOUT_MS = 8000
MAX_TEXT_EXCERPT_CHARS = 2000
MAX_CAPTURED_ERRORS = 50
ALLOWED_ACTIONS = ("click", "fill", "wait_for_selector", "press")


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
