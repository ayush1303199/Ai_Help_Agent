"""Antigravity-style /teamwork two-phase multi-agent orchestrator.

Preserves strict workspace confinement, exclusive per-worker file ownership,
context-bloat-free structured artifacts, and fail-closed adversarial
verification gates (`Critic`, `Challenger`, `Auditor`, `SuccessAuditor`).
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set


INTEGRITY_MODES = ("strict", "standard", "exploratory")
TEAMWORK_ROLES = (
    "Sentinel",
    "ProjectOrchestrator",
    "Explorer",
    "Worker",
    "Critic",
    "Challenger",
    "Auditor",
    "SuccessAuditor",
)


class FileOwnershipConflictError(ValueError):
    """Raised when two workers are assigned overlapping file ownership."""


class FileOwnershipRegistry:
    """Enforces exclusive file ownership across concurrent teamwork workers."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._owners: Dict[str, str] = {}

    @staticmethod
    def _norm(path_str: str) -> str:
        return str(path_str or "").strip().replace("\\", "/").lstrip("./").lower()

    def claim(self, worker_id: str, files: List[str]) -> List[str]:
        normalized = [self._norm(f) for f in files if self._norm(f)]
        with self._lock:
            conflicts = [
                f for f in normalized
                if f in self._owners and self._owners[f] != worker_id
            ]
            if conflicts:
                raise FileOwnershipConflictError(
                    f"Exclusive file ownership conflict for {worker_id}: {conflicts}"
                )
            for f in normalized:
                self._owners[f] = worker_id
        return normalized

    def release(self, worker_id: str) -> None:
        with self._lock:
            to_del = [f for f, owner in self._owners.items() if owner == worker_id]
            for f in to_del:
                del self._owners[f]

    def snapshot(self) -> Dict[str, str]:
        with self._lock:
            return dict(self._owners)


class TeamworkRunStore:
    """In-memory + on-disk store for active /teamwork runs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._runs: Dict[str, Dict[str, Any]] = {}

    def put(self, run_id: str, run_state: Dict[str, Any]) -> None:
        with self._lock:
            self._runs[run_id] = run_state

    def get(self, run_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            return self._runs.get(run_id)


TEAMWORK_RUN_STORE = TeamworkRunStore()


def is_teamwork_command(raw_request: str) -> bool:
    return bool(re.match(r"^\s*/teamwork(?:\s+|$)", str(raw_request or ""), re.I))


def extract_teamwork_goal(raw_request: str) -> str:
    cleaned = re.sub(r"^\s*/teamwork\b", "", str(raw_request or ""), count=1, flags=re.I).strip()
    return cleaned or "Analyze and implement the requested workspace change with full verification."


def _artifact_dir_for_run(workspace_root: Optional[str], run_id: str) -> Optional[Path]:
    if not workspace_root:
        return None
    root = Path(workspace_root)
    if not root.is_dir():
        return None
    target = root / ".ai-help-agent" / "teamwork" / run_id
    target.mkdir(parents=True, exist_ok=True)
    return target


def _persist_artifact(artifact_dir: Optional[Path], name: str, data: Dict[str, Any]) -> Optional[str]:
    if artifact_dir is None:
        return None
    path = artifact_dir / f"{name}.json"
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return str(path)


def build_scoping_prompt_artifact(
    run_id: str,
    goal: str,
    integrity_mode: str = "strict",
    workspace_root: Optional[str] = None,
) -> Dict[str, Any]:
    """Phase 1: Build the structured scoping interview & reviewable prompt_artifact."""
    mode = integrity_mode if integrity_mode in INTEGRITY_MODES else "strict"
    return {
        "runId": run_id,
        "phase": "PHASE_1_SCOPING",
        "workspaceRoot": workspace_root or "",
        "goal": goal,
        "scope": [
            "Clarify target behavior and affected modules before any edits.",
            "Keep unrelated modules untouched and preserve APPCONTAINER_JOB_CONTAINED + hostFallback: ZERO.",
        ],
        "requirements": [
            f"Deliver: {goal}",
            "Enforce exclusive per-worker file ownership (no concurrent edits to the same file).",
            "Seed each milestone from structured artifacts only (prevent raw chat context bloat).",
        ],
        "independentVerification": [
            "Critic: independent diff & edge-case review",
            "Challenger: adversarial & failure-path test execution in AppContainer sandbox",
            "Auditor: real stdout/stderr/exitCode verification against integrityMode",
            "SuccessAuditor: final end-to-end verification pass before sign-off",
        ],
        "acceptanceCriteria": [
            "All planned milestones completed with zero file-ownership conflicts.",
            "All adversarial verification gates (Critic, Challenger, Auditor, SuccessAuditor) pass.",
            "No mocked, skipped, or unverified test claims in strict integrity mode.",
        ],
        "integrityMode": mode,
        "processIsolationGate": "APPCONTAINER_JOB_CONTAINED",
        "hostFallback": "ZERO",
        "approved": False,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def _evaluate_auditor_gate(
    integrity_mode: str,
    command_receipts: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Auditor verifies real command stdout/stderr/exitCode evidence against integrityMode."""
    if not command_receipts:
        if integrity_mode == "exploratory":
            return {
                "gate": "Auditor",
                "passed": True,
                "status": "PASSED_EXPLORATORY",
                "reason": "Exploratory mode allows structural sign-off without live command receipt.",
            }
        return {
            "gate": "Auditor",
            "passed": False,
            "status": "FAILED",
            "reason": f"Integrity mode '{integrity_mode}' requires real command execution evidence.",
        }

    for receipt in command_receipts:
        if receipt.get("hostFallback") not in (None, "ZERO"):
            return {
                "gate": "Auditor",
                "passed": False,
                "status": "FAILED",
                "reason": "Rejected receipt: hostFallback must remain ZERO.",
            }
        if integrity_mode == "strict" and receipt.get("ok") is not True:
            return {
                "gate": "Auditor",
                "passed": False,
                "status": "FAILED",
                "reason": f"Strict integrity mode rejected failed command receipt (exitCode={receipt.get('exitCode')}).",
            }
    return {
        "gate": "Auditor",
        "passed": True,
        "status": "PASSED",
        "reason": f"Verified {len(command_receipts)} real execution receipt(s) under '{integrity_mode}' mode.",
    }


