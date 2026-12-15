"""Safe persistent project memory manager (<projectRoot>/.agents/memory.md).

Supports structured sections:
- Commands & Ports
- Architecture & Conventions
- Known Gotchas

Enforces strict secret-redaction guard and deduplication of near-identical entries.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List

ALLOWED_SECTIONS = (
    "Commands & Ports",
    "Architecture & Conventions",
    "Known Gotchas",
)
MAX_MEMORY_CONTEXT_CHARS = 1500
MAX_MEMORY_FILE_BYTES = 64 * 1024

_SECRET_PATTERNS = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"),
    re.compile(r"\bghp_[A-Za-z0-9]{20,}"),
    re.compile(r"\bglpat-[A-Za-z0-9_-]{12,}"),
    re.compile(r"Bearer\s+[A-Za-z0-9._-]{12,}", re.I),
    re.compile(r"-----BEGIN\s+(?:[A-Z]+\s+)?PRIVATE\s+KEY-----", re.I),
    re.compile(r"(?:^|\b)(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|DB_PASS|PRIVATE_KEY)\s*=\s*['\"]?[^\s'\"]{6,}", re.I),
)


def contains_secret(text: str) -> bool:
    raw = str(text or "")
    return any(pat.search(raw) for pat in _SECRET_PATTERNS)


def _memory_file_path(project_root: str) -> Path:
    return Path(project_root).resolve() / ".agents" / "memory.md"


def _normalize_for_dedup(line: str) -> str:
    stripped = re.sub(r"^[-*•]\s*", "", line.strip())
    return re.sub(r"[^a-z0-9]+", "", stripped.lower())


def _count_entries(content: str) -> int:
    count = 0
    for line in content.splitlines():
        s = line.strip()
        if s.startswith("- ") or s.startswith("* "):
            count += 1
    return count


def _resolve_section_name(raw_section: str) -> str:
    low = str(raw_section or "").strip().lower()
    if "command" in low or "port" in low or "script" in low:
        return "Commands & Ports"
    if "gotcha" in low or "issue" in low or "bug" in low or "warn" in low:
        return "Known Gotchas"
    if "arch" in low or "convention" in low or "pattern" in low:
        return "Architecture & Conventions"
    return "Commands & Ports"


def read_project_memory(project_root: str) -> Dict[str, Any]:
    if not project_root:
        return {"exists": False, "content": "", "entriesCount": 0}
    mem_path = _memory_file_path(project_root)
    if not mem_path.is_file():
        return {"exists": False, "content": "", "entriesCount": 0}
    content = mem_path.read_text(encoding="utf-8", errors="replace")
    return {
        "exists": True,
        "content": content,
        "entriesCount": _count_entries(content),
    }


def write_project_memory(project_root: str, content: str) -> Dict[str, Any]:
    if not project_root:
        raise ValueError("projectRoot is required.")
    raw = str(content or "")
    if len(raw.encode("utf-8")) > MAX_MEMORY_FILE_BYTES:
        raise ValueError("Project memory exceeds 64 KB limit.")
    if contains_secret(raw):
        raise ValueError("Refused to save project memory: detected potential secret, token, API key, or private key.")
    mem_path = _memory_file_path(project_root)
    if not raw.strip():
        if mem_path.is_file():
            mem_path.unlink()
        return {"exists": False, "content": "", "entriesCount": 0}
    mem_path.parent.mkdir(parents=True, exist_ok=True)
    normalized = raw.rstrip() + "\n"
    mem_path.write_text(normalized, encoding="utf-8")
    return {
        "exists": True,
        "content": normalized,
        "entriesCount": _count_entries(normalized),
    }


def append_project_memory_fact(project_root: str, section: str, fact: str) -> Dict[str, Any]:
    clean_fact = re.sub(r"\s+", " ", str(fact or "").strip()).lstrip("-*• ").strip()
    if not clean_fact:
        raise ValueError("Memory fact cannot be empty.")
    if len(clean_fact) > 300:
        clean_fact = clean_fact[:300].rstrip()
    if contains_secret(clean_fact):
        raise ValueError("Refused to save project memory: detected potential secret, token, API key, or private key.")

    target_section = _resolve_section_name(section)
    current = read_project_memory(project_root)
    existing_content = current["content"] if current["exists"] else ""
    existing_keys = {
        _normalize_for_dedup(line)
        for line in existing_content.splitlines()
        if line.strip().startswith(("-", "*"))
    }
    fact_key = _normalize_for_dedup(clean_fact)
    if fact_key and fact_key in existing_keys:
        return {
            "saved": False,
            "deduplicated": True,
            "section": target_section,
            **current,
        }

    if not existing_content.strip():
        sections_map: Dict[str, List[str]] = {sec: [] for sec in ALLOWED_SECTIONS}
        sections_map[target_section].append(f"- {clean_fact}")
        rebuilt: List[str] = ["# Project Memory", ""]
        for sec in ALLOWED_SECTIONS:
            rebuilt.append(f"## {sec}")
            rebuilt.extend(sections_map[sec])
            rebuilt.append("")
        next_content = "\n".join(rebuilt).rstrip() + "\n"
    else:
        lines = existing_content.splitlines()
        heading = f"## {target_section}"
        insert_idx: int | None = None
        for idx, line in enumerate(lines):
            if line.strip().lower() == heading.lower():
                insert_idx = idx + 1
                while insert_idx < len(lines) and not lines[insert_idx].strip().startswith("## "):
                    insert_idx += 1
                # Step back over trailing blank lines inside this section
                while insert_idx > idx + 1 and not lines[insert_idx - 1].strip():
                    insert_idx -= 1
                break
        if insert_idx is not None:
            lines.insert(insert_idx, f"- {clean_fact}")
            next_content = "\n".join(lines).rstrip() + "\n"
        else:
            next_content = existing_content.rstrip() + f"\n\n{heading}\n- {clean_fact}\n"

    written = write_project_memory(project_root, next_content)
    return {
        "saved": True,
        "deduplicated": False,
        "section": target_section,
        **written,
    }


def load_project_memory_context(project_root: str, max_chars: int = MAX_MEMORY_CONTEXT_CHARS) -> str:
    data = read_project_memory(project_root)
    if not data["exists"] or not data["content"].strip():
        return ""
    body = data["content"].strip()
    budget = max(200, int(max_chars or MAX_MEMORY_CONTEXT_CHARS)) - len("<project_memory>\n\n</project_memory>")
    if len(body) > budget:
        body = body[:budget].rstrip() + "\n..."
    return f"<project_memory>\n{body}\n</project_memory>"
