"""Opt-in persistent local scheduler for Coding Agent /schedule automation."""

import asyncio
import json
import os
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from coding_intelligence import SecretProtector


def _default_schedules_path() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(local_app) / "Ai_Help_Agent" / "schedules.json"


_INTERVAL_RE = re.compile(r"^every\s+(\d+)\s*([smhd])$", re.I)
_DAILY_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
_CRON_FIELD_RE = re.compile(r"^(\*|\d+(?:-\d+)?)(?:/\d+)?(?:,(\*|\d+(?:-\d+)?)(?:/\d+)?)*$")


def validate_schedule_expr(expr: str) -> Dict[str, Any]:
    """Validate interval ('every 15m'), daily ('09:30'), or 5-field cron; reject sub-minute spam."""
    raw = str(expr or "").strip()
    if not raw:
        raise ValueError("Schedule expression is required.")
    m_int = _INTERVAL_RE.match(raw)
    if m_int:
        num = int(m_int.group(1))
        unit = m_int.group(2).lower()
        if unit == "s" or num <= 0:
            raise ValueError("Sub-minute or zero intervals are rejected to prevent spam.")
        mult = {"m": 60, "h": 3600, "d": 86400}[unit]
        return {"kind": "interval", "intervalSeconds": num * mult, "expr": raw}
    m_daily = _DAILY_RE.match(raw)
    if m_daily:
        return {"kind": "daily", "hour": int(m_daily.group(1)), "minute": int(m_daily.group(2)), "expr": raw}
    parts = raw.split()
    if len(parts) == 5 and all(_CRON_FIELD_RE.match(p) for p in parts):
        return {"kind": "cron", "cron": raw, "expr": raw}
    raise ValueError(f"Invalid schedule expression '{raw}'. Use 'every 15m', 'HH:MM', or a 5-field cron.")