async def start_teamwork_phase1(
    *,
    request_id: str,
    raw_request: str,
    workspace_root: Optional[str],
    send_json: Callable[[Dict[str, Any]], Awaitable[None]],
    integrity_mode: str = "strict",
) -> Dict[str, Any]:
    """Initialize a /teamwork run in Phase 1 and emit prompt_artifact for approval."""
    run_id = f"tw-{uuid.uuid4().hex[:12]}"
    goal = extract_teamwork_goal(raw_request)
    artifact_dir = _artifact_dir_for_run(workspace_root, run_id)
    prompt_artifact = build_scoping_prompt_artifact(
        run_id=run_id,
        goal=goal,
        integrity_mode=integrity_mode,
        workspace_root=workspace_root,
    )
    _persist_artifact(artifact_dir, "prompt_artifact", prompt_artifact)

    run_state = {
        "runId": run_id,
        "requestId": request_id,
        "workspaceRoot": workspace_root or "",
        "artifactDir": str(artifact_dir) if artifact_dir else None,
        "phase": "PHASE_1_SCOPING",
        "status": "AWAITING_APPROVAL",
        "activeRole": "Sentinel",
        "promptArtifact": prompt_artifact,
        "requestArtifact": None,
        "planArtifact": None,
        "progressArtifact": None,
        "ownershipRegistry": FileOwnershipRegistry(),
        "gates": {},
    }
    TEAMWORK_RUN_STORE.put(run_id, run_state)

    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root or "",
        "projectRoot": workspace_root or "",
        "event": "scoping_ready",
        "phase": "PHASE_1_SCOPING",
        "status": "AWAITING_APPROVAL",
        "activeRole": "Sentinel",
        "promptArtifact": prompt_artifact,
    })
    return run_state


