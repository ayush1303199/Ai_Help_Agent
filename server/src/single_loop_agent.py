"""Minimal, pure helpers for Antigravity-style single-loop agent execution."""

import os
import re


_EV_UUID_RE = re.compile(r"\bev-[0-9a-f]{8}-[0-9a-f-]{27}\b", re.I)


def is_single_loop_enabled() -> bool:
    """Return True when Antigravity-style single-loop mode is active (default ON)."""
    return os.getenv("AI_CODING_SINGLE_LOOP", "1").strip() != "0"


def should_skip_extra_router(
    prompt: str,
    *,
    project_attached: bool,
    has_db_cue: bool,
) -> bool:
    """Skip redundant router LLM round-trips on non-DB attached-project prompts in any language."""
    if not is_single_loop_enabled():
        return False
    if not project_attached or has_db_cue:
        return False
    return bool(str(prompt or "").strip())


def format_live_phase_status(phase: str, detail: str = "") -> str:
    """Return ultra-concise live status text with zero raw evidence UUID leaks."""
    p = str(phase or "").strip().lower()
    d = _EV_UUID_RE.sub("", str(detail or "")).strip()[:64]
    if p == "analyzing":
        return f"Analyzing {d}..." if d else "Analyzing request..."
    if p == "tool":
        return f"Running {d}..." if d else "Running tool..."
    if p == "waiting":
        return f"Waiting for {d}..." if d else "Waiting for model..."
    if p == "writing":
        return "Writing response..."
    clean_p = _EV_UUID_RE.sub("", str(phase or "")).strip()[:48] or "Working"
    return f"{clean_p}: {d}" if d else f"{clean_p}..."
