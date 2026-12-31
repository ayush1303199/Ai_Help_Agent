"""Workspace-confined, approval-gated Git tools for the Coding Agent."""

import os
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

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


def _git_timeout_s() -> float:
    return _env_timeout_seconds("AI_GIT_TIMEOUT_S", 60.0, 1.0)


def _is_git_secret_or_forbidden_path(rel_path: str) -> bool:
    norm = str(rel_path or "").strip().replace("\\", "/").lower()
    if not norm:
        return False
    parts = [p for p in norm.split("/") if p and p != "."]
    if any(p.startswith(".env") for p in parts):
        return True
    if any(p.endswith((".pem", ".key", ".p12", ".pfx", ".sqlite3")) for p in parts):
        return True
    if "playwright-browsers" in parts or "node_modules" in parts:
        return True
    return False


def _redact_git_remote_urls(text: str, redact_fn: Callable[[str], str]) -> str:
    redacted = re.sub(r"(https?://)[^/\s:@]+:[^/\s@]+@", r"\1***:***@", str(text or ""))
    return redact_fn(redacted)


def _confine_git_rel_path(
    project_root: Optional[str],
    rel_path: str,
    is_blocked_relpath_fn: Callable[[str], bool],
) -> Tuple[Optional[Path], Optional[Path], Optional[Dict[str, Any]]]:
    if not project_root or not Path(project_root).is_dir():
        return None, None, {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    root_p = Path(project_root).resolve()
    rel = str(rel_path or "").strip().replace("\\", "/")
    if rel.startswith("./"):
        rel = rel[2:]
    if not rel:
        return root_p, None, None
    p_raw = Path(rel)
    if p_raw.is_absolute() or ".." in p_raw.parts:
        return None, None, {"ok": False, "code": "PATH_OUTSIDE_WORKSPACE", "error": f"Rejected absolute or traversal path: {rel}"}
    norm_parts = [pt.lower() for pt in p_raw.parts if pt not in (".", "")]
    if ".git" in norm_parts or is_blocked_relpath_fn(rel) or _is_git_secret_or_forbidden_path(rel):
        return None, None, {"ok": False, "code": "GIT_SECRET_PATH_BLOCKED", "error": f"Protected sensitive path blocked: {rel}"}
    cand = (root_p / rel).resolve()
    if cand != root_p and root_p not in cand.parents:
        return None, None, {"ok": False, "code": "PATH_OUTSIDE_WORKSPACE", "error": f"Path escapes workspaceRoot: {rel}"}
    return root_p, cand, None


def execute_git_inspect_tool(
    arguments: Dict[str, Any],
    project_root: Optional[str],
    *,
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    root_p = Path(project_root).resolve()
    action = str(arguments.get("action") or "status").strip().lower()
    try:
        br_res = subprocess.run(
            ["git", "-C", str(root_p), "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True, text=True, timeout=_git_timeout_s(),
        )
        if br_res.returncode != 0:
            inside_res = subprocess.run(
                ["git", "-C", str(root_p), "rev-parse", "--is-inside-work-tree"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            if inside_res.returncode != 0 or inside_res.stdout.strip().lower() != "true":
                return {"ok": False, "code": "NOT_A_GIT_REPO", "error": (br_res.stderr or "Not a Git repository.").strip()}
            sym_res = subprocess.run(
                ["git", "-C", str(root_p), "symbolic-ref", "--short", "HEAD"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            branch = (sym_res.stdout or "").strip() or "HEAD (unborn)"
        else:
            branch = (br_res.stdout or "").strip()

        if action == "branches":
            local_res = subprocess.run(
                ["git", "-C", str(root_p), "branch", "--format=%(refname:short)"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            remote_res = subprocess.run(
                ["git", "-C", str(root_p), "branch", "-r", "--format=%(refname:short)"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            local_branches = [
                ln.strip() for ln in (local_res.stdout or "").splitlines()
                if ln.strip() and "HEAD" not in ln
            ][:100]
            remote_branches = [
                ln.strip() for ln in (remote_res.stdout or "").splitlines()
                if ln.strip() and "HEAD" not in ln and "->" not in ln
            ][:100]
            combined = list(dict.fromkeys([*local_branches, *remote_branches]))[:150]
            return {
                "ok": True,
                "action": "branches",
                "currentBranch": branch,
                "localBranches": local_branches,
                "remoteBranches": remote_branches,
                "branches": combined,
            }

        if action == "submodules":
            sm_res = subprocess.run(
                ["git", "-C", str(root_p), "submodule", "status"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            if sm_res.returncode != 0:
                return {"ok": False, "action": "submodules", "error": redact_fn(sm_res.stderr or sm_res.stdout or "git submodule status failed")[:400]}
            submodules = [ln.strip() for ln in (sm_res.stdout or "").splitlines() if ln.strip()][:50]
            return {"ok": True, "action": "submodules", "currentBranch": branch, "submodules": submodules, "count": len(submodules)}

        if action == "show":
            ref = str(arguments.get("ref") or arguments.get("target") or "HEAD").strip()
            if not ref or ref.startswith("-") or not re.match(r"^[A-Za-z0-9._/~^:-]{1,120}$", ref):
                return {"ok": False, "code": "INVALID_REF", "error": "Invalid Git ref for show."}
            sh_res = subprocess.run(
                ["git", "-C", str(root_p), "show", "--stat", "--patch", ref],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            if sh_res.returncode != 0:
                return {"ok": False, "action": "show", "error": redact_fn(sh_res.stderr or sh_res.stdout or "git show failed")[:400]}
            txt = redact_fn(sh_res.stdout or "")
            return {"ok": True, "action": "show", "ref": ref, "output": txt[:12000], "truncated": len(txt) > 12000}

        if action == "reflog":
            limit = max(1, min(30, int(arguments.get("limit") or 15)))
            rl_res = subprocess.run(
                ["git", "-C", str(root_p), "reflog", f"-n{limit}"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            if rl_res.returncode != 0:
                return {"ok": False, "action": "reflog", "error": redact_fn(rl_res.stderr or rl_res.stdout or "git reflog failed")[:400]}
            entries = [redact_fn(ln.strip())[:240] for ln in (rl_res.stdout or "").splitlines() if ln.strip()][:30]
            return {"ok": True, "action": "reflog", "entries": entries, "count": len(entries)}

        if action == "tags":
            tg_res = subprocess.run(
                ["git", "-C", str(root_p), "tag", "--list"],
                capture_output=True, text=True, timeout=_git_timeout_s(),
            )
            if tg_res.returncode != 0:
                return {"ok": False, "action": "tags", "error": redact_fn(tg_res.stderr or tg_res.stdout or "git tag failed")[:400]}
            tags = [ln.strip() for ln in (tg_res.stdout or "").splitlines() if ln.strip()][:100]
            return {"ok": True, "action": "tags", "tags": tags, "count": len(tags)}

        if action == "worktrees":
            return {"action": "worktrees", **list_git_worktrees(str(root_p), redact_fn=redact_fn)}

        if action == "rebase_status":
            return execute_git_rebase_tool(str(root_p), "status", redact_fn=redact_fn)

        if action == "diff":
            diff_args = ["git", "-C", str(root_p), "diff"]
            if bool(arguments.get("staged")):
                diff_args.append("--cached")
            d_res = subprocess.run(diff_args, capture_output=True, text=True, timeout=_git_timeout_s())
            diff_txt = redact_fn(d_res.stdout or "")
            return {
                "ok": True,
                "action": "diff",
                "currentBranch": branch,
                "diff": diff_txt[:12000],
                "truncated": len(diff_txt) > 12000,
            }

        st_res = subprocess.run(
            ["git", "-C", str(root_p), "status", "--porcelain"],
            capture_output=True, text=True, timeout=_git_timeout_s(),
        )
        entries = []
        conflicts = []
        for raw_ln in (st_res.stdout or "").splitlines():
            if len(raw_ln) >= 4:
                code = raw_ln[:2]
                fpath = raw_ln[3:].strip()
                is_unmerged = code in ("UU", "AA", "DD", "AU", "UA", "DU", "UD")
                has_markers = False
                if not _is_git_secret_or_forbidden_path(fpath):
                    try:
                        cand_p = (root_p / fpath).resolve()
                        if cand_p.is_file() and (cand_p == root_p or root_p in cand_p.parents) and cand_p.stat().st_size <= 512_000:
                            raw_txt = cand_p.read_text(encoding="utf-8", errors="replace")
                            if "<<<<<<<" in raw_txt and "=======" in raw_txt and ">>>>>>>" in raw_txt:
                                has_markers = True
                    except Exception:
                        pass
                if is_unmerged or has_markers:
                    conflicts.append({"path": fpath, "status": code, "hasMarkers": has_markers})
                entries.append({
                    "status": code,
                    "path": fpath,
                    "secretBlocked": _is_git_secret_or_forbidden_path(fpath),
                    "hasConflict": is_unmerged or has_markers,
                })
        return {
            "ok": True,
            "action": "status",
            "currentBranch": branch,
            "changedCount": len(entries),
            "entries": entries[:100],
            "conflicts": conflicts[:50],
            "hasConflicts": bool(conflicts),
        }
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_log_tool(
    arguments: Dict[str, Any],
    project_root: Optional[str],
    *,
    is_blocked_relpath_fn: Callable[[str], bool],
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    raw_path = str(arguments.get("path") or "").strip()
    root_p, cand_p, err = _confine_git_rel_path(project_root, raw_path, is_blocked_relpath_fn)
    if err is not None:
        return err
    limit = max(1, min(50, int(arguments.get("limit") or 15)))
    fmt = "%H%x1f%h%x1f%an%x1f%ar%x1f%s"
    cmd = ["git", "-C", str(root_p), "log", f"-n{limit}", f"--pretty=format:{fmt}"]
    if cand_p is not None:
        cmd.extend(["--", str(cand_p.relative_to(root_p))])
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=_git_timeout_s())
        if res.returncode != 0:
            return {"ok": False, "error": redact_fn(res.stderr or res.stdout or "git log failed")[:400]}
        commits = []
        for ln in (res.stdout or "").splitlines():
            parts = ln.split("\x1f")
            if len(parts) >= 5:
                commits.append({
                    "hash": parts[0].strip(),
                    "shortHash": parts[1].strip(),
                    "author": redact_fn(parts[2].strip())[:80],
                    "relativeDate": parts[3].strip(),
                    "subject": redact_fn(parts[4].strip())[:240],
                })
        return {"ok": True, "count": len(commits), "commits": commits}
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_blame_tool(
    arguments: Dict[str, Any],
    project_root: Optional[str],
    *,
    is_blocked_relpath_fn: Callable[[str], bool],
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    raw_path = str(arguments.get("path") or "").strip()
    if not raw_path:
        return {"ok": False, "code": "INVALID_PATH", "error": "path is required for git_blame."}
    root_p, cand_p, err = _confine_git_rel_path(project_root, raw_path, is_blocked_relpath_fn)
    if err is not None:
        return err
    if cand_p is None or not cand_p.is_file():
        return {"ok": False, "code": "FILE_NOT_FOUND", "error": f"File not found: {raw_path}"}
    start_line = max(1, int(arguments.get("startLine") or 1))
    end_line = max(start_line, min(start_line + 199, int(arguments.get("endLine") or (start_line + 99))))
    rel = str(cand_p.relative_to(root_p)).replace("\\", "/")
    try:
        res = subprocess.run(
            ["git", "-C", str(root_p), "blame", f"-L{start_line},{end_line}", "--line-porcelain", "--", rel],
            capture_output=True, text=True, timeout=_git_timeout_s(),
        )
        if res.returncode != 0:
            return {"ok": False, "error": redact_fn(res.stderr or res.stdout or "git blame failed")[:400]}
        lines_out = []
        cur_hash = ""
        cur_author = ""
        cur_line = start_line
        for ln in (res.stdout or "").splitlines():
            if re.match(r"^[0-9a-f]{40}\s+\d+\s+(\d+)", ln):
                m = re.match(r"^([0-9a-f]{40})\s+\d+\s+(\d+)", ln)
                if m:
                    cur_hash = m.group(1)[:8]
                    cur_line = int(m.group(2))
            elif ln.startswith("author "):
                cur_author = redact_fn(ln[7:].strip())[:60]
            elif ln.startswith("\t"):
                lines_out.append({
                    "line": cur_line,
                    "hash": cur_hash,
                    "author": cur_author,
                    "text": redact_fn(ln[1:])[:240],
                })
        return {"ok": True, "path": rel, "startLine": start_line, "endLine": end_line, "lines": lines_out}
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_mutate_tool(
    arguments: Dict[str, Any],
    project_root: Optional[str],
    approved: bool = False,
    *,
    redact_fn: Callable[[str], str],
    is_blocked_relpath_fn: Optional[Callable[[str], bool]] = None,
) -> Dict[str, Any]:
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    root_p = Path(project_root).resolve()
    action = str(arguments.get("action") or "commit").strip().lower()
    raw_paths = [str(p).strip() for p in (arguments.get("paths") or []) if str(p).strip()]
    for rp in raw_paths:
        if Path(rp).is_absolute() or ".." in Path(rp).parts:
            return {"ok": False, "code": "PATH_OUTSIDE_WORKSPACE", "error": f"Rejected path outside workspace: {rp}"}
        if _is_git_secret_or_forbidden_path(rp):
            return {"ok": False, "code": "GIT_SECRET_PATH_BLOCKED", "error": f"Refusing to stage/commit protected secret or binary path: {rp}"}
    if not raw_paths and action == "commit":
        st_res = subprocess.run(["git", "-C", str(root_p), "status", "--porcelain"], capture_output=True, text=True, timeout=_git_timeout_s())
        for ln in (st_res.stdout or "").splitlines():
            if len(ln) >= 4:
                fp = ln[3:].strip()
                if _is_git_secret_or_forbidden_path(fp):
                    return {"ok": False, "code": "GIT_SECRET_PATH_BLOCKED", "error": f"Working tree contains protected secret/binary path '{fp}'. Specify safe paths explicitly."}

    # Read-only stash list never requires mutating approval.
    if action == "stash" and str(arguments.get("stashAction") or "").strip().lower() == "list":
        try:
            res = subprocess.run(["git", "-C", str(root_p), "stash", "list"], capture_output=True, text=True, timeout=_git_timeout_s())
            entries = [redact_fn(ln)[:240] for ln in (res.stdout or "").splitlines() if ln.strip()][:50]
            return {"ok": res.returncode == 0, "action": "stash", "stashAction": "list", "entries": entries, "count": len(entries)}
        except Exception as exc:
            return {"ok": False, "error": redact_fn(str(exc))[:300]}

    if not approved:
        return {
            "ok": True,
            "staged": True,
            "requiresApproval": True,
            "action": action,
            "paths": raw_paths,
            "message": redact_fn(str(arguments.get("message") or ""))[:300],
            "branch": str(arguments.get("branch") or "")[:120],
            "note": f"Explicit user approval is required before executing git {action}.",
        }

    try:
        if action == "stash":
            sub_raw = str(arguments.get("stashAction") or "").strip().lower()
            stash_ref = str(arguments.get("stashRef") or "").strip()
            # Normalize bare numeric index ("0" -> "stash@{0}") safely.
            if re.match(r"^\d{1,3}$", stash_ref):
                stash_ref = f"stash@{{{stash_ref}}}"
            elif re.match(r"^stash@(\d{1,3})$", stash_ref, re.I):
                stash_ref = f"stash@{{{re.match(r'^stash@(\d{1,3})$', stash_ref, re.I).group(1)}}}"
            sub = sub_raw or ("apply" if stash_ref else "push")
            if stash_ref and not re.match(r"^stash@\{\d{1,3}\}$", stash_ref):
                return {"ok": False, "code": "INVALID_STASH_REF", "error": "Invalid stash ref (expected stash@{N})."}
            if sub == "list":
                res = subprocess.run(["git", "-C", str(root_p), "stash", "list"], capture_output=True, text=True, timeout=_git_timeout_s())
                entries = [redact_fn(ln)[:240] for ln in (res.stdout or "").splitlines() if ln.strip()][:50]
                return {"ok": res.returncode == 0, "action": "stash", "stashAction": "list", "entries": entries, "count": len(entries)}
            if sub in ("pop", "apply", "drop"):
                cmd = ["git", "-C", str(root_p), "stash", sub]
                if stash_ref:
                    cmd.append(stash_ref)
                res = subprocess.run(cmd, capture_output=True, text=True, timeout=_git_timeout_s())
                out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1000].strip()
                has_conflict = res.returncode != 0 and "conflict" in out_txt.lower()
                payload_out: Dict[str, Any] = {
                    "ok": res.returncode == 0,
                    "action": "stash",
                    "stashAction": sub,
                    "stashRef": stash_ref or "stash@{0}",
                    "hasConflicts": has_conflict,
                    "output": out_txt,
                }
                if res.returncode != 0:
                    payload_out["error"] = out_txt or f"git stash {sub} failed (exit {res.returncode})."
                return payload_out
            msg = redact_fn(str(arguments.get("message") or "AI Help Agent stash"))[:200]
            res = subprocess.run(["git", "-C", str(root_p), "stash", "push", "-m", msg], capture_output=True, text=True, timeout=_git_timeout_s())
            out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1000].strip()
            return {"ok": res.returncode == 0, "action": "stash", "stashAction": "push", "output": out_txt, **({"error": out_txt} if res.returncode != 0 and out_txt else {})}

        if action in ("restore", "unstage"):
            if not raw_paths:
                return {"ok": False, "code": "PATHS_REQUIRED", "error": "Specify at least one workspace-relative path to unstage/restore."}
            res = subprocess.run(["git", "-C", str(root_p), "reset", "HEAD", "--", *raw_paths], capture_output=True, text=True, timeout=_git_timeout_s())
            return {"ok": res.returncode == 0, "action": action, "paths": raw_paths, "output": redact_fn((res.stdout or "") + (res.stderr or ""))[:1000]}

        if action == "checkout":
            br = str(arguments.get("branch") or "").strip()
            if not br or not re.match(r"^[A-Za-z0-9._/-]{1,120}$", br):
                return {"ok": False, "code": "INVALID_BRANCH", "error": "Invalid branch name."}
            create_br = bool(arguments.get("createBranch") or arguments.get("create"))
            stash_and_switch = bool(arguments.get("stashAndSwitch"))
            fetch_first = bool(arguments.get("fetchFirst"))
            stashed_note = ""
            if not create_br:
                if fetch_first:
                    subprocess.run(["git", "-C", str(root_p), "fetch", "origin"], capture_output=True, text=True, timeout=_git_timeout_s())
                st_res = subprocess.run(["git", "-C", str(root_p), "status", "--porcelain"], capture_output=True, text=True, timeout=_git_timeout_s())
                dirty_files = [ln[3:].strip() for ln in (st_res.stdout or "").splitlines() if len(ln) >= 4 and ln[:2].strip() and not ln.startswith("??")][:25]
                if dirty_files and stash_and_switch:
                    sh_res = subprocess.run(
                        ["git", "-C", str(root_p), "stash", "push", "-m", f"Auto-stash before switching to {br}"],
                        capture_output=True, text=True, timeout=_git_timeout_s(),
                    )
                    if sh_res.returncode != 0:
                        return {"ok": False, "code": "STASH_FAILED", "error": redact_fn(sh_res.stderr or sh_res.stdout or "Auto-stash failed.")[:400]}
                    stashed_note = " (auto-stashed uncommitted changes)"
                    dirty_files = []
                local_check = subprocess.run(["git", "-C", str(root_p), "show-ref", "--verify", f"refs/heads/{br}"], capture_output=True, text=True, timeout=_git_timeout_s())
                remote_check = subprocess.run(["git", "-C", str(root_p), "show-ref", "--verify", f"refs/remotes/origin/{br}"], capture_output=True, text=True, timeout=_git_timeout_s())
                if local_check.returncode != 0 and remote_check.returncode == 0:
                    if dirty_files:
                        return {
                            "ok": False,
                            "code": "DIRTY_WORKING_TREE",
                            "branch": br,
                            "dirtyFiles": dirty_files,
                            "suggestedAction": "stash_and_switch",
                            "error": f"Working tree has uncommitted changes ({len(dirty_files)} files). Stash before switching to '{br}'.",
                        }
                    track_res = subprocess.run(["git", "-C", str(root_p), "checkout", "-b", br, "--track", f"origin/{br}"], capture_output=True, text=True, timeout=_git_timeout_s())
                    return {
                        "ok": track_res.returncode == 0,
                        "action": "checkout",
                        "branch": br,
                        "trackedRemote": f"origin/{br}",
                        "output": redact_fn((track_res.stdout or "") + (track_res.stderr or ""))[:1000] + stashed_note,
                    }
                if local_check.returncode != 0 and remote_check.returncode != 0:
                    return {
                        "ok": False,
                        "code": "BRANCH_NOT_FOUND",
                        "branch": br,
                        "suggestedAction": "fetch_and_checkout",
                        "error": f"Branch '{br}' was not found locally or in cached origin refs. Run git fetch first.",
                    }
            cmd = ["git", "-C", str(root_p), "checkout"]
            if create_br:
                cmd.append("-b")
            cmd.append(br)
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=_git_timeout_s())
            out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1000]
            if res.returncode != 0 and ("would be overwritten" in out_txt.lower() or "please commit your changes or stash" in out_txt.lower()):
                return {
                    "ok": False,
                    "code": "DIRTY_WORKING_TREE",
                    "branch": br,
                    "suggestedAction": "stash_and_switch",
                    "error": out_txt,
                }
            return {"ok": res.returncode == 0, "action": "checkout", "branch": br, "output": out_txt + stashed_note}

        if action == "tag":
            tag_name = str(arguments.get("tag") or arguments.get("name") or "").strip()
            if not tag_name or tag_name.startswith("-") or not re.match(r"^[A-Za-z0-9._/-]{1,80}$", tag_name):
                return {"ok": False, "code": "INVALID_TAG", "error": "Invalid tag name."}
            t_cmd = ["git", "-C", str(root_p), "tag", tag_name]
            msg = redact_fn(str(arguments.get("message") or "")).strip()[:200]
            if msg:
                t_cmd = ["git", "-C", str(root_p), "tag", "-a", tag_name, "-m", msg]
            res = subprocess.run(t_cmd, capture_output=True, text=True, timeout=_git_timeout_s())
            return {"ok": res.returncode == 0, "action": "tag", "tag": tag_name, "output": redact_fn((res.stdout or "") + (res.stderr or ""))[:1000]}

        if action == "merge_abort":
            res = subprocess.run(["git", "-C", str(root_p), "merge", "--abort"], capture_output=True, text=True, timeout=_git_timeout_s())
            return {"ok": res.returncode == 0, "action": "merge_abort", "output": redact_fn((res.stdout or "") + (res.stderr or ""))[:1000]}

        if action == "merge":
            src_br = str(arguments.get("branch") or "").strip()
            if not src_br or src_br.startswith("-") or not re.match(r"^[A-Za-z0-9._/-]{1,120}$", src_br):
                return {"ok": False, "code": "INVALID_BRANCH", "error": "Invalid branch name for merge."}
            res = subprocess.run(["git", "-C", str(root_p), "merge", src_br], capture_output=True, text=True, timeout=_git_timeout_s())
            out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1500]
            has_conflict = res.returncode != 0 and "conflict" in out_txt.lower()
            return {"ok": res.returncode == 0, "action": "merge", "branch": src_br, "hasConflicts": has_conflict, "output": out_txt}

        if action == "cherry_pick":
            ref = str(arguments.get("ref") or arguments.get("commit") or "").strip()
            if not ref or ref.startswith("-") or not re.match(r"^[A-Za-z0-9._/~^:-]{1,120}$", ref):
                return {"ok": False, "code": "INVALID_REF", "error": "Invalid commit ref for cherry-pick."}
            res = subprocess.run(["git", "-C", str(root_p), "cherry-pick", ref], capture_output=True, text=True, timeout=_git_timeout_s())
            out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1500]
            has_conflict = res.returncode != 0 and "conflict" in out_txt.lower()
            return {"ok": res.returncode == 0, "action": "cherry_pick", "ref": ref, "hasConflicts": has_conflict, "output": out_txt}

        if action == "discard":
            target_rel = str(arguments.get("path") or (raw_paths[0] if raw_paths else "")).strip()
            return execute_git_discard_tool(
                str(root_p),
                target_rel,
                is_blocked_relpath_fn=is_blocked_relpath_fn or (lambda _: False),
                redact_fn=redact_fn,
                confirm=True,
            )

        if action in ("rebase_start", "rebase_continue", "rebase_abort"):
            rb_act = action.split("_", 1)[1]
            return execute_git_rebase_tool(
                str(root_p),
                rb_act,
                onto=str(arguments.get("onto") or arguments.get("branch") or ""),
                redact_fn=redact_fn,
                confirm=True,
            )

        if action == "patch":
            return stage_git_patch(
                str(root_p),
                str(arguments.get("patch") or ""),
                unstage=bool(arguments.get("unstage", False)),
                redact_fn=redact_fn,
            )

        if action == "commit":
            msg = redact_fn(str(arguments.get("message") or "")).strip()[:300]
            if not msg:
                return {"ok": False, "code": "EMPTY_COMMIT_MESSAGE", "error": "Commit message is required."}
            add_cmd = ["git", "-C", str(root_p), "add", "--"] + (raw_paths if raw_paths else ["."])
            add_res = subprocess.run(add_cmd, capture_output=True, text=True, timeout=_git_timeout_s())
            if add_res.returncode != 0:
                return {"ok": False, "error": redact_fn(add_res.stderr or add_res.stdout or "git add failed")[:500]}
            c_res = subprocess.run(["git", "-C", str(root_p), "commit", "-m", msg], capture_output=True, text=True, timeout=_git_timeout_s())
            return {"ok": c_res.returncode == 0, "action": "commit", "output": redact_fn((c_res.stdout or "") + (c_res.stderr or ""))[:1500]}

        return {"ok": False, "code": "UNSUPPORTED_GIT_ACTION", "error": f"Unsupported git action: {action}"}
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_remote_sync_tool(
    action: str,
    arguments: Dict[str, Any],
    project_root: Optional[str],
    approved: bool = False,
    *,
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    root_p = Path(project_root).resolve()
    act = str(action or "").strip().lower()
    if act not in ("fetch", "pull", "push"):
        return {"ok": False, "code": "UNSUPPORTED_GIT_ACTION", "error": f"Unsupported remote action: {act}"}
    if bool(arguments.get("force")) or bool(arguments.get("forceWithLease")):
        return {"ok": False, "code": "FORCE_PUSH_FORBIDDEN", "error": "Force push (--force) is blocked for safety."}
    remote = str(arguments.get("remote") or "origin").strip()
    branch = str(arguments.get("branch") or "").strip()
    if not re.match(r"^[A-Za-z0-9._-]{1,80}$", remote):
        return {"ok": False, "code": "INVALID_REMOTE", "error": "Invalid remote name (credentialed URLs are not allowed)."}
    if branch and (branch.startswith("+") or branch.startswith("-") or not re.match(r"^[A-Za-z0-9._/-]{1,120}$", branch)):
        return {"ok": False, "code": "INVALID_BRANCH", "error": "Invalid branch name."}
    set_upstream = bool(arguments.get("setUpstream", False)) and act == "push"

    if not approved:
        return {
            "ok": True,
            "staged": True,
            "requiresApproval": True,
            "action": act,
            "remote": remote,
            "branch": branch,
            "setUpstream": set_upstream,
            "note": f"Explicit user approval is required before executing git {act}.",
        }

    cmd = ["git", "-C", str(root_p), act]
    if set_upstream:
        cmd.append("-u")
    cmd.append(remote)
    if branch:
        cmd.append(branch)
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=_git_timeout_s())
        out = _redact_git_remote_urls((res.stdout or "") + "\n" + (res.stderr or ""), redact_fn)[:1500].strip()
        return {"ok": res.returncode == 0, "action": act, "remote": remote, "branch": branch, "output": out}
    except Exception as exc:
        return {"ok": False, "error": _redact_git_remote_urls(str(exc), redact_fn)[:300]}


def execute_git_resolve_conflict_tool(
    path_rel: str,
    strategy: str,
    project_root: Optional[str],
    approved: bool = False,
    *,
    is_blocked_relpath_fn: Callable[[str], bool],
    stage_after_resolve: bool = False,
) -> Dict[str, Any]:
    root_p, cand_p, err = _confine_git_rel_path(project_root, path_rel, is_blocked_relpath_fn)
    if err is not None:
        return err
    if cand_p is None or not cand_p.is_file():
        return {"ok": False, "code": "FILE_NOT_FOUND", "error": f"File not found: {path_rel}"}
    strat = str(strategy or "").strip().lower()
    if strat not in ("ours", "theirs", "both"):
        return {"ok": False, "code": "INVALID_STRATEGY", "error": "strategy must be 'ours', 'theirs', or 'both'."}
    if not approved:
        return {"ok": True, "requiresApproval": True, "path": path_rel, "strategy": strat, "stageAfterResolve": bool(stage_after_resolve)}
    raw = cand_p.read_text(encoding="utf-8", errors="replace")
    pattern = re.compile(r"<<<<<<<[^\n]*\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>>[^\n]*(?:\r?\n)?")
    count = 0

    def _pick(m: re.Match[str]) -> str:
        nonlocal count
        count += 1
        if strat == "both":
            return m.group(1) + m.group(2)
        return m.group(1) if strat == "ours" else m.group(2)

    resolved_txt = pattern.sub(_pick, raw)
    if count == 0:
        return {"ok": False, "code": "NO_CONFLICT_MARKERS", "error": "No git conflict markers found in file."}
    cand_p.write_text(resolved_txt, encoding="utf-8")
    rel_resolved = str(cand_p.relative_to(root_p)).replace("\\", "/")
    staged = False
    if stage_after_resolve:
        add_res = subprocess.run(["git", "-C", str(root_p), "add", "--", rel_resolved], capture_output=True, text=True, timeout=_git_timeout_s())
        staged = add_res.returncode == 0
    return {"ok": True, "path": rel_resolved, "strategy": strat, "resolvedHunks": count, "staged": staged}


def stage_git_patch(
    project_root: Optional[str],
    patch_text: str,
    *,
    unstage: bool = False,
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    """Stage or unstage a specific unified diff hunk using git apply --cached."""
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    patch = str(patch_text or "")
    if not patch.strip() or "@@" not in patch:
        return {"ok": False, "code": "INVALID_PATCH", "error": "Valid unified diff hunk is required."}
    cmd = ["git", "-C", str(Path(project_root).resolve()), "apply", "--cached", "--recount"]
    if unstage:
        cmd.append("--reverse")
    cmd.append("-")
    try:
        patch_bytes = patch.replace("\r\n", "\n").encode("utf-8")
        if not patch_bytes.endswith(b"\n"):
            patch_bytes += b"\n"
        res = subprocess.run(cmd, input=patch_bytes, capture_output=True, timeout=_git_timeout_s())
        out_txt = ((res.stdout or b"") + (res.stderr or b"")).decode("utf-8", errors="replace")
        return {
            "ok": res.returncode == 0,
            "unstaged": bool(unstage),
            "output": redact_fn(out_txt)[:1000],
        }
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def generate_conventional_commit_summary(diff_text: str) -> Dict[str, Any]:
    """Generate a deterministic Conventional Commit header and PR summary from a unified diff."""
    files: list[str] = []
    added = 0
    removed = 0
    for ln in str(diff_text or "").splitlines():
        if ln.startswith("+++ b/"):
            fp = ln[6:].strip()
            if fp and fp not in files:
                files.append(fp)
        elif ln.startswith("+") and not ln.startswith("+++"):
            added += 1
        elif ln.startswith("-") and not ln.startswith("---"):
            removed += 1
    if not files:
        return {"ok": False, "error": "No changed files found in diff."}
    first_dir = Path(files[0]).parts[0] if len(Path(files[0]).parts) > 1 else Path(files[0]).stem
    scope = re.sub(r"[^a-z0-9_-]", "", first_dir.lower())[:24] or "core"
    all_tests = all("test" in f.lower() for f in files)
    all_docs = all(f.lower().endswith((".md", ".txt", ".rst")) for f in files)
    ctype = "test" if all_tests else ("docs" if all_docs else "feat")
    header = f"{ctype}({scope}): update {len(files)} file{'s' if len(files) != 1 else ''}"
    body_lines = [f"- Updated `{f}`" for f in files[:15]]
    body = f"Changes: +{added} / -{removed} lines across {len(files)} file(s).\n" + "\n".join(body_lines)
    return {"ok": True, "header": header, "body": body, "files": files[:30], "added": added, "removed": removed}


def list_git_worktrees(
    project_root: Optional[str],
    *,
    redact_fn: Callable[[str], str],
) -> Dict[str, Any]:
    """List active git worktrees for multi-branch task isolation."""
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    try:
        res = subprocess.run(
            ["git", "-C", str(Path(project_root).resolve()), "worktree", "list", "--porcelain"],
            capture_output=True, text=True, timeout=_git_timeout_s(),
        )
        if res.returncode != 0:
            return {"ok": False, "error": redact_fn(res.stderr or res.stdout or "git worktree list failed")[:400]}
        worktrees: list[Dict[str, str]] = []
        cur: Dict[str, str] = {}
        for ln in (res.stdout or "").splitlines():
            if not ln.strip():
                if cur:
                    worktrees.append(cur)
                    cur = {}
                continue
            k, _, v = ln.partition(" ")
            cur[k.strip()] = v.strip()
        if cur:
            worktrees.append(cur)
        return {"ok": True, "worktrees": worktrees[:25], "count": len(worktrees)}
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_discard_tool(
    project_root: Optional[str],
    rel_path: str,
    *,
    is_blocked_relpath_fn: Callable[[str], bool],
    redact_fn: Callable[[str], str],
    confirm: bool = False,
) -> Dict[str, Any]:
    """Safely discard uncommitted changes for a single workspace-confined, non-secret file."""
    if not confirm:
        return {"ok": False, "code": "CONFIRMATION_REQUIRED", "error": "Explicit confirmation (confirm: true) is required before discarding changes."}
    raw_rel = str(rel_path or "").strip()
    if not raw_rel:
        return {"ok": False, "code": "INVALID_PATH", "error": "A single workspace-relative path is required."}
    root_p, cand_p, err = _confine_git_rel_path(project_root, raw_rel, is_blocked_relpath_fn)
    if err is not None:
        return err
    if cand_p is None:
        return {"ok": False, "code": "INVALID_PATH", "error": "A single workspace-relative path is required."}
    rel_norm = str(cand_p.relative_to(root_p)).replace("\\", "/")
    try:
        res = subprocess.run(
            ["git", "-C", str(root_p), "checkout", "--", rel_norm],
            capture_output=True, text=True, timeout=_git_timeout_s(),
        )
        return {
            "ok": res.returncode == 0,
            "action": "discard",
            "path": rel_norm,
            "output": redact_fn((res.stdout or "") + (res.stderr or ""))[:1000],
        }
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}


def execute_git_rebase_tool(
    project_root: Optional[str],
    action: str,
    *,
    onto: str = "",
    redact_fn: Callable[[str], str],
    confirm: bool = False,
) -> Dict[str, Any]:
    """Safe workspace-confined git rebase controller (status/start/continue/abort)."""
    if not project_root or not Path(project_root).is_dir():
        return {"ok": False, "code": "INVALID_WORKSPACE", "error": "Active workspaceRoot is required."}
    root_p = Path(project_root).resolve()
    act = str(action or "status").strip().lower()
    if act == "status":
        git_dir = root_p / ".git"
        in_progress = (git_dir / "rebase-merge").is_dir() or (git_dir / "rebase-apply").is_dir()
        return {"ok": True, "action": "status", "rebaseInProgress": in_progress}
    if act not in ("start", "continue", "abort"):
        return {"ok": False, "code": "INVALID_REBASE_ACTION", "error": "action must be status, start, continue, or abort."}
    if not confirm:
        return {"ok": False, "code": "CONFIRMATION_REQUIRED", "error": f"Explicit confirmation (confirm: true) is required for rebase {act}."}
    if act == "start":
        ref = str(onto or "").strip()
        if not ref or ref.startswith("-") or not re.match(r"^[A-Za-z0-9._/~^:-]{1,120}$", ref):
            return {"ok": False, "code": "INVALID_REF", "error": "Invalid target branch/ref for rebase."}
        cmd = ["git", "-C", str(root_p), "rebase", ref]
    elif act == "continue":
        cmd = ["git", "-C", str(root_p), "rebase", "--continue"]
    else:
        cmd = ["git", "-C", str(root_p), "rebase", "--abort"]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=_git_timeout_s(), env={**__import__("os").environ, "GIT_EDITOR": "true"})
        out_txt = redact_fn((res.stdout or "") + (res.stderr or ""))[:1500]
        has_conflict = res.returncode != 0 and "conflict" in out_txt.lower()
        return {
            "ok": res.returncode == 0,
            "action": act,
            "hasConflicts": has_conflict,
            "output": out_txt,
        }
    except Exception as exc:
        return {"ok": False, "error": redact_fn(str(exc))[:300]}