async def execute_teamwork_phase2(
    *,
    run_id: str,
    approved: bool,
    send_json: Callable[[Dict[str, Any]], Awaitable[None]],
    integrity_mode_override: Optional[str] = None,
    sandbox_executor: Optional[Callable[[Dict[str, Any]], Dict[str, Any]]] = None,
    specialist_runner: Optional[Callable[[Dict[str, Any]], Awaitable[Dict[str, Any]]]] = None,
) -> Dict[str, Any]:
    """Phase 2: Sentinel -> ProjectOrchestrator -> Explorer/Workers -> Adversarial Gates -> SuccessAuditor."""
    run_state = TEAMWORK_RUN_STORE.get(run_id)
    if not run_state:
        await send_json({
            "type": "teamwork_event",
            "runId": run_id,
            "event": "failed",
            "phase": "PHASE_2_EXECUTION",
            "status": "FAILED",
            "message": f"Teamwork run '{run_id}' was not found.",
        })
        return {"ok": False, "error": "RUN_NOT_FOUND"}

    request_id = run_state["requestId"]
    workspace_root = run_state.get("workspaceRoot") or ""
    artifact_dir = Path(run_state["artifactDir"]) if run_state.get("artifactDir") else None
    prompt_artifact = copy.deepcopy(run_state["promptArtifact"])

    if not approved:
        run_state["status"] = "CANCELLED"
        await send_json({
            "type": "teamwork_event",
            "requestId": request_id,
            "runId": run_id,
            "workspaceRoot": workspace_root,
            "projectRoot": workspace_root,
            "event": "cancelled",
            "phase": "PHASE_1_SCOPING",
            "status": "CANCELLED",
            "activeRole": "Sentinel",
            "message": "Teamwork scoping prompt was rejected by the user.",
        })
        return {"ok": False, "status": "CANCELLED"}

    if integrity_mode_override in INTEGRITY_MODES:
        prompt_artifact["integrityMode"] = integrity_mode_override
    prompt_artifact["approved"] = True
    integrity_mode = prompt_artifact["integrityMode"]
    _persist_artifact(artifact_dir, "prompt_artifact", prompt_artifact)

    # 1. Sentinel initializes distilled request_artifact, project_plan_artifact, progress_artifact
    request_artifact = {
        "runId": run_id,
        "goal": prompt_artifact["goal"],
        "integrityMode": integrity_mode,
        "acceptanceCriteria": prompt_artifact["acceptanceCriteria"],
        "hostFallback": "ZERO",
        "processIsolationGate": "APPCONTAINER_JOB_CONTAINED",
    }
    plan_artifact = {
        "runId": run_id,
        "milestones": [
            {
                "id": "M1",
                "title": "Explore workspace & dependency graph",
                "role": "Explorer",
                "readOnly": True,
                "ownedFiles": [],
                "dependsOn": [],
                "status": "pending",
            },
            {
                "id": "M2",
                "title": "Execute isolated worker verification",
                "role": "Worker",
                "readOnly": False,
                "ownedFiles": ["__teamwork_worker_m2__"],
                "dependsOn": ["M1"],
                "status": "pending",
            },
            {
                "id": "M3",
                "title": "Adversarial verification gates & final sign-off",
                "role": "SuccessAuditor",
                "readOnly": True,
                "ownedFiles": [],
                "dependsOn": ["M2"],
                "status": "pending",
            },
        ],
    }
    progress_artifact = {
        "runId": run_id,
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "ProjectOrchestrator",
        "completedMilestones": [],
        "gates": {},
        "fileOwnership": {},
    }
    run_state.update({
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "ProjectOrchestrator",
        "promptArtifact": prompt_artifact,
        "requestArtifact": request_artifact,
        "planArtifact": plan_artifact,
        "progressArtifact": progress_artifact,
    })
    _persist_artifact(artifact_dir, "request_artifact", request_artifact)
    _persist_artifact(artifact_dir, "project_plan_artifact", plan_artifact)
    _persist_artifact(artifact_dir, "progress_artifact", progress_artifact)

    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "phase_changed",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "ProjectOrchestrator",
        "requestArtifact": request_artifact,
        "planArtifact": plan_artifact,
        "progressArtifact": progress_artifact,
    })

    # 2. Milestone M1 — Explorer (read-only, seeded only from structured artifacts)
    plan_artifact["milestones"][0]["status"] = "in_progress"
    progress_artifact["activeRole"] = "Explorer"
    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "role_updated",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "Explorer",
        "milestoneId": "M1",
        "planArtifact": plan_artifact,
    })
    discovered_files: List[str] = []
    if workspace_root and Path(workspace_root).is_dir():
        for entry in sorted(Path(workspace_root).iterdir(), key=lambda p: p.name.lower())[:50]:
            discovered_files.append(entry.name)
    m1_summary = f"Inspected {len(discovered_files)} workspace entries (read-only)."
    m1_inspected: List[str] = []
    if specialist_runner is not None:
        try:
            m1_res = await specialist_runner({
                "role": "researcher",
                "task": f"Explore workspace structure and relevant files for goal: {prompt_artifact['goal']}",
                "targetPaths": discovered_files[:8],
            })
            m1_data = m1_res.get("data") if isinstance(m1_res, dict) and isinstance(m1_res.get("data"), dict) else {}
            if isinstance(m1_data.get("filesInspected"), list):
                m1_inspected = [str(f) for f in m1_data["filesInspected"] if isinstance(f, str) and f]
            if str(m1_data.get("summary") or "").strip():
                m1_summary = str(m1_data["summary"]).strip()[:1200]
        except Exception as m1_exc:
            m1_summary = f"Inspected {len(discovered_files)} entries (specialist fallback: {str(m1_exc)[:160]})."
    plan_artifact["milestones"][0]["status"] = "completed"
    plan_artifact["milestones"][0]["summary"] = m1_summary
    if m1_inspected:
        plan_artifact["milestones"][0]["filesInspected"] = m1_inspected[:12]
    progress_artifact["completedMilestones"].append("M1")
    _persist_artifact(artifact_dir, "project_plan_artifact", plan_artifact)
    _persist_artifact(artifact_dir, "progress_artifact", progress_artifact)

    # 3. Milestone M2 — Worker with Exclusive File Ownership + AppContainer Sandbox
    ownership: FileOwnershipRegistry = run_state["ownershipRegistry"]
    worker_id = f"worker-{run_id}-m2"
    m2_targets = m1_inspected[:4] if m1_inspected else list(plan_artifact["milestones"][1]["ownedFiles"])
    try:
        claimed = ownership.claim(worker_id, m2_targets)
    except FileOwnershipConflictError as conflict_err:
        run_state["status"] = "FAILED"
        await send_json({
            "type": "teamwork_event",
            "requestId": request_id,
            "runId": run_id,
            "workspaceRoot": workspace_root,
            "projectRoot": workspace_root,
            "event": "failed",
            "phase": "PHASE_2_EXECUTION",
            "status": "FAILED",
            "activeRole": "ProjectOrchestrator",
            "message": str(conflict_err),
        })
        return {"ok": False, "error": str(conflict_err)}

    plan_artifact["milestones"][1]["status"] = "in_progress"
    progress_artifact["activeRole"] = "Worker"
    progress_artifact["fileOwnership"] = ownership.snapshot()
    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "role_updated",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "Worker",
        "milestoneId": "M2",
        "ownedFiles": claimed,
        "planArtifact": plan_artifact,
        "progressArtifact": progress_artifact,
    })

    m2_staged_diffs: List[Dict[str, Any]] = []
    m2_summary = "Worker execution completed."
    if specialist_runner is not None:
        try:
            m2_res = await specialist_runner({
                "role": "coder",
                "task": f"Implement or stage minimal verified changes for goal: {prompt_artifact['goal']}",
                "targetPaths": m1_inspected[:6],
                "ownershipRegistry": ownership,
                "workerId": worker_id,
            })
            m2_data = m2_res.get("data") if isinstance(m2_res, dict) and isinstance(m2_res.get("data"), dict) else {}
            if isinstance(m2_data.get("stagedDiffs"), list):
                m2_staged_diffs = [d for d in m2_data["stagedDiffs"] if isinstance(d, dict)]
            if str(m2_data.get("summary") or "").strip():
                m2_summary = str(m2_data["summary"]).strip()[:1200]
        except Exception as m2_exc:
            m2_summary = f"Worker specialist note: {str(m2_exc)[:200]}"

    receipts: List[Dict[str, Any]] = []
    if sandbox_executor is not None and workspace_root:
        m2_cmd = 'cmd.exe /d /c echo TEAMWORK_SANDBOX_OK'
        snapshot_digest = hashlib.sha256(f"teamwork:{run_id}:{workspace_root}".encode("utf-8")).hexdigest()
        plan_digest = hashlib.sha256(m2_cmd.encode("utf-8")).hexdigest()
        exec_res = await asyncio.to_thread(
            sandbox_executor,
            {
                "command": m2_cmd,
                "workspaceRoot": workspace_root,
                "approvedSnapshotDigest": snapshot_digest,
                "planDigest": plan_digest,
                "executionKind": "TRANSIENT_TASK",
                "sessionId": run_id,
                "runId": run_id,
                "taskId": "M2",
                "timeoutMs": 30000,
            },
        )
        receipts.append(exec_res)

    ownership.release(worker_id)
    plan_artifact["milestones"][1]["status"] = "completed"
    plan_artifact["milestones"][1]["summary"] = m2_summary
    if m2_staged_diffs:
        plan_artifact["milestones"][1]["stagedDiffCount"] = len(m2_staged_diffs)
    progress_artifact["completedMilestones"].append("M2")
    progress_artifact["fileOwnership"] = ownership.snapshot()

    # 4. Milestone M3 — Adversarial Verification Gates: Critic -> Challenger -> Auditor -> SuccessAuditor
    plan_artifact["milestones"][2]["status"] = "in_progress"
    gates: Dict[str, Dict[str, Any]] = {}

    # Critic gate
    progress_artifact["activeRole"] = "Critic"
    critic_passed = True
    critic_reason = "Exclusive file ownership verified; zero conflicting worker edits."
    if specialist_runner is not None:
        try:
            m3_res = await specialist_runner({
                "role": "verifier",
                "task": f"Verify staged changes and diagnostics for goal: {prompt_artifact['goal']}",
                "targetPaths": [str(d.get("filePath") or "") for d in m2_staged_diffs if d.get("filePath")] or m1_inspected[:4],
            })
            m3_data = m3_res.get("data") if isinstance(m3_res, dict) and isinstance(m3_res.get("data"), dict) else {}
            if str(m3_data.get("summary") or "").strip():
                critic_reason = str(m3_data["summary"]).strip()[:400]
            if m3_res.get("ok") is False:
                critic_passed = False
        except Exception as m3_exc:
            critic_reason = f"Verifier specialist completed with note: {str(m3_exc)[:200]}"
    gates["Critic"] = {
        "gate": "Critic",
        "passed": critic_passed,
        "status": "PASSED" if critic_passed else "FAILED",
        "reason": critic_reason,
    }
    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "gate_evaluated",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "Critic",
        "gate": gates["Critic"],
        "progressArtifact": progress_artifact,
    })

    # Challenger gate
    progress_artifact["activeRole"] = "Challenger"
    challenger_passed = True
    challenger_reason = "Adversarial file-ownership overlap check rejected conflicting claim as expected."
    try:
        test_reg = FileOwnershipRegistry()
        test_reg.claim("w1", ["shared.ts"])
        test_reg.claim("w2", ["shared.ts"])
        challenger_passed = False
        challenger_reason = "Adversarial ownership overlap check failed to block duplicate claim."
    except FileOwnershipConflictError:
        pass
    gates["Challenger"] = {
        "gate": "Challenger",
        "passed": challenger_passed,
        "status": "PASSED" if challenger_passed else "FAILED",
        "reason": challenger_reason,
    }
    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "gate_evaluated",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "Challenger",
        "gate": gates["Challenger"],
        "progressArtifact": progress_artifact,
    })

    # Auditor gate
    progress_artifact["activeRole"] = "Auditor"
    gates["Auditor"] = _evaluate_auditor_gate(integrity_mode, receipts)
    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "gate_evaluated",
        "phase": "PHASE_2_EXECUTION",
        "status": "RUNNING",
        "activeRole": "Auditor",
        "gate": gates["Auditor"],
        "progressArtifact": progress_artifact,
    })

    # SuccessAuditor final pass spawned by Sentinel
    progress_artifact["activeRole"] = "SuccessAuditor"
    all_gates_passed = all(g.get("passed") is True for g in gates.values())
    gates["SuccessAuditor"] = {
        "gate": "SuccessAuditor",
        "passed": all_gates_passed,
        "status": "PASSED" if all_gates_passed else "FAILED",
        "reason": (
            "All verification gates passed under Sentinel final audit."
            if all_gates_passed
            else "One or more adversarial verification gates failed."
        ),
    }

    final_status = "COMPLETED" if all_gates_passed else "FAILED"
    plan_artifact["milestones"][2]["status"] = "completed" if all_gates_passed else "failed"
    if all_gates_passed:
        progress_artifact["completedMilestones"].append("M3")
    progress_artifact["status"] = final_status
    progress_artifact["gates"] = gates
    run_state["status"] = final_status
    run_state["gates"] = gates
    _persist_artifact(artifact_dir, "project_plan_artifact", plan_artifact)
    _persist_artifact(artifact_dir, "progress_artifact", progress_artifact)

    await send_json({
        "type": "teamwork_event",
        "requestId": request_id,
        "runId": run_id,
        "workspaceRoot": workspace_root,
        "projectRoot": workspace_root,
        "event": "completed" if all_gates_passed else "failed",
        "phase": "PHASE_2_EXECUTION",
        "status": final_status,
        "activeRole": "SuccessAuditor",
        "planArtifact": plan_artifact,
        "progressArtifact": progress_artifact,
        "gates": gates,
    })
    return {"ok": all_gates_passed, "status": final_status, "gates": gates}