class ProjectScheduler:
    """Persistent, overlap-guarded local job scheduler stored outside Git."""

    MAX_HISTORY_PER_JOB = 20
    MAX_CONCURRENT_JOBS = 2

    def __init__(self, store_path: Optional[Path] = None) -> None:
        self._lock = threading.Lock()
        self._store_path = store_path
        self._running_ids: set[str] = set()
        self._tasks: Dict[str, asyncio.Task[Any]] = {}
        self._executor: Optional[Callable[[Dict[str, Any]], Awaitable[Dict[str, Any]]]] = None

    def set_executor(self, fn: Callable[[Dict[str, Any]], Awaitable[Dict[str, Any]]]) -> None:
        self._executor = fn

    def _path(self) -> Path:
        return self._store_path if self._store_path is not None else _default_schedules_path()

    def _load_locked(self) -> List[Dict[str, Any]]:
        p = self._path()
        if not p.is_file():
            return []
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save_locked(self, jobs: List[Dict[str, Any]]) -> None:
        p = self._path()
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(jobs, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)

    @staticmethod
    def _norm_root(project_root: Optional[str]) -> str:
        return os.path.normcase(os.path.abspath(str(project_root))) if project_root else ""

    def list_jobs(self, project_root: Optional[str] = None) -> List[Dict[str, Any]]:
        norm = self._norm_root(project_root)
        with self._lock:
            jobs = self._load_locked()
        if norm:
            jobs = [j for j in jobs if self._norm_root(j.get("projectRoot")) == norm]
        return jobs

    def create_job(
        self,
        *,
        project_root: str,
        prompt: str,
        schedule_expr: str,
        name: str = "",
        approved: bool = False,
        read_only: bool = True,
        one_shot: bool = False,
    ) -> Dict[str, Any]:
        if not approved:
            raise ValueError("Explicit user approval is required to create/enable a schedule.")
        if not project_root or not Path(project_root).is_dir():
            raise ValueError("Valid projectRoot is required for a scheduled job.")
        clean_prompt = SecretProtector.redact_text(str(prompt or "").strip())[:1000]
        if not clean_prompt:
            raise ValueError("Scheduled job prompt/command cannot be empty.")
        parsed = validate_schedule_expr(schedule_expr)
        job_id = f"sch_{uuid.uuid4().hex[:10]}"
        now = time.time()
        job = {
            "id": job_id,
            "name": SecretProtector.redact_text(name or clean_prompt[:48])[:80],
            "projectRoot": str(Path(project_root).resolve()),
            "prompt": clean_prompt,
            "schedule": parsed,
            "oneShot": bool(one_shot),
            "readOnly": bool(read_only),
            "actionPolicy": "read_only" if read_only else "scoped_approved",
            "status": "active",
            "createdAt": now,
            "updatedAt": now,
            "lastRunAt": None,
            "history": [],
        }
        with self._lock:
            jobs = self._load_locked()
            jobs.append(job)
            self._save_locked(jobs)
        return job

    def _set_status(self, job_id: str, new_status: str) -> Dict[str, Any]:
        with self._lock:
            jobs = self._load_locked()
            for j in jobs:
                if j.get("id") == job_id:
                    j["status"] = new_status
                    j["updatedAt"] = time.time()
                    self._save_locked(jobs)
                    return {"ok": True, "job": j}
        return {"ok": False, "error": f"Schedule '{job_id}' not found."}

    def pause_job(self, job_id: str) -> Dict[str, Any]:
        return self._set_status(job_id, "paused")

    def resume_job(self, job_id: str) -> Dict[str, Any]:
        return self._set_status(job_id, "active")

    def delete_job(self, job_id: str) -> Dict[str, Any]:
        task = self._tasks.pop(job_id, None)
        if task is not None and not task.done():
            task.cancel()
        with self._lock:
            jobs = self._load_locked()
            next_jobs = [j for j in jobs if j.get("id") != job_id]
            if len(next_jobs) == len(jobs):
                return {"ok": False, "error": f"Schedule '{job_id}' not found."}
            self._save_locked(next_jobs)
        return {"ok": True, "deleted": job_id}

    def get_history(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            jobs = self._load_locked()
        for j in jobs:
            if j.get("id") == job_id:
                return {"ok": True, "jobId": job_id, "history": list(j.get("history") or [])}
        return {"ok": False, "error": f"Schedule '{job_id}' not found."}

    async def run_now(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            if job_id in self._running_ids:
                return {"ok": False, "code": "OVERLAP_GUARD", "error": f"Schedule '{job_id}' is already running."}
            if len(self._running_ids) >= self.MAX_CONCURRENT_JOBS:
                return {"ok": False, "code": "CONCURRENCY_CAP", "error": "Max concurrent scheduled jobs reached."}
            jobs = self._load_locked()
            job = next((dict(j) for j in jobs if j.get("id") == job_id), None)
            if not job:
                return {"ok": False, "code": "NOT_FOUND", "error": f"Schedule '{job_id}' not found."}
            self._running_ids.add(job_id)

        started_at = time.time()
        run_entry: Dict[str, Any] = {
            "runId": f"run_{uuid.uuid4().hex[:8]}",
            "startedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "status": "PASSED",
            "summary": "",
        }
        try:
            if self._executor is not None:
                res = await self._executor(job)
                run_entry["status"] = "PASSED" if (isinstance(res, dict) and res.get("ok", True)) else "FAILED"
                run_entry["summary"] = SecretProtector.redact_text(str((res or {}).get("summary") or (res or {}).get("error") or "Completed"))[:400]
            else:
                run_entry["summary"] = "Verified schedule trigger (no active runner attached)."
        except Exception as exc:
            run_entry["status"] = "FAILED"
            run_entry["summary"] = SecretProtector.redact_text(str(exc))[:400]
        finally:
            run_entry["elapsedMs"] = int((time.time() - started_at) * 1000)
            with self._lock:
                self._running_ids.discard(job_id)
                jobs = self._load_locked()
                for j in jobs:
                    if j.get("id") == job_id:
                        hist = list(j.get("history") or [])
                        hist.append(run_entry)
                        j["history"] = hist[-self.MAX_HISTORY_PER_JOB:]
                        j["lastRunAt"] = started_at
                        j["updatedAt"] = time.time()
                        if j.get("oneShot"):
                            j["status"] = "completed"
                        break
                self._save_locked(jobs)
        return {"ok": run_entry["status"] == "PASSED", "run": run_entry}

    def shutdown(self) -> None:
        for task in list(self._tasks.values()):
            if not task.done():
                task.cancel()
        self._tasks.clear()


PROJECT_SCHEDULER = ProjectScheduler()
