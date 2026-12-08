"""Job lifecycle control: cancellation tokens + same-source dedup registry.

In-memory by design: the pipeline runs as in-process FastAPI background
tasks, so a module-level registry is the single source of truth for "is a
worker on this job right now" and "which source hash already has an active
pipeline". Durable state (job records, transcripts, moments) lives in B2 —
this module only holds what a request thread must reach synchronously in
the worker thread: the cancel signal and the live ffmpeg process handle.
"""

import subprocess
import threading


class JobCancelled(Exception):
    """Raised inside the pipeline when a cancel request lands."""


class CancelToken:
    """One job's cancellation state: an event plus the live subprocess.

    The worker calls `throw_if_cancelled()` at stage boundaries; `cancel()`
    (from a request thread) sets the event AND terminates the in-flight
    ffmpeg process, so a cancel actually stops ongoing audio/video work
    instead of waiting for the current render to finish on its own.
    """

    def __init__(self) -> None:
        self._event = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def cancel(self) -> None:
        self._event.set()
        with self._lock:
            proc = self._proc
        if proc is not None and proc.poll() is None:
            proc.terminate()

    def throw_if_cancelled(self) -> None:
        if self.cancelled:
            raise JobCancelled()

    def register(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._proc = proc
        # A cancel may have landed in the gap between Popen() and register().
        if self.cancelled and proc.poll() is None:
            proc.terminate()

    def unregister(self, proc: subprocess.Popen) -> None:
        with self._lock:
            if self._proc is proc:
                self._proc = None


# --- Registries. One RLock guards both; service code may hold it across a
# check-then-act sequence (e.g. dedup lookup + claim) without deadlocking,
# because every helper below re-acquires it re-entrantly.

_lock = threading.RLock()
_tokens: dict[str, CancelToken] = {}
_active_by_hash: dict[str, str] = {}


def lock() -> threading.RLock:
    """The registry lock, for service-layer check-then-act sequences."""
    return _lock


def token_for(job_id: str) -> CancelToken:
    """Get (creating if needed) the cancel token for a job."""
    with _lock:
        token = _tokens.get(job_id)
        if token is None:
            token = CancelToken()
            _tokens[job_id] = token
        return token


def worker_running(job_id: str) -> bool:
    """True while a pipeline worker holds a token for this job."""
    with _lock:
        return job_id in _tokens


def release_token(job_id: str) -> None:
    with _lock:
        _tokens.pop(job_id, None)


def hash_owner(source_hash: str) -> str | None:
    """The job id currently claimed as the active pipeline for this source."""
    with _lock:
        return _active_by_hash.get(source_hash)


def claim_hash(source_hash: str, job_id: str) -> None:
    with _lock:
        _active_by_hash[source_hash] = job_id


def release_hash(source_hash: str, job_id: str) -> None:
    """Free the hash slot — but only if this job still owns it (a retry or a
    newer submission may have re-claimed it in the meantime)."""
    with _lock:
        if _active_by_hash.get(source_hash) == job_id:
            del _active_by_hash[source_hash]


def _reset_registries() -> None:
    """Test hook: drop all in-memory lifecycle state."""
    with _lock:
        _tokens.clear()
        _active_by_hash.clear()
