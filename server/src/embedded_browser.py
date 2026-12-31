"""Persistent headless Embedded Chromium Engine for Coding Agent Dock.

Runs strictly headless (headless=True) via Playwright + CDP Screencast:
- Per-project BrowserContext with multi-tab management.
- Captures all target="_blank" and window.open() popups as in-dock tabs (zero external windows).
- Real-time CDP Page.startScreencast JPEG streaming.
- Full mouse, wheel, keyboard, paste, and navigation input forwarding.
- Shared live tab takeover/release for the AI Browser Tester subagent.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set
from urllib.parse import urlparse

try:
    from backend_config import env_timeout_seconds as _env_timeout_seconds
except Exception:
    def _env_timeout_seconds(name: str, default: float, min_value: float = 0.0) -> float:
        raw = str(os.getenv(name) or "").strip()
        if not raw:
            return float(default)
        try:
            parsed = float(raw)
        except ValueError:
            return float(default)
        return float(default) if parsed < min_value else parsed


def _nav_timeout_ms() -> int:
    return max(1000, int(_env_timeout_seconds("AI_BROWSER_NAV_TIMEOUT_S", 30.0, 1.0) * 1000))


def _action_timeout_ms() -> int:
    raw = str(os.getenv("AI_BROWSER_ACTION_TIMEOUT_MS") or "").strip()
    if raw:
        try:
            val = int(float(raw))
            if val >= 1000:
                return val
        except ValueError:
            pass
    return max(1000, int(_env_timeout_seconds("AI_BROWSER_ACTION_TIMEOUT_S", 15.0, 1.0) * 1000))


def _idle_timeout_ms() -> int:
    return max(500, int(_env_timeout_seconds("AI_BROWSER_NETWORKIDLE_TIMEOUT_S", 5.0, 0.5) * 1000))


logger = logging.getLogger(__name__)

DEFAULT_VIEWPORT_WIDTH = 1280
DEFAULT_VIEWPORT_HEIGHT = 800
MAX_CAPTURED_DIAGNOSTICS = 50
MIN_FRAME_INTERVAL_S = 0.05  # ~20 fps cap

NEW_TAB_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>New Tab</title>
  <style>
    body {
      margin: 0; height: 100vh; display: flex; flex-direction: column;
      align-items: center; justify-content: center;
      background: #0d1117; color: #94a3b8;
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
    }
    .card {
      text-align: center; padding: 28px 36px; border-radius: 16px;
      border: 1px solid #1e293b; background: #121620; max-width: 420px;
    }
    h1 { margin: 0 0 8px; font-size: 18px; color: #e2e8f0; }
    p { margin: 0; font-size: 13px; line-height: 1.5; color: #64748b; }
    code { color: #38bdf8; font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Embedded Chromium</h1>
    <p>Enter a URL in the omnibox above (e.g. <code>http://127.0.0.1:5000</code> or <code>https://example.com</code>) and press Enter.</p>
  </div>
</body>
</html>"""


def _browser_profiles_root() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return Path(base) / "Ai_Help_Agent" / "browser_profiles"


def _project_storage_state_path(project_root: Optional[str]) -> Path:
    key = _norm_project_key(project_root)
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return _browser_profiles_root() / digest / "storage_state.json"


async def launch_chromium_with_fallback(
    pw: Any,
    *,
    headless: bool = True,
    args: Optional[List[str]] = None,
) -> Any:
    """Launch installed Google Chrome, then Microsoft Edge, then bundled Playwright Chromium."""
    launch_kwargs: Dict[str, Any] = {"headless": headless}
    if args:
        launch_kwargs["args"] = list(args)
    last_exc: Optional[Exception] = None
    for channel in ("chrome", "msedge", None):
        try:
            if channel is not None:
                return await pw.chromium.launch(channel=channel, **launch_kwargs)
            return await pw.chromium.launch(**launch_kwargs)
        except Exception as exc:
            last_exc = exc
            continue
    assert last_exc is not None
    raise last_exc


class MissingBrowserBinaryError(RuntimeError):
    """Actionable error when Playwright Chromium binary is missing or mismatched."""

    def __init__(self, browsers_path: str, detail: str = "") -> None:
        self.browsers_path = browsers_path
        self.install_hint = "Run: npx playwright install chromium (or python -m playwright install chromium)"
        msg = f"Playwright Chromium binary is missing (PLAYWRIGHT_BROWSERS_PATH={browsers_path or 'default'}). {self.install_hint}"
        if detail:
            msg = f"{msg} Detail: {detail[:200]}"
        super().__init__(msg)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ok": False,
            "missingBrowserBinary": True,
            "playwrightBrowsersPath": self.browsers_path,
            "installHint": self.install_hint,
            "error": str(self),
        }


def _norm_project_key(project_root: Optional[str]) -> str:
    raw = str(project_root or "").strip()
    if not raw:
        return "__default__"
    try:
        return os.path.normcase(os.path.abspath(raw))
    except Exception:
        return raw.lower()


def normalize_browser_url(raw_url: str) -> str:
    raw = str(raw_url or "").strip()
    if not raw:
        return "about:blank"
    if raw.startswith(("http://", "https://", "data:", "about:")):
        return raw
    if raw.lower().startswith(("localhost", "127.0.0.1", "[::1]")):
        return f"http://{raw}"
    if "." in raw and " " not in raw:
        return f"https://{raw}"
    return f"https://www.google.com/search?q={raw}"


def _classify_load_error(exc: Exception) -> str:
    msg = str(exc or "")
    for code in (
        "ERR_CONNECTION_REFUSED",
        "ERR_CONNECTION_TIMED_OUT",
        "ERR_NAME_NOT_RESOLVED",
        "ERR_EMPTY_RESPONSE",
        "ERR_INTERNET_DISCONNECTED",
        "ERR_ABORTED",
    ):
        if code in msg:
            return code
    if "Timeout" in msg:
        return "ERR_CONNECTION_TIMED_OUT"
    return msg.splitlines()[0][:160] if msg else "ERR_FAILED"


