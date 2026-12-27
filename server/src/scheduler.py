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
        self._ticker_task: Optional[asyncio.Task[Any]] = None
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

    def get_run_inbox(self, project_root: Optional[str] = None, mark_read: bool = False) -> Dict[str, Any]:
        norm = self._norm_root(project_root)
        items: List[Dict[str, Any]] = []
        unread_count = 0
        with self._lock:
            jobs = self._load_locked()
            changed = False
            for j in jobs:
                if norm and self._norm_root(j.get("projectRoot")) != norm:
                    continue
                for h in (j.get("history") or []):
                    if not isinstance(h, dict):
                        continue
                    is_unread = bool(h.get("unread", False))
                    if is_unread:
                        unread_count += 1
                    items.append({
                        "jobId": str(j.get("id") or ""),
                        "jobName": SecretProtector.redact_text(str(j.get("name") or "Schedule"))[:80],
                        "runId": str(h.get("runId") or ""),
                        "startedAt": str(h.get("startedAt") or ""),
                        "status": str(h.get("status") or "UNKNOWN"),
                        "elapsedMs": int(h.get("elapsedMs") or 0),
                        "summary": SecretProtector.redact_text(str(h.get("summary") or ""))[:300],
                        "unread": is_unread,
                    })
                    if mark_read and is_unread:
                        h["unread"] = False
                        changed = True
            if mark_read and changed:
                self._save_locked(jobs)
                unread_count = 0
        items.sort(key=lambda x: str(x.get("startedAt") or ""), reverse=True)
        return {"ok": True, "unreadCount": unread_count, "items": items[:30]}

    def register_os_task(self, job_id: str, *, confirm: bool = False, execute: bool = True) -> Dict[str, Any]:
        if not confirm:
            return {"ok": False, "code": "CONFIRMATION_REQUIRED", "error": "Explicit confirmation (confirm: true) is required."}
        safe_id = "".join(ch for ch in str(job_id or "") if ch.isalnum() or ch in ("_", "-"))[:40]
        if not safe_id:
            return {"ok": False, "code": "INVALID_JOB_ID", "error": "Invalid job ID."}
        task_name = f"AiHelpAgent_Sched_{safe_id}"
        with self._lock:
            jobs = self._load_locked()
            job = next((j for j in jobs if j.get("id") == job_id), None)
            if not job:
                return {"ok": False, "code": "NOT_FOUND", "error": f"Schedule '{job_id}' not found."}
            sched = job.get("schedule") if isinstance(job.get("schedule"), dict) else {}
            interval_s = max(60, int(sched.get("intervalSeconds") or 1800))
            interval_m = max(1, min(1439, interval_s // 60))
            runner_url = f"http://127.0.0.1:3001/api/coding/schedules/{safe_id}/run-now"
            tr_cmd = f'powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "Invoke-RestMethod -Method Post -Uri \'{runner_url}\' | Out-Null"'
            schtasks_args = [
                "schtasks", "/Create", "/F",
                "/SC", "MINUTE", "/MO", str(interval_m),
                "/TN", task_name,
                "/TR", tr_cmd,
            ]
            registered = False
            detail = "Prepared Windows Task Scheduler definition."
            if execute and os.name == "nt":
                try:
                    import subprocess
                    proc = subprocess.run(schtasks_args, capture_output=True, text=True, timeout=8, check=False)
                    registered = proc.returncode == 0
                    detail = SecretProtector.redact_text((proc.stdout or proc.stderr or "").strip())[:300] or ("Registered" if registered else "schtasks failed")
                except Exception as exc:
                    detail = SecretProtector.redact_text(str(exc))[:300]
            job["osTaskRegistered"] = registered
            job["osTaskName"] = task_name
            job["osTaskCommand"] = " ".join(schtasks_args[:6]) + f" /TN {task_name}"
            job["updatedAt"] = time.time()
            self._save_locked(jobs)
            return {
                "ok": True,
                "jobId": job_id,
                "osTaskRegistered": registered,
                "osTaskName": task_name,
                "intervalMinutes": interval_m,
                "commandPreview": job["osTaskCommand"],
                "detail": detail,
            }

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
            "unread": True,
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

    @staticmethod
    def _cron_field_matches(field: str, value: int, *, is_dow: bool = False) -> bool:
        for part in str(field or "").split(","):
            part = part.strip()
            if not part:
                continue
            step = 1
            if "/" in part:
                base, step_s = part.split("/", 1)
                try:
                    step = max(1, int(step_s))
                except ValueError:
                    continue
            else:
                base = part
            if base == "*":
                if value % step == 0:
                    return True
                continue
            if "-" in base:
                lo_s, hi_s = base.split("-", 1)
                try:
                    lo, hi = int(lo_s), int(hi_s)
                except ValueError:
                    continue
                if is_dow and hi == 7 and value == 0:
                    return True
                if lo <= value <= hi and (value - lo) % step == 0:
                    return True
                continue
            try:
                num = int(base)
            except ValueError:
                continue
            if is_dow and num == 7:
                num = 0
            if value == num:
                return True
        return False

    @classmethod
    def is_job_due(
        cls,
        job: Dict[str, Any],
        now_ts: Optional[float] = None,
        now_dt: Optional[datetime] = None,
    ) -> bool:
        if not isinstance(job, dict) or job.get("status") != "active":
            return False
        sched = job.get("schedule") if isinstance(job.get("schedule"), dict) else {}
        kind = str(sched.get("kind") or "")
        ts_now = time.time() if now_ts is None else float(now_ts)
        dt_now = datetime.now() if now_dt is None else now_dt
        last_run = job.get("lastRunAt")
        if kind == "interval":
            interval_s = max(60, int(sched.get("intervalSeconds") or 60))
            anchor = float(last_run if last_run is not None else (job.get("createdAt") or 0.0))
            return (ts_now - anchor) >= interval_s
        if last_run is not None:
            try:
                last_dt = datetime.fromtimestamp(float(last_run), tz=dt_now.tzinfo)
                if (last_dt.year, last_dt.month, last_dt.day, last_dt.hour, last_dt.minute) == (
                    dt_now.year, dt_now.month, dt_now.day, dt_now.hour, dt_now.minute
                ):
                    return False
            except Exception:
                pass
        if kind == "daily":
            return dt_now.hour == int(sched.get("hour", -1)) and dt_now.minute == int(sched.get("minute", -1))
        if kind == "cron":
            parts = str(sched.get("cron") or "").split()
            if len(parts) != 5:
                return False
            dow_val = (dt_now.weekday() + 1) % 7
            return (
                cls._cron_field_matches(parts[0], dt_now.minute)
                and cls._cron_field_matches(parts[1], dt_now.hour)
                and cls._cron_field_matches(parts[2], dt_now.day)
                and cls._cron_field_matches(parts[3], dt_now.month)
                and cls._cron_field_matches(parts[4], dow_val, is_dow=True)
            )
        return False

    async def tick_due_jobs(
        self,
        now_ts: Optional[float] = None,
        now_dt: Optional[datetime] = None,
    ) -> List[Dict[str, Any]]:
        ts_now = time.time() if now_ts is None else float(now_ts)
        dt_now = datetime.now() if now_dt is None else now_dt
        with self._lock:
            jobs = self._load_locked()
            available_slots = max(0, self.MAX_CONCURRENT_JOBS - len(self._running_ids))
            due_ids = [
                str(j.get("id"))
                for j in jobs
                if j.get("id")
                and str(j.get("id")) not in self._running_ids
                and self.is_job_due(j, now_ts=ts_now, now_dt=dt_now)
            ][:available_slots]
        results: List[Dict[str, Any]] = []
        for jid in due_ids:
            results.append(await self.run_now(jid))
        return results

    def start_ticker(
        self,
        loop: Optional[asyncio.AbstractEventLoop] = None,
        interval_seconds: float = 15.0,
    ) -> Optional[asyncio.Task[Any]]:
        if self._ticker_task is not None and not self._ticker_task.done():
            return self._ticker_task
        target_loop = loop or asyncio.get_running_loop()

        async def _ticker_loop() -> None:
            try:
                while True:
                    await asyncio.sleep(max(1.0, float(interval_seconds)))
                    try:
                        await self.tick_due_jobs()
                    except Exception:
                        pass
            except asyncio.CancelledError:
                return

        self._ticker_task = target_loop.create_task(_ticker_loop())
        return self._ticker_task

    def shutdown(self) -> None:
        if self._ticker_task is not None and not self._ticker_task.done():
            self._ticker_task.cancel()
        self._ticker_task = None
        for task in list(self._tasks.values()):
            if not task.done():
                task.cancel()
        self._tasks.clear()


PROJECT_SCHEDULER = ProjectScheduler()
