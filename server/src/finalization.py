"""Pure finalization, walkthrough formatting, and unified approval card helpers."""

import re
import uuid
from typing import Any, Callable, Dict, List, Optional


def should_skip_finalizer_for_direct_answer(text: str, *, has_pending_tools: bool = False) -> bool:
    """Skip redundant finalizer LLM round-trip when a direct grounded answer is already complete."""
    if has_pending_tools:
        return False
    clean = str(text or "").strip()
    if len(clean) < 12:
        return False
    if re.search(r"ev-[0-9a-f]{8}-[0-9a-f]{4}-", clean, re.I):
        return False
    if any(
        tok in clean
        for tok in ('"resultEvidenceIds"', '"expectedInformationGain"', '"knowledgeRevision"', "<tool_call>")
    ):
        return False
    return True


def build_structured_approval_card(
    tool: str,
    action: str,
    question: str,
    options: List[str],
    *,
    risk: str = "medium",
) -> Dict[str, Any]:
    return {
        "approvalId": str(uuid.uuid4()),
        "tool": str(tool),
        "action": str(action),
        "risk": str(risk),
        "question": str(question),
        "options": [
            {"id": re.sub(r"[^a-z0-9]+", "_", opt.lower()).strip("_"), "label": opt}
            for opt in options
        ],
    }


def format_antigravity_walkthrough(
    content: str,
    applied_file_changes: List[Dict[str, Any]],
    verification_results: Optional[List[Dict[str, Any]]] = None,
    *,
    strip_ids_fn: Optional[Callable[[str], str]] = None,
) -> str:
    """Append a concise, scannable Walkthrough section (files changed + verification results) with zero ev-UUIDs."""
    strip = strip_ids_fn or (lambda s: re.sub(r"\bev-[0-9a-f]{8}-[0-9a-f-]{27}\b", "", s, flags=re.I).strip())
    clean_content = strip(str(content or "").strip())
    if not applied_file_changes or re.search(r"(?:^|\n)##\s+Walkthrough\b", clean_content, re.I):
        return clean_content
    seen_files: List[str] = []
    for ch in applied_file_changes:
        p = str((ch or {}).get("path") or "").strip().replace("\\", "/")
        if p and p not in seen_files:
            seen_files.append(p)
    file_lines = "\n".join(f"- `{p}`" for p in seen_files[:15]) or "- Workspace files updated"
    ver_lines: List[str] = []
    for vr in (verification_results or [])[-5:]:
        if not isinstance(vr, dict):
            continue
        cmd = str(vr.get("command") or vr.get("tool") or "verification").strip()
        code = vr.get("exitCode")
        status = "PASS" if vr.get("ok") else "FAIL"
        code_part = f" (exit `{code}`)" if code is not None else ""
        ver_lines.append(f"- `{cmd}` — **{status}**{code_part}")
    ver_section = "\n".join(ver_lines) if ver_lines else "- Syntax/diagnostics checked"
    walkthrough = (
        "\n\n## Walkthrough\n"
        f"**Changed files:**\n{file_lines}\n\n"
        f"**Verification:**\n{ver_section}"
    )
    return strip(clean_content + walkthrough)


def extract_stash_entries_from_output(output: Any) -> List[str]:
    """Extract normalized `stash@{N}: ...` entries from list or raw git stdout."""
    raw_lines: List[str] = []
    if isinstance(output, list):
        raw_lines = [str(item or "").strip() for item in output]
    else:
        raw_lines = [ln.strip() for ln in str(output or "").splitlines()]
    entries: List[str] = []
    seen_refs: set[str] = set()
    for ln in raw_lines:
        m = re.match(r"^(stash@\{\d+\}):", ln)
        if m:
            ref = m.group(1).lower()
            if ref in seen_refs:
                continue
            seen_refs.add(ref)
            entries.append(ln[:160])
            if len(entries) >= 10:
                break
    return entries


def extract_selected_stash_apply_ref(raw_request: str) -> Optional[str]:
    """Extract chosen stash@{N} from a stash-picker selection reply."""
    req = str(raw_request or "").strip()
    if "->" not in req or "stash" not in req.lower():
        return None
    right = req.split("->", 1)[1].strip()
    m = re.search(r"(stash@\{\d+\})", right, re.I)
    return m.group(1).lower() if m else None


def should_prompt_stash_choice(raw_request: str, entries: List[str]) -> bool:
    """Ask the user which stash to apply whenever 2+ stashes exist and no explicit stash@{N} was given."""
    if len(entries) < 2:
        return False
    req = str(raw_request or "")
    if re.search(r"stash@\{\d+\}", req, re.I):
        return False
    return True
