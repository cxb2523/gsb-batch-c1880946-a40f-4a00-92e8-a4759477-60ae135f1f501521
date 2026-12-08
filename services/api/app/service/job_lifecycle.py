"""Job lifecycle operations: dedup, cancel, retry, listing.

Split from jobs.py (which owns the pipeline execution and record
persistence) to keep both modules under the 300-line cap. Everything here
is a request-thread operation; `run_job` (the worker) lives in jobs.py.
"""

import logging

from app.repo import get_file_metadata, get_json, list_keys, upload_path
from app.service import job_control
from app.service.jobs import (
    ACTIVE_STATUSES,
    JOBS_PREFIX,
    RETRYABLE_STATUSES,
    _moments_key,
    _save,
    _set,
    _transcript_key,
    create_job,
    get_job,
)
from app.types import JobRecord

logger = logging.getLogger(__name__)


class JobStateError(Exception):
    """The requested lifecycle transition is not valid for the job's state."""


def list_jobs() -> list[JobRecord]:
    """Every persisted job record, newest first."""
    out: list[JobRecord] = []
    for obj in list_keys(JOBS_PREFIX):
        if not obj["key"].endswith(".json"):
            continue
        data = get_json(obj["key"])
        if data:
            out.append(JobRecord.model_validate(data))
    out.sort(key=lambda j: j.created_at, reverse=True)
    return out


def get_or_create_job(
    source_key: str,
    source_filename: str,
    source_hash: str,
    clip_count: int,
    aspect: str,
) -> tuple[JobRecord, bool]:
    """Return the active job for this source content, or create a new one.

    The check and the claim happen under one lock, so two concurrent
    submissions of the same video can never both create a job — the second
    gets the first's job id back (one pipeline, one record, one clip set).
    """
    with job_control.lock():
        owner = job_control.hash_owner(source_hash)
        if owner:
            existing = get_job(owner)
            if existing is not None and existing.status in ACTIVE_STATUSES:
                return existing, False
            # Stale claim (worker crashed) — free the slot before re-claiming.
            job_control.release_hash(source_hash, owner)
        existing = _find_active_job_by_hash(source_hash)
        if existing is not None:
            job_control.claim_hash(source_hash, existing.id)
            return existing, False
        job = create_job(
            source_key,
            source_filename,
            clip_count=clip_count,
            aspect=aspect,
            source_hash=source_hash,
        )
        job_control.claim_hash(source_hash, job.id)
        return job, True


def _find_active_job_by_hash(source_hash: str) -> JobRecord | None:
    """Cross-restart fallback: scan persisted records for an active job on
    this source (the in-memory claim map is empty after a process restart)."""
    if not source_hash:
        return None
    for job in list_jobs():
        if job.source_hash == source_hash and job.status in ACTIVE_STATUSES:
            return job
    return None


def ensure_source_object(local_path: str, key: str, content_type: str) -> None:
    """Upload the source to B2 unless the exact key is already stored.

    Source keys are content-addressed (sources/<hash>/<filename>), so a
    re-submission of the same video skips the re-upload entirely."""
    if get_file_metadata(key) is None:
        upload_path(local_path, key, content_type)


def fail_job(job_id: str, error: str) -> None:
    """Mark a job failed from outside the worker (e.g. source upload failed
    before the pipeline could start) and free its source-hash claim."""
    job = get_job(job_id)
    if job is None:
        return
    job.error = error
    _set(job, "failed", job.progress, f"Failed: {error}")
    if job.source_hash:
        job_control.release_hash(job.source_hash, job.id)


def cancel_job(job_id: str) -> JobRecord | None:
    """Request cancellation. Idempotent: a terminal job is returned as-is.

    Sets the token (which terminates any in-flight ffmpeg) and immediately
    persists `cancelled` so a polling client sees the terminal state even
    before the worker thread finishes unwinding."""
    job = get_job(job_id)
    if job is None:
        return None
    if job.status not in ACTIVE_STATUSES:
        return job
    job_control.token_for(job_id).cancel()
    job.status = "cancelled"
    job.message = "Cancelled — stopping processing"
    _save(job)
    logger.info("job %s cancellation requested", job_id)
    return job


def retry_job(job_id: str) -> JobRecord | None:
    """Reset a failed/cancelled job to queued so it can be re-enqueued.

    The pipeline resumes from cached artifacts (transcript, moments, clips
    already uploaded), so progress restarts at the matching floor instead of
    zero. Raises JobStateError when the job is running or not retryable."""
    if job_control.worker_running(job_id):
        raise JobStateError("Job is still running — cancel it before retrying")
    job = get_job(job_id)
    if job is None:
        return None
    if job.status not in RETRYABLE_STATUSES:
        raise JobStateError(f"Only failed or cancelled jobs can be retried (status: {job.status})")
    if job.source_hash:
        with job_control.lock():
            owner = job_control.hash_owner(job.source_hash)
            if owner and owner != job.id:
                raise JobStateError("Another job is already processing this source video")
            job_control.claim_hash(job.source_hash, job.id)
    job.status = "queued"
    job.error = None
    job.progress = _resume_floor(job)
    job.message = "Queued for retry — resuming from saved progress"
    _save(job)
    return job


def _resume_floor(job: JobRecord) -> int:
    """Progress floor for a retry, derived from the artifacts that will be
    reused: cached transcript (25), cached moments (50), rendered clips (65)."""
    if job.clips:
        return 65
    if get_json(_moments_key(job.id)):
        return 50
    if get_json(_transcript_key(job.id)):
        return 25
    return 0