@dataclass
class EmbeddedTab:
    tab_id: str
    project_key: str
    page: Any
    cdp: Any = None
    url: str = "about:blank"
    intended_url: str = ""
    title: str = "New Tab"
    is_loading: bool = False
    can_go_back: bool = False
    can_go_forward: bool = False
    load_error: Optional[str] = None
    controlled_by_agent: bool = False
    last_image_base64: str = ""
    last_frame_ts: float = 0.0
    console_errors: List[str] = field(default_factory=list)
    http_errors: List[Dict[str, Any]] = field(default_factory=list)
    console_entries: List[Dict[str, Any]] = field(default_factory=list)
    network_entries: List[Dict[str, Any]] = field(default_factory=list)
    history: List[str] = field(default_factory=list)
    history_idx: int = -1
    screencast_started: bool = False
    last_cursor: str = "default"


@dataclass
class ProjectBrowserState:
    project_key: str
    context: Any
    tabs: Dict[str, EmbeddedTab] = field(default_factory=dict)
    tab_order: List[str] = field(default_factory=list)
    active_tab_id: Optional[str] = None
    viewport_width: int = DEFAULT_VIEWPORT_WIDTH
    viewport_height: int = DEFAULT_VIEWPORT_HEIGHT
    subscribers: Set[Callable[[Dict[str, Any]], Awaitable[None]]] = field(default_factory=set)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class EmbeddedBrowserManager:
    """Singleton manager for headless multi-tab Playwright/CDP browser contexts."""

    def __init__(self) -> None:
        self._pw: Any = None
        self._browser: Any = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._init_lock = asyncio.Lock()
        self._projects: Dict[str, ProjectBrowserState] = {}
        self._bg_tasks: Set[asyncio.Task[Any]] = set()

    def _spawn_bg_task(self, coro: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(coro)
        self._bg_tasks.add(task)

        def _on_done(done: asyncio.Task[Any]) -> None:
            self._bg_tasks.discard(done)
            if done.cancelled():
                return
            exc = done.exception()
            if exc is not None:
                logger.debug("Embedded browser background task error: %s", exc)

        task.add_done_callback(_on_done)
        return task

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def run_on_loop(self, coro: Any) -> Any:
        cur_loop = asyncio.get_running_loop()
        target_loop = self._loop
        if target_loop is None or target_loop is cur_loop or target_loop.is_closed():
            return await coro
        fut = asyncio.run_coroutine_threadsafe(coro, target_loop)
        return await asyncio.wrap_future(fut)

    async def _ensure_browser(self) -> Any:
        async with self._init_lock:
            if self._loop is None:
                self._loop = asyncio.get_running_loop()
            if self._browser is not None:
                try:
                    if self._browser.is_connected():
                        return self._browser
                except Exception:
                    self._browser = None
            from playwright.async_api import async_playwright

            if self._pw is None:
                self._pw = await async_playwright().start()
            browsers_path = str(os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or "")
            try:
                self._browser = await launch_chromium_with_fallback(
                    self._pw,
                    headless=True,
                    args=[
                        "--disable-gpu",
                        "--no-sandbox",
                        "--disable-dev-shm-usage",
                    ],
                )
            except MissingBrowserBinaryError:
                raise
            except Exception as launch_exc:
                err_str = str(launch_exc)
                if "executable" in err_str.lower() or "doesn't exist" in err_str.lower():
                    raise MissingBrowserBinaryError(browsers_path, err_str) from launch_exc
                raise
            return self._browser

    async def _ensure_project(self, project_root: Optional[str]) -> ProjectBrowserState:
        key = _norm_project_key(project_root)
        existing = self._projects.get(key)
        if existing is not None:
            return existing
        browser = await self._ensure_browser()
        storage_path = _project_storage_state_path(project_root)
        ctx_kwargs: Dict[str, Any] = {
            "viewport": {"width": DEFAULT_VIEWPORT_WIDTH, "height": DEFAULT_VIEWPORT_HEIGHT},
            "device_scale_factor": 1,
            "ignore_https_errors": True,
        }
        if storage_path.is_file():
            try:
                json.loads(storage_path.read_text(encoding="utf-8"))
                ctx_kwargs["storage_state"] = str(storage_path)
            except Exception:
                pass
        context = await browser.new_context(**ctx_kwargs)
        # Prevent any page script from assuming a popup was blocked while keeping popups inside Playwright context
        await context.add_init_script(
            """
            (() => {
              const origOpen = window.open;
              window.open = function(url, target, features) {
                try {
                  return origOpen.call(window, url, target || '_blank', features);
                } catch (e) {
                  return null;
                }
              };
            })();
            """
        )
        state = ProjectBrowserState(project_key=key, context=context)
        self._projects[key] = state

        def _on_page(new_page: Any) -> None:
            self._spawn_bg_task(self._adopt_popup_page(state, new_page))

        context.on("page", _on_page)
        return state

    async def _adopt_popup_page(self, state: ProjectBrowserState, new_page: Any) -> None:
        """Capture target=_blank / window.open() pages as new in-dock tabs."""
        try:
            if getattr(new_page, "_embedded_managed", False):
                return
            if any(t.page is new_page for t in state.tabs.values()):
                return
            setattr(new_page, "_embedded_managed", True)
            try:
                await new_page.wait_for_load_state("domcontentloaded", timeout=_nav_timeout_ms())
            except Exception:
                pass
            if str(getattr(new_page, "url", "") or "") in ("", "about:blank"):
                for _ in range(20):
                    await asyncio.sleep(0.1)
                    if str(getattr(new_page, "url", "") or "") not in ("", "about:blank"):
                        break
            if any(t.page is new_page for t in state.tabs.values()):
                return
            tab = await self._register_page(state, new_page, make_active=True)
            await self._refresh_tab_meta(state, tab, emit_frame=True)
        except Exception as exc:
            logger.debug("Popup adoption error: %s", exc)

    async def _register_page(
        self,
        state: ProjectBrowserState,
        page: Any,
        make_active: bool = True,
        controlled_by_agent: bool = False,
    ) -> EmbeddedTab:
        tab_id = f"tab-{uuid.uuid4().hex[:8]}"
        cur_url = str(getattr(page, "url", "") or "about:blank")
        try:
            cur_title = (await page.title()) or ""
        except Exception:
            cur_title = ""
        tab = EmbeddedTab(
            tab_id=tab_id,
            project_key=state.project_key,
            page=page,
            url=cur_url,
            title=cur_title or _title_from_url(cur_url),
            controlled_by_agent=controlled_by_agent,
            history=[cur_url] if cur_url and cur_url != "about:blank" else [],
            history_idx=0 if cur_url and cur_url != "about:blank" else -1,
        )
        state.tabs[tab_id] = tab
        state.tab_order.append(tab_id)
        if make_active or not state.active_tab_id:
            state.active_tab_id = tab_id

        def _on_console(msg: Any) -> None:
            try:
                level = str(getattr(msg, "type", "log") or "log")
                text = str(getattr(msg, "text", "") or "")
                if level == "error" and len(tab.console_errors) < MAX_CAPTURED_DIAGNOSTICS:
                    tab.console_errors.append(text or "console.error")
                tab.console_entries.append({
                    "level": level,
                    "text": (text or level)[:300],
                    "ts": int(time.time() * 1000),
                })
                if len(tab.console_entries) > MAX_CAPTURED_DIAGNOSTICS:
                    del tab.console_entries[:-MAX_CAPTURED_DIAGNOSTICS]
                if level in ("error", "warning"):
                    self._spawn_bg_task(self._broadcast_tabs_state(state))
            except Exception:
                pass

        def _on_pageerror(err: Any) -> None:
            if len(tab.console_errors) < MAX_CAPTURED_DIAGNOSTICS:
                tab.console_errors.append(f"pageerror: {err}")
            tab.console_entries.append({
                "level": "error",
                "text": f"pageerror: {err}"[:300],
                "ts": int(time.time() * 1000),
            })
            if len(tab.console_entries) > MAX_CAPTURED_DIAGNOSTICS:
                del tab.console_entries[:-MAX_CAPTURED_DIAGNOSTICS]
            self._spawn_bg_task(self._broadcast_tabs_state(state))

        def _on_response(resp: Any) -> None:
            try:
                status = int(getattr(resp, "status", 0) or 0)
                req = getattr(resp, "request", None)
                method = str(getattr(req, "method", "GET") or "GET") if req is not None else "GET"
                resp_url = str(getattr(resp, "url", "") or "")
                status_text = str(getattr(resp, "status_text", "") or "")
                if status >= 400 and len(tab.http_errors) < MAX_CAPTURED_DIAGNOSTICS:
                    tab.http_errors.append({
                        "url": resp_url,
                        "status": status,
                        "statusText": status_text,
                    })
                if not resp_url.startswith("data:"):
                    tab.network_entries.append({
                        "url": resp_url[:240],
                        "method": method,
                        "status": status,
                        "statusText": status_text[:80],
                        "ts": int(time.time() * 1000),
                    })
                    if len(tab.network_entries) > MAX_CAPTURED_DIAGNOSTICS:
                        del tab.network_entries[:-MAX_CAPTURED_DIAGNOSTICS]
                    if status >= 400:
                        self._spawn_bg_task(self._broadcast_tabs_state(state))
            except Exception:
                pass

        def _on_dialog(dialog: Any) -> None:
            try:
                d_type = str(getattr(dialog, "type", "alert") or "alert")
                d_msg = str(getattr(dialog, "message", "") or "")
                tab.console_entries.append({
                    "level": "dialog",
                    "text": f"[{d_type}] {d_msg}"[:300],
                    "ts": int(time.time() * 1000),
                })
                if len(tab.console_entries) > MAX_CAPTURED_DIAGNOSTICS:
                    del tab.console_entries[:-MAX_CAPTURED_DIAGNOSTICS]
                self._spawn_bg_task(dialog.dismiss())
                self._spawn_bg_task(self._broadcast_tabs_state(state))
            except Exception:
                pass

        def _on_frame_navigated(frame: Any) -> None:
            try:
                if frame == page.main_frame:
                    new_u = str(getattr(page, "url", "") or "")
                    if new_u.startswith("chrome-error://"):
                        new_u = tab.intended_url or tab.url
                    if new_u and new_u != tab.url:
                        tab.url = new_u
                        if not new_u.startswith("chrome-error://") and (not tab.history or tab.history[tab.history_idx] != new_u):
                            tab.history = tab.history[: tab.history_idx + 1] + [new_u]
                            tab.history_idx = len(tab.history) - 1
                            tab.can_go_back = tab.history_idx > 0
                            tab.can_go_forward = False
                    self._spawn_bg_task(self._refresh_tab_meta(state, tab))
            except Exception:
                pass

        def _on_load(_page: Any) -> None:
            tab.is_loading = False
            self._spawn_bg_task(self._refresh_tab_meta(state, tab, emit_frame=True))

        def _on_close(_page: Any) -> None:
            if tab_id in state.tabs:
                self._spawn_bg_task(self._remove_tab_record(state, tab_id))

        page.on("console", _on_console)
        page.on("pageerror", _on_pageerror)
        page.on("response", _on_response)
        page.on("dialog", _on_dialog)
        page.on("framenavigated", _on_frame_navigated)
        page.on("load", _on_load)
        page.on("close", _on_close)

        await self._start_screencast(state, tab)
        return tab

    async def _sync_nav_history(self, tab: EmbeddedTab) -> None:
        if not tab.cdp:
            return
        try:
            nav_hist = await tab.cdp.send("Page.getNavigationHistory")
            entries = nav_hist.get("entries") or []
            idx = int(nav_hist.get("currentIndex", 0))
            real_entries = [
                e for e in entries
                if isinstance(e, dict)
                and str(e.get("url") or "") not in ("", "about:blank")
                and not str(e.get("url") or "").startswith("chrome-error://")
            ]
            if len(entries) > 1 and idx >= 0:
                tab.can_go_back = idx > 0 and len(real_entries) > 1
                tab.can_go_forward = idx < len(entries) - 1
        except Exception:
            pass

    async def _refresh_tab_meta(self, state: ProjectBrowserState, tab: EmbeddedTab, emit_frame: bool = False) -> None:
        try:
            raw_u = str(getattr(tab.page, "url", "") or "")
            if raw_u and not raw_u.startswith("chrome-error://"):
                tab.url = raw_u
                t = await tab.page.title()
                clean_t = (t or "").strip()
                tab.title = clean_t if (clean_t and "chromewebdata" not in clean_t.lower()) else _title_from_url(tab.url)
            else:
                tab.url = tab.intended_url or (tab.url if not tab.url.startswith("chrome-error://") else "about:blank")
                tab.title = _title_from_url(tab.url)
            await self._sync_nav_history(tab)
        except Exception:
            pass
        await self._broadcast_tabs_state(state)
        if emit_frame and state.active_tab_id == tab.tab_id:
            await self._emit_snapshot_frame(state, tab)

    async def _start_screencast(self, state: ProjectBrowserState, tab: EmbeddedTab) -> None:
        if tab.screencast_started:
            return
        try:
            cdp = await state.context.new_cdp_session(tab.page)
            tab.cdp = cdp
            tab.screencast_started = True

            def _on_screencast_frame(params: Dict[str, Any]) -> None:
                self._spawn_bg_task(self._handle_screencast_frame(state, tab, params))

            cdp.on("Page.screencastFrame", _on_screencast_frame)
            await cdp.send(
                "Page.startScreencast",
                {
                    "format": "jpeg",
                    "quality": 72,
                    "maxWidth": state.viewport_width,
                    "maxHeight": state.viewport_height,
                    "everyNthFrame": 2,
                },
            )
        except Exception as exc:
            logger.debug("Screencast start failed for %s: %s", tab.tab_id, exc)

    async def _handle_screencast_frame(
        self, state: ProjectBrowserState, tab: EmbeddedTab, params: Dict[str, Any]
    ) -> None:
        sid = params.get("sessionId")
        if tab.cdp and sid is not None:
            try:
                await tab.cdp.send("Page.screencastFrameAck", {"sessionId": sid})
            except Exception:
                pass
        data_b64 = str(params.get("data") or "")
        if not data_b64:
            return
        now = time.monotonic()
        if now - tab.last_frame_ts < 0.18:
            return
        tab.last_image_base64 = data_b64
        tab.last_frame_ts = now
        if state.active_tab_id != tab.tab_id:
            return
        await self._broadcast(
            state,
            {
                "type": "frame",
                "tabId": tab.tab_id,
                "url": tab.url,
                "title": tab.title,
                "imageBase64": data_b64,
                "viewport": {"width": state.viewport_width, "height": state.viewport_height},
                "loadError": tab.load_error,
                "controlledByAgent": tab.controlled_by_agent,
            },
        )

    async def _emit_snapshot_frame(self, state: ProjectBrowserState, tab: EmbeddedTab) -> None:
        if tab.load_error:
            await self._broadcast(
                state,
                {
                    "type": "frame",
                    "tabId": tab.tab_id,
                    "url": tab.url,
                    "title": tab.title,
                    "imageBase64": "",
                    "viewport": {"width": state.viewport_width, "height": state.viewport_height},
                    "loadError": tab.load_error,
                    "controlledByAgent": tab.controlled_by_agent,
                },
            )
            return
        try:
            jpg_bytes = await tab.page.screenshot(type="jpeg", quality=72, full_page=False, timeout=_action_timeout_ms())
            b64 = base64.b64encode(jpg_bytes).decode("ascii")
            tab.last_image_base64 = b64
            tab.last_frame_ts = time.monotonic()
            await self._broadcast(
                state,
                {
                    "type": "frame",
                    "tabId": tab.tab_id,
                    "url": tab.url,
                    "title": tab.title,
                    "imageBase64": b64,
                    "viewport": {"width": state.viewport_width, "height": state.viewport_height},
                    "loadError": None,
                    "controlledByAgent": tab.controlled_by_agent,
                },
            )
        except Exception:
            pass

    async def _broadcast(self, state: ProjectBrowserState, payload: Dict[str, Any]) -> None:
        dead: List[Callable[[Dict[str, Any]], Awaitable[None]]] = []
        for cb in list(state.subscribers):
            try:
                await cb(payload)
            except Exception:
                dead.append(cb)
        for cb in dead:
            state.subscribers.discard(cb)

    async def broadcast_overlay(self, project_root: Optional[str], overlay: Dict[str, Any]) -> None:
        payload = {"type": "agent_overlay", **(overlay or {})}
        key = self._project_key(project_root) if project_root else None
        state = self._projects.get(key) if key else None
        if state is not None:
            await self._broadcast(state, payload)
            return
        for st in list(self._projects.values()):
            await self._broadcast(st, payload)

    def _serialize_tabs(self, state: ProjectBrowserState) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for tid in state.tab_order:
            t = state.tabs.get(tid)
            if not t:
                continue
            out.append({
                "tabId": t.tab_id,
                "url": t.url,
                "title": t.title,
                "isLoading": t.is_loading,
                "canGoBack": t.can_go_back,
                "canGoForward": t.can_go_forward,
                "active": tid == state.active_tab_id,
                "loadError": t.load_error,
                "controlledByAgent": t.controlled_by_agent,
                "consoleEntries": list(t.console_entries[-40:]),
                "networkEntries": list(t.network_entries[-40:]),
            })
        return out

    async def _broadcast_tabs_state(self, state: ProjectBrowserState) -> None:
        await self._broadcast(
            state,
            {
                "type": "tabs_state",
                "activeTabId": state.active_tab_id,
                "tabs": self._serialize_tabs(state),
            },
        )

    async def subscribe(
        self,
        project_root: Optional[str],
        callback: Callable[[Dict[str, Any]], Awaitable[None]],
    ) -> ProjectBrowserState:
        state = await self._ensure_project(project_root)
        async with state.lock:
            state.subscribers.add(callback)
            if not state.tab_order:
                await self.new_tab(project_root)
            else:
                await self._broadcast_tabs_state(state)
                active = state.tabs.get(state.active_tab_id or "")
                if active:
                    await self._emit_snapshot_frame(state, active)
        return state

    def unsubscribe(
        self,
        project_root: Optional[str],
        callback: Callable[[Dict[str, Any]], Awaitable[None]],
    ) -> None:
        key = _norm_project_key(project_root)
        state = self._projects.get(key)
        if state:
            state.subscribers.discard(callback)

    async def new_tab(
        self,
        project_root: Optional[str],
        url: Optional[str] = None,
        make_active: bool = True,
        controlled_by_agent: bool = False,
    ) -> EmbeddedTab:
        state = await self._ensure_project(project_root)
        page = await state.context.new_page()
        try:
            setattr(page, "_embedded_managed", True)
        except Exception:
            pass
        tab = await self._register_page(
            state, page, make_active=make_active, controlled_by_agent=controlled_by_agent
        )
        if url:
            await self.navigate(project_root, tab.tab_id, url)
        else:
            try:
                await page.set_content(NEW_TAB_HTML, wait_until="domcontentloaded")
                tab.url = "about:blank"
                tab.title = "New Tab"
            except Exception:
                pass
            await self._broadcast_tabs_state(state)
            await self._emit_snapshot_frame(state, tab)
        return tab

    async def switch_tab(self, project_root: Optional[str], tab_id: str) -> None:
        state = await self._ensure_project(project_root)
        if tab_id not in state.tabs:
            return
        state.active_tab_id = tab_id
        tab = state.tabs[tab_id]
        try:
            await tab.page.bring_to_front()
        except Exception:
            pass
        await self._broadcast_tabs_state(state)
        await self._emit_snapshot_frame(state, tab)

    async def _remove_tab_record(self, state: ProjectBrowserState, tab_id: str) -> None:
        state.tabs.pop(tab_id, None)
        state.tab_order = [tid for tid in state.tab_order if tid != tab_id]
        if state.active_tab_id == tab_id:
            state.active_tab_id = state.tab_order[-1] if state.tab_order else None
        if not state.tab_order:
            if self._projects.get(state.project_key) is state:
                try:
                    await self.new_tab(state.project_key)
                except Exception:
                    pass
        else:
            await self._broadcast_tabs_state(state)
            active = state.tabs.get(state.active_tab_id or "")
            if active:
                await self._emit_snapshot_frame(state, active)

    async def close_tab(self, project_root: Optional[str], tab_id: str) -> None:
        state = await self._ensure_project(project_root)
        tab = state.tabs.get(tab_id)
        if not tab:
            return
        if tab.cdp:
            try:
                await tab.cdp.detach()
            except Exception:
                pass
        try:
            await tab.page.close()
        except Exception:
            pass
        await self._remove_tab_record(state, tab_id)

    async def navigate(
        self,
        project_root: Optional[str],
        tab_id: Optional[str],
        raw_url: str,
    ) -> Optional[str]:
        state = await self._ensure_project(project_root)
        tid = tab_id or state.active_tab_id
        if not tid or tid not in state.tabs:
            tab = await self.new_tab(project_root, url=raw_url)
            return tab.load_error
        tab = state.tabs[tid]
        target_url = normalize_browser_url(raw_url)
        tab.url = target_url
        tab.intended_url = target_url
        tab.is_loading = True
        tab.load_error = None
        await self._broadcast_tabs_state(state)
        try:
            await tab.page.goto(target_url, wait_until="domcontentloaded", timeout=_nav_timeout_ms())
            try:
                await tab.page.wait_for_load_state("networkidle", timeout=_idle_timeout_ms())
            except Exception:
                pass
            tab.url = str(getattr(tab.page, "url", "") or target_url)
            tab.title = (await tab.page.title()) or _title_from_url(tab.url)
            tab.load_error = None
        except Exception as exc:
            tab.load_error = _classify_load_error(exc)
        finally:
            tab.is_loading = False
            if not tab.history or tab.history[tab.history_idx] != tab.url:
                tab.history = tab.history[: tab.history_idx + 1] + [tab.url]
                tab.history_idx = len(tab.history) - 1
            tab.can_go_back = tab.history_idx > 0
            tab.can_go_forward = tab.history_idx < len(tab.history) - 1
            await self._sync_nav_history(tab)
        await self._save_storage_state(state)
        await self._broadcast_tabs_state(state)
        await self._emit_snapshot_frame(state, tab)
        return tab.load_error

    async def go_back(self, project_root: Optional[str], tab_id: Optional[str]) -> None:
        state = await self._ensure_project(project_root)
        tab = state.tabs.get(tab_id or state.active_tab_id or "")
        if not tab:
            return
        if tab.history_idx > 0:
            tab.history_idx -= 1
            tab.can_go_back = tab.history_idx > 0
            tab.can_go_forward = tab.history_idx < len(tab.history) - 1
        try:
            await tab.page.go_back(wait_until="domcontentloaded", timeout=_nav_timeout_ms())
            tab.url = str(getattr(tab.page, "url", "") or tab.url)
            tab.title = (await tab.page.title()) or _title_from_url(tab.url)
            tab.load_error = None
        except Exception:
            pass
        await self._sync_nav_history(tab)
        await self._broadcast_tabs_state(state)
        await self._emit_snapshot_frame(state, tab)

    async def go_forward(self, project_root: Optional[str], tab_id: Optional[str]) -> None:
        state = await self._ensure_project(project_root)
        tab = state.tabs.get(tab_id or state.active_tab_id or "")
        if not tab:
            return
        if tab.history_idx < len(tab.history) - 1:
            tab.history_idx += 1
            tab.can_go_back = tab.history_idx > 0
            tab.can_go_forward = tab.history_idx < len(tab.history) - 1
        try:
            await tab.page.go_forward(wait_until="domcontentloaded", timeout=_nav_timeout_ms())
            tab.url = str(getattr(tab.page, "url", "") or tab.url)
            tab.title = (await tab.page.title()) or _title_from_url(tab.url)
            tab.load_error = None
        except Exception:
            pass
        await self._sync_nav_history(tab)
        await self._broadcast_tabs_state(state)
        await self._emit_snapshot_frame(state, tab)

    async def reload(self, project_root: Optional[str], tab_id: Optional[str]) -> None:
        state = await self._ensure_project(project_root)
        tab = state.tabs.get(tab_id or state.active_tab_id or "")
        if not tab:
            return
        tab.is_loading = True
        tab.load_error = None
        await self._broadcast_tabs_state(state)
        try:
            if tab.url and tab.url != "about:blank":
                await tab.page.goto(tab.url, wait_until="domcontentloaded", timeout=_nav_timeout_ms())
            else:
                await tab.page.reload(wait_until="domcontentloaded", timeout=_nav_timeout_ms())
            tab.title = (await tab.page.title()) or _title_from_url(tab.url)
        except Exception as exc:
            tab.load_error = _classify_load_error(exc)
        finally:
            tab.is_loading = False
        await self._broadcast_tabs_state(state)
        await self._emit_snapshot_frame(state, tab)

    async def resize_viewport(self, project_root: Optional[str], width: int, height: int) -> None:
        state = await self._ensure_project(project_root)
        w = max(320, min(1920, int(width)))
        h = max(260, min(1400, int(height)))
        if state.viewport_width == w and state.viewport_height == h:
            return
        state.viewport_width = w
        state.viewport_height = h
        for tab in list(state.tabs.values()):
            try:
                await tab.page.set_viewport_size({"width": w, "height": h})
                if tab.cdp:
                    try:
                        await tab.cdp.send("Page.stopScreencast")
                    except Exception:
                        pass
                    await tab.cdp.send(
                        "Page.startScreencast",
                        {
                            "format": "jpeg",
                            "quality": 72,
                            "maxWidth": w,
                            "maxHeight": h,
                            "everyNthFrame": 2,
                        },
                    )
            except Exception:
                pass
        active = state.tabs.get(state.active_tab_id or "")
        if active:
            await self._emit_snapshot_frame(state, active)

    async def handle_input(self, project_root: Optional[str], tab_id: Optional[str], event: Dict[str, Any]) -> None:
        state = await self._ensure_project(project_root)
        tab = state.tabs.get(tab_id or state.active_tab_id or "")
        if not tab or tab.controlled_by_agent:
            return
        kind = str(event.get("kind") or "").lower()
        page = tab.page
        try:
            if kind == "mouse_move":
                mx, my = float(event.get("x", 0)), float(event.get("y", 0))
                await page.mouse.move(mx, my)
                try:
                    raw_cursor = await page.evaluate(
                        """([x, y]) => {
                            let el = document.elementFromPoint(x, y);
                            if (!el) return 'default';
                            while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function') {
                                const inner = el.shadowRoot.elementFromPoint(x, y);
                                if (!inner || inner === el) break;
                                el = inner;
                            }
                            const cs = window.getComputedStyle(el);
                            const c = (cs && cs.cursor) ? cs.cursor.toLowerCase() : 'auto';
                            if (c && c !== 'auto') return c;
                            if (el.tagName === 'IFRAME') return 'pointer';
                            if (el.closest('a[href], button, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], select, label, input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]')) {
                                return 'pointer';
                            }
                            if (el.closest('textarea, [contenteditable="true"], [contenteditable=""], input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="color"]):not([type="hidden"])')) {
                                return 'text';
                            }
                            return 'default';
                        }""",
                        [mx, my],
                    )
                    allowed_cursors = {
                        "default", "pointer", "text", "not-allowed", "wait", "progress",
                        "grab", "grabbing", "move", "crosshair", "help", "zoom-in", "zoom-out",
                        "col-resize", "row-resize", "ew-resize", "ns-resize", "nesw-resize", "nwse-resize",
                    }
                    cursor_val = str(raw_cursor or "default").strip().lower()
                    if cursor_val not in allowed_cursors:
                        cursor_val = "default"
                    if cursor_val != tab.last_cursor:
                        tab.last_cursor = cursor_val
                        await self._broadcast(state, {
                            "type": "cursor_style",
                            "tabId": tab.tab_id,
                            "cursor": cursor_val,
                        })
                except Exception:
                    pass
            elif kind == "mouse_down":
                x, y = float(event.get("x", 0)), float(event.get("y", 0))
                await page.mouse.move(x, y)
                await page.mouse.down(button=str(event.get("button") or "left"))
            elif kind == "mouse_up":
                x, y = float(event.get("x", 0)), float(event.get("y", 0))
                await page.mouse.move(x, y)
                await page.mouse.up(button=str(event.get("button") or "left"))
            elif kind == "click":
                x, y = float(event.get("x", 0)), float(event.get("y", 0))
                await page.mouse.click(
                    x,
                    y,
                    button=str(event.get("button") or "left"),
                    click_count=max(1, min(3, int(event.get("clickCount") or 1))),
                )
                await self._emit_snapshot_frame(state, tab)
            elif kind == "dblclick":
                x, y = float(event.get("x", 0)), float(event.get("y", 0))
                await page.mouse.dblclick(x, y)
                await self._emit_snapshot_frame(state, tab)
            elif kind == "wheel":
                await page.mouse.move(float(event.get("x", 0)), float(event.get("y", 0)))
                await page.mouse.wheel(float(event.get("deltaX", 0)), float(event.get("deltaY", 0)))
                await self._emit_snapshot_frame(state, tab)
            elif kind == "keydown":
                key = str(event.get("key") or "")
                if key:
                    await page.keyboard.down(key)
                    await self._emit_snapshot_frame(state, tab)
            elif kind == "keyup":
                key = str(event.get("key") or "")
                if key:
                    await page.keyboard.up(key)
            elif kind == "type_text":
                text = str(event.get("text") or "")
                if text:
                    await page.keyboard.insert_text(text)
                    await self._emit_snapshot_frame(state, tab)
            elif kind == "paste":
                text = str(event.get("text") or "")
                if text:
                    await page.keyboard.insert_text(text)
                    await self._emit_snapshot_frame(state, tab)
        except Exception as exc:
            logger.debug("Input error (%s): %s", kind, exc)

    async def acquire_agent_tab(self, project_root: Optional[str], url: str) -> tuple[ProjectBrowserState, EmbeddedTab]:
        """Acquire or reuse an embedded tab for the AI Browser Tester subagent."""
        state = await self._ensure_project(project_root)
        target_parsed = urlparse(url)
        target_origin = f"{(target_parsed.hostname or '').lower()}:{target_parsed.port or 80}"
        chosen: Optional[EmbeddedTab] = None
        for tid in state.tab_order:
            t = state.tabs.get(tid)
            if not t:
                continue
            p = urlparse(t.url or "")
            t_origin = f"{(p.hostname or '').lower()}:{p.port or 80}"
            ip = urlparse(t.intended_url or "")
            i_origin = f"{(ip.hostname or '').lower()}:{ip.port or 80}"
            if (
                t_origin == target_origin
                or i_origin == target_origin
                or (t.url or "").startswith("chrome-error://")
                or (t.url or "").startswith("data:")
                or (t.url or "") in ("", "about:blank")
                or bool(t.load_error)
            ):
                chosen = t
                break
        if chosen is None:
            chosen = await self.new_tab(project_root, url=None, make_active=True, controlled_by_agent=True)
        else:
            chosen.controlled_by_agent = True
            state.active_tab_id = chosen.tab_id
            try:
                await chosen.page.bring_to_front()
            except Exception:
                pass
        chosen.intended_url = url
        chosen.url = url
        chosen.load_error = None
        chosen.console_errors.clear()
        chosen.http_errors.clear()
        chosen.load_error = None
        await self._broadcast_tabs_state(state)
        return state, chosen

    async def release_agent_tab(self, state: ProjectBrowserState, tab: EmbeddedTab) -> None:
        tab.controlled_by_agent = False
        tab.is_loading = False
        await self._refresh_tab_meta(state, tab, emit_frame=True)

    async def _save_storage_state(self, state: ProjectBrowserState) -> None:
        try:
            target = _project_storage_state_path(state.project_key)
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(".tmp")
            await state.context.storage_state(path=str(tmp))
            os.replace(tmp, target)
        except Exception:
            pass

    async def clear_project_session(self, project_root: Optional[str]) -> Dict[str, Any]:
        key = _norm_project_key(project_root)
        state = self._projects.get(key)
        if state is not None:
            try:
                await state.context.clear_cookies()
            except Exception:
                pass
            for tab in list(state.tabs.values()):
                try:
                    await tab.page.evaluate("() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }")
                except Exception:
                    pass
            await self._broadcast(state, {"type": "session_cleared", "projectKey": key})
            active = state.tabs.get(state.active_tab_id or "")
            if active:
                await self._emit_snapshot_frame(state, active)
        storage_path = _project_storage_state_path(project_root)
        try:
            if storage_path.is_file():
                storage_path.unlink()
        except Exception:
            pass
        return {"ok": True, "cleared": True}

    async def close_project_browser(self, project_root: Optional[str]) -> None:
        key = _norm_project_key(project_root)
        state = self._projects.pop(key, None)
        if not state:
            return
        await self._save_storage_state(state)
        for tab in list(state.tabs.values()):
            if tab.cdp:
                try:
                    await tab.cdp.detach()
                except Exception:
                    pass
            try:
                await tab.page.close()
            except Exception:
                pass
        try:
            await state.context.close()
        except Exception:
            pass

    async def close_all_browsers(self) -> None:
        for key in list(self._projects.keys()):
            await self.close_project_browser(key)
        if self._browser is not None:
            try:
                await self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._pw is not None:
            try:
                await self._pw.stop()
            except Exception:
                pass
            self._pw = None


def _title_from_url(url: str) -> str:
    if not url or url == "about:blank":
        return "New Tab"
    try:
        parsed = urlparse(url)
        return parsed.netloc or url[:32]
    except Exception:
        return url[:32]


EMBEDDED_BROWSER = EmbeddedBrowserManager()


def _external_allowlist_path() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(local_app) / "Ai_Help_Agent" / "external_browser_allowlist.json"


def is_safe_external_url(raw_url: str) -> tuple[bool, str, str]:
    """Validate an external (non-localhost) HTTP(S) URL against SSRF, scheme, and metadata IPs.

    Returns (ok, domain, reason).
    """
    import ipaddress
    import socket

    candidate = str(raw_url or "").strip()
    if not candidate:
        return False, "", "URL is required."
    parsed = urlparse(candidate)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        return False, "", f"Blocked URL scheme '{scheme or 'none'}': only http:// and https:// are allowed."
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "", "URL hostname is missing."
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or host.endswith(".localhost") or host.endswith(".local"):
        return False, host, f"Blocked loopback/local host '{host}' in external browser tool; use browser_test_url for localhost."
    if host == "169.254.169.254" or host.endswith(".internal"):
        return False, host, f"Blocked cloud metadata/internal host: {host}"
    try:
        ip_obj = ipaddress.ip_address(host)
        if ip_obj.is_private or ip_obj.is_link_local or ip_obj.is_reserved or ip_obj.is_multicast or ip_obj.is_loopback:
            return False, host, f"Blocked private/link-local IP: {host}"
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
            for info in infos:
                addr = info[4][0]
                ip_obj = ipaddress.ip_address(addr)
                if ip_obj.is_private or ip_obj.is_link_local or ip_obj.is_reserved or ip_obj.is_multicast or ip_obj.is_loopback:
                    return False, host, f"Blocked private/link-local resolved IP ({addr}) for host {host}"
        except Exception:
            pass
    return True, host, ""


def load_external_domain_allowlist(store_path: Optional[Path] = None) -> List[str]:
    p = store_path or _external_allowlist_path()
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return sorted({str(d).strip().lower() for d in data if str(d).strip()})
    except Exception:
        pass
    return []


def is_external_domain_allowed(domain: str, store_path: Optional[Path] = None) -> bool:
    host = str(domain or "").strip().lower()
    if not host:
        return False
    allowed = load_external_domain_allowlist(store_path)
    return any(host == entry or host.endswith(f".{entry}") for entry in allowed)


def allow_external_domain(domain: str, store_path: Optional[Path] = None) -> List[str]:
    host = str(domain or "").strip().lower()
    p = store_path or _external_allowlist_path()
    current = set(load_external_domain_allowlist(p))
    if host:
        current.add(host)
    p.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(current)
    p.write_text(json.dumps(ordered, indent=2), encoding="utf-8")
    return ordered


def remove_external_domain(domain: str, store_path: Optional[Path] = None) -> List[str]:
    host = str(domain or "").strip().lower()
    p = store_path or _external_allowlist_path()
    current = [d for d in load_external_domain_allowlist(p) if d != host]
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(current, indent=2), encoding="utf-8")
    return current


