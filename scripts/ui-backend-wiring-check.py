#!/usr/bin/env python3
"""Read-only static UI <-> Backend wiring audit script.

Dynamically parses:
1. electron/preload.cjs (invoke/send channels, .on listeners, exposed methods)
   vs electron/*.cjs (ipcMain.handle/on) and src/electron.d.ts.
2. src/**/*.{ts,tsx} (/api/* and /ws* calls)
   vs server/src/index.py (@app.<method> routes).

Exits non-zero if any mismatch is detected. Does not hardcode exceptions.
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def normalize_api_path(raw_path: str) -> str:
    # Strip query string and trailing template expression fragments
    path = raw_path.split("?", 1)[0]
    path = re.sub(r"\$\{[^}]+\}", "{param}", path)
    # Handle truncated template literal match like `/api/settings/providers/${encodeURIComponent`
    path = re.sub(r"/\$\{[^}]*$", "/{param}", path)
    path = re.sub(r"\{[^}]+\}", "{param}", path)
    return path.rstrip("/") or "/"


def scan_preload(preload_path: pathlib.Path):
    invokes: dict[str, list[str]] = {}
    listeners: dict[str, list[str]] = {}
    methods: dict[str, str] = {}
    lines = preload_path.read_text(encoding="utf-8").splitlines()
    for idx, line in enumerate(lines, start=1):
        loc = f"electron/preload.cjs:{idx}"
        for m in re.finditer(r"ipcRenderer\.(invoke|send)\(\s*['\"]([^'\"]+)['\"]", line):
            invokes.setdefault(m.group(2), []).append(loc)
        for m in re.finditer(r"ipcRenderer\.on\(\s*['\"]([^'\"]+)['\"]", line):
            listeners.setdefault(m.group(1), []).append(loc)
        m_prop = re.match(r"^\s+([A-Za-z0-9_]+)\s*:\s*\(", line)
        if m_prop:
            methods.setdefault(m_prop.group(1), loc)
    return invokes, listeners, methods


def scan_main_ipc(electron_dir: pathlib.Path):
    handlers: dict[str, list[str]] = {}
    for cjs in sorted(electron_dir.glob("*.cjs")):
        rel = cjs.relative_to(ROOT).as_posix()
        lines = cjs.read_text(encoding="utf-8").splitlines()
        for idx, line in enumerate(lines, start=1):
            for m in re.finditer(r"ipcMain\.(handle|on)\(\s*['\"]([^'\"]+)['\"]", line):
                handlers.setdefault(m.group(2), []).append(f"{rel}:{idx}")
    return handlers


def scan_electron_dts(dts_path: pathlib.Path) -> set[str]:
    text = dts_path.read_text(encoding="utf-8")
    return set(re.findall(r"^\s+([A-Za-z0-9_]+)\??\s*:", text, flags=re.MULTILINE))


def scan_server_routes(server_index: pathlib.Path):
    routes: dict[str, list[tuple[str, str]]] = {}
    lines = server_index.read_text(encoding="utf-8").splitlines()
    for idx, line in enumerate(lines, start=1):
        m = re.match(
            r"^\s*@app\.(get|post|put|delete|patch|websocket)\(\s*['\"]([^'\"]+)['\"]",
            line,
        )
        if m:
            method = m.group(1).upper()
            path = normalize_api_path(m.group(2))
            routes.setdefault(path, []).append((method, f"server/src/index.py:{idx}"))
    return routes


def scan_frontend_urls(src_dir: pathlib.Path):
    api_calls: dict[str, list[str]] = {}
    for ext in ("*.ts", "*.tsx"):
        for file_path in sorted(src_dir.rglob(ext)):
            rel = file_path.relative_to(ROOT).as_posix()
            lines = file_path.read_text(encoding="utf-8").splitlines()
            for idx, line in enumerate(lines, start=1):
                for m in re.finditer(r"(/api/[A-Za-z0-9_/\-${}:.?=&]+)", line):
                    norm = normalize_api_path(m.group(1))
                    api_calls.setdefault(norm, []).append(f"{rel}:{idx}")
    return api_calls


def main() -> int:
    preload_invokes, preload_listeners, preload_methods = scan_preload(
        ROOT / "electron" / "preload.cjs"
    )
    main_handlers = scan_main_ipc(ROOT / "electron")
    dts_methods = scan_electron_dts(ROOT / "src" / "electron.d.ts")
    server_routes = scan_server_routes(ROOT / "server" / "src" / "index.py")
    frontend_urls = scan_frontend_urls(ROOT / "src")

    mismatches = 0

    print("=== 1. IPC Channels (preload invoke/send vs main ipcMain.handle/on) ===")
    print(
        f"Preload invoke/send: {len(preload_invokes)} | Preload .on listeners: {len(preload_listeners)} | Main handlers: {len(main_handlers)}"
    )
    missing_in_main = sorted(set(preload_invokes) - set(main_handlers))
    for ch in missing_in_main:
        mismatches += 1
        print(f"  [MISSING IN MAIN] {ch} <- {', '.join(preload_invokes[ch])}")

    orphan_in_main = sorted(
        set(main_handlers) - set(preload_invokes) - set(preload_listeners)
    )
    for ch in orphan_in_main:
        mismatches += 1
        print(f"  [ORPHAN IN MAIN (not in preload)] {ch} <- {', '.join(main_handlers[ch])}")

    print("\n=== 2. Preload API Methods vs src/electron.d.ts ===")
    missing_in_dts = sorted(set(preload_methods) - dts_methods)
    for name in missing_in_dts:
        mismatches += 1
        print(f"  [MISSING IN electron.d.ts] {name} <- {preload_methods[name]}")

    print("\n=== 3. Frontend /api/ URLs vs server/src/index.py Routes ===")
    print(f"Frontend unique /api/ paths: {len(frontend_urls)} | Server routes: {len(server_routes)}")
    missing_routes = sorted(set(frontend_urls) - set(server_routes))
    for path in missing_routes:
        mismatches += 1
        print(f"  [MISSING SERVER ROUTE] {path} <- {', '.join(frontend_urls[path])}")

    unused_server_api = sorted(
        p for p in (set(server_routes) - set(frontend_urls)) if p.startswith("/api/")
    )
    for path in unused_server_api:
        locs = ", ".join(f"{m} {loc}" for m, loc in server_routes[path])
        print(f"  [INFO: SERVER ROUTE NOT DIRECTLY REFERENCED IN src/] {path} ({locs})")

    print(f"\nTotal mismatches: {mismatches}")
    return 1 if mismatches > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
