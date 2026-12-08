"""Job routes: start a shorts job (upload source + enqueue), poll status,
cancel, retry, and list jobs."""

import hashlib
import logging
import os
import tempfile

from fastapi import APIRouter, BackgroundTasks, Form, HTTPException, UploadFile

from app.config import settings
from app.service.job_lifecycle import (
    JobStateError,
    cancel_job,
    ensure_source_object,
    fail_job,
    get_or_create_job,
    list_jobs,
    retry_job,
)
from app.service.jobs import SOURCES_PREFIX, get_job, run_job
from app.service.upload import sanitize_filename
from app.types import JobCreateResponse, JobRecord

logger = logging.getLogger(__name__)

router = APIRouter()

# Long videos are larger than the generic upload cap — allow up to 1 GiB here.
MAX_SOURCE_BYTES = 1024 * 1024 * 1024
ALLOWED_SOURCE_TYPES = {"video/mp4", "video/quicktime", "video/webm", "video/x-matroska"}


async def _spool_upload(file: UploadFile) -> tuple[str, str, int]:
    """Stream the upload to a temp file while hashing it.

    Returns (tmp_path, sha256_hex, total_bytes). Never holds the source in
    memory — a 1 GiB video would otherwise be resident per in-flight request.
    The caller must delete the temp file.
    """
    hasher = hashlib.sha256()
    total = 0
    fd, tmp_path = tempfile.mkstemp(prefix="shorts-upload-")
    try:
        with os.fdopen(fd, "wb") as tmp:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_SOURCE_BYTES:
                    raise HTTPException(status_code=413, detail="Source video too large")
                hasher.update(chunk)
                tmp.write(chunk)
    except BaseException:
        os.unlink(tmp_path)
        raise
    return tmp_path, hasher.hexdigest(), total


@router.post("/jobs", response_model=JobCreateResponse)
async def start_job(
    background: BackgroundTasks,
    file: UploadFile,
    clip_count: int = Form(default=0),
    aspect: str = Form(default=""),
):
    content_type = file.content_type or "application/octet-stream"
    if content_type not in ALLOWED_SOURCE_TYPES:
        raise HTTPException(
            status_code=415,
            detail=f"Unsupported source type '{content_type}'. Upload a video.",
        )

    tmp_path, source_hash, total = await _spool_upload(file)
    try:
        if total == 0:
            raise HTTPException(status_code=400, detail="Empty file")

        safe_name = sanitize_filename(file.filename or "source.mp4")
        # Content-addressed source key: re-submitting the same video maps to
        # the same object, so duplicates never double-store the source.
        source_key = f"{SOURCES_PREFIX}{source_hash[:12]}/{safe_name}"

        # One active pipeline per source video: a concurrent or repeated
        # submission of identical content gets the existing job back.
        job, created = get_or_create_job(
            source_key=source_key,
            source_filename=safe_name,
            source_hash=source_hash,
            clip_count=clip_count or settings.clips_per_video,
            aspect=aspect or settings.clip_aspect,
        )
        if not created:
            logger.info("job %s already active for source=%s — reusing it", job.id, source_key)
            return JobCreateResponse(id=job.id, status=job.status)

        try:
            ensure_source_object(tmp_path, source_key, content_type)
        except Exception as exc:
            fail_job(job.id, f"Source upload failed: {exc}")
            raise HTTPException(status_code=502, detail=f"Source upload failed: {exc}") from exc
        background.add_task(run_job, job.id)
        logger.info("job %s started for source=%s", job.id, source_key)
        return JobCreateResponse(id=job.id, status=job.status)
    finally:
        os.unlink(tmp_path)


@router.get("/jobs", response_model=list[JobRecord])
async def list_jobs_endpoint():
    return list_jobs()


@router.get("/jobs/{job_id}", response_model=JobRecord)
async def job_status(job_id: str):
    job = get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/jobs/{job_id}/cancel", response_model=JobRecord)
async def cancel_job_endpoint(job_id: str):
    """Cancel a running job: stops in-flight ffmpeg work, keeps partial clips."""
    job = cancel_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/jobs/{job_id}/retry", response_model=JobRecord)
async def retry_job_endpoint(job_id: str, background: BackgroundTasks):
    """Re-enqueue a failed/cancelled job, resuming from cached artifacts."""
    try:
        job = retry_job(job_id)
    except JobStateError as e:
        raise HTTPException(status_code=409, detail=str(e)) from None
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    background.add_task(run_job, job.id)
    return job
