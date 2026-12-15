"""Lightweight mtime-cached symbol index for large repositories.

Extracts functions, classes, interfaces, routes, and exports across:
.ts, .tsx, .js, .jsx, .py, .php
Strictly skips node_modules, .git, venv, .venv, dist, build, vendor, __pycache__,
and files larger than 512 KB.
"""

from __future__ import annotations

import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Tuple

SKIP_DIRS = {
    "node_modules",
    ".git",
    "venv",
    ".venv",
    "dist",
    "build",
    "vendor",
    "__pycache__",
    ".next",
    ".nuxt",
    "coverage",
}
SUPPORTED_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".py", ".php"}
MAX_FILE_BYTES = 512 * 1024  # 512 KB
MAX_INDEXED_FILES = 4000

_PATTERNS: Tuple[Tuple[str, re.Pattern[str]], ...] = (
    ("route", re.compile(r"""@(?:app|router)\.(?:get|post|put|patch|delete|websocket)\(\s*["']([^"']+)["']""")),
    ("route", re.compile(r"""(?:app|router|Route)::(?:get|post|put|patch|delete)\(\s*["']([^"']+)["']""")),
    ("route", re.compile(r"""\b(?:app|router)\.(?:get|post|put|patch|delete)\(\s*["']([^"']+)["']""")),
    ("interface", re.compile(r"""^\s*(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b""")),
    ("class", re.compile(r"""^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b""")),
    ("function", re.compile(r"""^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(""")),
    ("function", re.compile(r"""^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(""")),
    ("function", re.compile(r"""^\s*(?:public|protected|private|static|\s)*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(""")),
    ("export", re.compile(r"""^\s*export\s+(?:const|let|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b""")),
)


@dataclass
class SymbolEntry:
    symbol_name: str
    kind: str
    rel_path: str
    line_number: int

    def to_dict(self) -> Dict[str, Any]:
        return {
            "symbolName": self.symbol_name,
            "kind": self.kind,
            "relPath": self.rel_path,
            "lineNumber": self.line_number,
        }


class _ProjectSymbolCache:
    def __init__(self) -> None:
        self.files: Dict[str, Tuple[float, List[SymbolEntry]]] = {}
        self.last_scan_ts: float = 0.0


_CACHE_LOCK = threading.Lock()
_PROJECT_CACHES: Dict[str, _ProjectSymbolCache] = {}


def _extract_symbols_from_text(rel_path: str, text: str) -> List[SymbolEntry]:
    entries: List[SymbolEntry] = []
    seen: set[Tuple[str, int]] = set()
    for line_no, line in enumerate(text.splitlines(), start=1):
        if not line or len(line) > 300:
            continue
        for kind, pat in _PATTERNS:
            m = pat.search(line)
            if not m:
                continue
            name = m.group(1).strip()
            if not name:
                continue
            key = (name, line_no)
            if key in seen:
                continue
            seen.add(key)
            entries.append(SymbolEntry(symbol_name=name, kind=kind, rel_path=rel_path, line_number=line_no))
            break
    return entries


def refresh_project_index(project_root: str) -> List[SymbolEntry]:
    root = Path(project_root).resolve()
    if not root.is_dir():
        return []
    root_key = str(root).lower()
    with _CACHE_LOCK:
        cache = _PROJECT_CACHES.setdefault(root_key, _ProjectSymbolCache())
        # Avoid re-walking the tree more than once every 2 seconds on rapid calls
        if cache.files and (time.monotonic() - cache.last_scan_ts) < 2.0:
            return [sym for _, syms in cache.files.values() for sym in syms]

        seen_rel_paths: set[str] = set()
        scanned_files = 0
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
            for fname in filenames:
                if scanned_files >= MAX_INDEXED_FILES:
                    break
                ext = Path(fname).suffix.lower()
                if ext not in SUPPORTED_EXTENSIONS:
                    continue
                full_path = Path(dirpath) / fname
                try:
                    st = full_path.stat()
                except OSError:
                    continue
                if st.st_size > MAX_FILE_BYTES:
                    continue
                scanned_files += 1
                rel_path = str(full_path.relative_to(root)).replace("\\", "/")
                seen_rel_paths.add(rel_path)
                cached_entry = cache.files.get(rel_path)
                if cached_entry and cached_entry[0] == st.st_mtime:
                    continue
                try:
                    content = full_path.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                cache.files[rel_path] = (st.st_mtime, _extract_symbols_from_text(rel_path, content))
            if scanned_files >= MAX_INDEXED_FILES:
                break

        for stale in list(cache.files.keys()):
            if stale not in seen_rel_paths:
                cache.files.pop(stale, None)
        cache.last_scan_ts = time.monotonic()
        return [sym for _, syms in cache.files.values() for sym in syms]


def search_symbols(project_root: str, query: str, limit: int = 25) -> List[Dict[str, Any]]:
    if not project_root:
        return []
    all_symbols = refresh_project_index(project_root)
    q = str(query or "").strip().lower()
    bounded_limit = max(1, min(100, int(limit or 25)))
    if not q:
        return [s.to_dict() for s in all_symbols[:bounded_limit]]

    tokens = [tok for tok in re.split(r"[\s_/\\.:-]+", q) if len(tok) >= 2] or [q]
    scored: List[Tuple[int, SymbolEntry]] = []
    for sym in all_symbols:
        name_low = sym.symbol_name.lower()
        path_low = sym.rel_path.lower()
        score = 0
        if name_low == q:
            score += 100
        elif name_low.startswith(q):
            score += 60
        elif q in name_low:
            score += 40
        for tok in tokens:
            if tok in name_low:
                score += 20
            elif tok in path_low:
                score += 8
        if score > 0:
            scored.append((score, sym))

    scored.sort(key=lambda pair: (-pair[0], pair[1].rel_path, pair[1].line_number))
    return [sym.to_dict() for _, sym in scored[:bounded_limit]]


def build_codebase_context(project_root: str, prompt: str, max_chars: int = 2500) -> str:
    if not project_root:
        return ""
    cleaned_prompt = re.sub(r"@codebase\b", " ", str(prompt or ""), flags=re.I)
    keywords = [
        tok for tok in re.findall(r"[A-Za-z0-9_]{3,}", cleaned_prompt.lower())
        if tok not in {"the", "and", "for", "with", "this", "that", "from", "what", "how", "where", "file", "code"}
    ]
    query = " ".join(keywords[:6])
    matches = search_symbols(project_root, query, limit=30)
    if not matches and query:
        matches = search_symbols(project_root, "", limit=25)
    if not matches:
        return ""

    lines: List[str] = ["<codebase_symbols>"]
    used_chars = len(lines[0]) + len("</codebase_symbols>") + 2
    for item in matches:
        row = f"- [{item['kind']}] {item['symbolName']} -> {item['relPath']}:{item['lineNumber']}"
        if used_chars + len(row) + 1 > max_chars:
            break
        lines.append(row)
        used_chars += len(row) + 1
    lines.append("</codebase_symbols>")
    return "\n".join(lines)