async def execute_external_browser_action(
    project_root: str,
    arguments: Dict[str, Any],
) -> Dict[str, Any]:
    """Execute a bounded external browser action (navigate, extract_text, click, screenshot)."""
    from coding_intelligence import SecretProtector

    action = str(arguments.get("action") or "navigate").strip().lower()
    url = str(arguments.get("url") or "").strip()
    selector = str(arguments.get("selector") or "").strip()
    max_chars = max(500, min(16000, int(arguments.get("maxChars") or 6000)))

    if url:
        ok_url, domain, reason = is_safe_external_url(url)
        if not ok_url:
            return {"ok": False, "code": "EXTERNAL_URL_BLOCKED", "error": reason}
    else:
        domain = ""

    tab = None
    try:
        tab = await EMBEDDED_BROWSER.get_active_tab(project_root or "__general_external__")
    except Exception as exc:
        return {"ok": False, "code": "BROWSER_UNAVAILABLE", "error": SecretProtector.redact_text(str(exc))[:300]}

    page = tab.page
    try:
        if action == "navigate" or (url and page.url != url):
            if not url:
                return {"ok": False, "code": "URL_REQUIRED", "error": "url is required for navigate."}
            await page.goto(url, wait_until="domcontentloaded", timeout=_nav_timeout_ms())
        if action == "click":
            if not selector:
                return {"ok": False, "code": "SELECTOR_REQUIRED", "error": "selector is required for click."}
            await page.locator(selector).first.click(timeout=_action_timeout_ms())
            await page.wait_for_timeout(400)

        current_url = str(page.url or url)
        ok_final, final_domain, reason_final = is_safe_external_url(current_url)
        if not ok_final:
            return {"ok": False, "code": "EXTERNAL_URL_BLOCKED", "error": reason_final}

        title = SecretProtector.redact_text(str(await page.title() or ""))[:200]
        if selector and action == "extract_text":
            text_raw = str(await page.locator(selector).first.inner_text(timeout=_action_timeout_ms()) or "")
        else:
            text_raw = str(await page.evaluate("() => (document.body && document.body.innerText) || ''") or "")
        safe_text = SecretProtector.redact_text(text_raw)[:max_chars]

        screenshot_b64 = ""
        if action in ("screenshot", "navigate", "click"):
            raw_png = await page.screenshot(type="png", full_page=False)
            screenshot_b64 = base64.b64encode(raw_png).decode("ascii")

        return {
            "ok": True,
            "action": action,
            "url": current_url,
            "domain": final_domain or domain,
            "title": title,
            "text": safe_text,
            "screenshotBase64": screenshot_b64[:200000] if screenshot_b64 else "",
        }
    except Exception as exc:
        return {"ok": False, "code": "EXTERNAL_BROWSER_ERROR", "error": SecretProtector.redact_text(str(exc))[:300]}
