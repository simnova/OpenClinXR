"""Serial job queue: one job at a time, replacement, deadlines, fallback.

A newer request for the same person replaces a waiting one (answered
"superseded"). A deadline passed while waiting, or by the time generation
finishes, answers "late" -- or the saved fallback clip when the request
asked for one and a fallback callable is wired in. A run() exception is
answered as an error result, never raised on the worker thread: one bad
request must not kill the queue for every later caller (PHY5 defect).
"""

from __future__ import annotations

import threading
import time


class Job:
    def __init__(self, request: dict, submitted_at: float, deadline_at: float | None):
        self.request = request
        self.submitted_at = submitted_at
        self.deadline_at = deadline_at
        self.event = threading.Event()
        self.result: dict | None = None

    def finish(self, result: dict) -> None:
        self.result = result
        self.event.set()


class JobQueue:
    """Serial worker, one waiting slot per person, deadline-aware."""

    def __init__(self, run, fallback_for=None):
        self._run = run
        self._fallback_for = fallback_for
        self._cond = threading.Condition()
        self._waiting: dict[str, Job] = {}
        self._order: list[str] = []
        self._running: str | None = None
        self._thread = threading.Thread(target=self._loop, daemon=True, name="motion-queue")
        self._thread.start()

    @staticmethod
    def _person_key(request: dict) -> str:
        return str(request.get("person") or "")

    def submit(self, request: dict, deadline_ms: float | None = None) -> Job:
        now = time.monotonic()
        deadline_at = None if deadline_ms is None else now + float(deadline_ms) / 1000.0
        job = Job(request, now, deadline_at)
        key = self._person_key(request)
        with self._cond:
            old = self._waiting.get(key)
            if old is not None:
                old.finish({"ok": False, "status": "superseded", "person": key})
            else:
                self._order.append(key)
            self._waiting[key] = job
            self._cond.notify()
        return job

    def _loop(self) -> None:
        while True:
            with self._cond:
                while not self._order:
                    self._cond.wait()
                key = self._order.pop(0)
                job = self._waiting.pop(key, None)
                if job is None:
                    continue
                self._running = key
            try:
                result = self._execute(job)
            except Exception as exc:  # never let the worker thread die
                result = {"ok": False, "status": "error", "error": str(exc)}
            job.finish(result)
            with self._cond:
                self._running = None

    def _fallback_clip(self, request: dict, live_result: dict):
        if self._fallback_for is None:
            return None
        try:
            return self._fallback_for(request, live_result)
        except Exception:
            return None

    def _execute(self, job: Job) -> dict:
        if job.deadline_at is not None and time.monotonic() > job.deadline_at:
            if job.request.get("fallback"):
                clip = self._fallback_clip(job.request, {})
                if clip is not None:
                    return {**clip, "lateLiveMs": None}
            return {"ok": False, "status": "late", "reason": "deadline passed while waiting"}
        result = self._run(job.request)
        if not isinstance(result, dict):
            result = {"ok": False, "status": "error", "error": "generator returned no result"}
        if result.get("status") == "failed_checks" and job.request.get("fallback"):
            clip = self._fallback_clip(job.request, result)
            if clip is not None:
                return {**clip, "replaced": result.get("reason")}
        if job.deadline_at is not None and time.monotonic() > job.deadline_at:
            if result.get("ok") and job.request.get("fallback"):
                clip = self._fallback_clip(job.request, result)
                if clip is not None:
                    return {**clip, "lateLiveMs": result.get("elapsedMs")}
            return {
                "ok": False,
                "status": "late",
                "reason": "generation finished after the caller deadline",
                "elapsedMs": result.get("elapsedMs"),
            }
        return result

    def state(self) -> dict:
        with self._cond:
            return {"running": self._running, "waiting": list(self._waiting)}
