"""Job orchestration — the shorts pipeline, run as a FastAPI BackgroundTask.

B2 is the sole datastore: every job's status lives as jobs/<id>.json. The UI
polls GET /jobs/{id}. Steps: download source -> extract audio -> transcribe
(repo) -> detect moments (repo, Genblaze/OpenAI) -> render clips (render) ->
upload clips + captions, persisting status after each transition.

Lifecycle guarantees (request-side operations live in job_lifecycle.py):
- One active pipeline per source video (dedup by content SHA-256).
- Cancel/failure stop in-flight ffmpeg work and always clean the temp dir.
- Partial results stay consistent: clips are appended to the job record as
  they are uploaded, so the record never claims less (or more) than B2 holds.
- Retry resumes from cached transcript/moments/already-uploaded clips
  instead of re-running the whole pipeline.
- Progress is monotonic within a run (clamped in `_set`).
"""

import logging
import os
import tempfile
import uuid
from datetime import UTC, datetime

from app.config import settings
from app.repo import (
    detect_moments,
    download_file,
    get_json,
    put_json,
    transcribe_audio,
    upload_path,
)
from app.service import job_control, render
from app.service.job_control import JobCancelled
from app.types import ClipResult, JobRecord, Moment

logger = logging.getLogger(__name__)

# B2 prefixes owned by this app.
SOURCES_PREFIX = "sources/"
CLIPS_PREFIX = "clips/"
CAPTIONS_PREFIX = "captions/"
THUMBNAILS_PREFIX = "thumbnails/"
JOBS_PREFIX = "jobs/"
TRANSCRIPTS_PREFIX = "transcripts/"
MOMENTS_PREFIX = "moments/"

# Statuses in which a job still owns its source's single active pipeline.
ACTIVE_STATUSES = frozenset({"queued", "transcribing", "detecting", "rendering"})
# Only these can be retried — a running job must be cancelled first, and a
# completed one has nothing to resume.
RETRYABLE_STATUSES = frozenset({"failed", "cancelled"})


def _job_key(job_id: str) -> str:
    return f"{JOBS_PREFIX}{job_id}.json"


def _transcript_key(job_id: str) -> str:
    return f"{TRANSCRIPTS_PREFIX}{job_id}.json"


def _moments_key(job_id: str) -> str:
    return f"{MOMENTS_PREFIX}{job_id}.json"


def _now() -> datetime:
    return datetime.now(UTC)


def _save(job: JobRecord) -> None:
    job.updated_at = _now()
    put_json(_job_key(job.id), job.model_dump(mode="json"))


def get_job(job_id: str) -> JobRecord | None:
    data = get_json(_job_key(job_id))
    return JobRecord.model_validate(data) if data else None


def create_job(
    source_key: str,
    source_filename: str,
    clip_count: int | None = None,
    aspect: str | None = None,
    source_hash: str = "",
) -> JobRecord:
    now = _now()
    job = JobRecord(
        id=uuid.uuid4().hex[:12],
        status="queued",
        source_key=source_key,
        source_filename=source_filename,
        source_hash=source_hash,
        clip_count=clip_count or settings.clips_per_video,
        aspect=aspect or settings.clip_aspect,
        created_at=now,
        updated_at=now,
        message="Queued for processing",
    )
    _save(job)
    return job


def _set(
    job: JobRecord,
    status,
    progress: int,
    message: str,
    token: job_control.CancelToken | None = None,
) -> None:
    """Persist a stage transition. Progress never decreases within a run, and
    a pending cancel aborts the save of any non-terminal status so a stale
    worker can't overwrite the `cancelled` record."""
    if token is not None and status in ACTIVE_STATUSES:
        token.throw_if_cancelled()
    job.status = status
    job.progress = max(job.progress, min(100, progress))
    job.message = message
    _save(job)
    logger.info("job %s -> %s (%d%%) %s", job.id, status, job.progress, message)


def run_job(job_id: str) -> None:
    """Execute the full pipeline. Safe to hand to BackgroundTasks.add_task."""
    job = get_job(job_id)
    if job is None:
        logger.error("run_job: job %s not found", job_id)
        return

    token = job_control.token_for(job_id)
    workdir = tempfile.mkdtemp(prefix=f"shorts-{job_id}-")
    try:
        token.throw_if_cancelled()
        src_path = os.path.join(workdir, job.source_filename or "source.mp4")
        _set(job, "transcribing", 10, "Downloading source from B2", token)
        download_file(job.source_key, src_path)
        token.throw_if_cancelled()

        segments = _cached_segments(job_id)
        if segments is None:
            wav_path = os.path.join(workdir, "audio.wav")
            render.extract_audio(src_path, wav_path, token=token)
            _set(job, "transcribing", 25, "Transcribing audio (Whisper)", token)
            segments = transcribe_audio(wav_path)
            put_json(_transcript_key(job_id), {"segments": segments})
        else:
            _set(job, "transcribing", 25, "Reusing saved transcript", token)
        if not segments:
            raise RuntimeError(
                "No speech detected in this video — there's nothing to turn into "
                "shorts. Check that it has a spoken audio track in the expected "
                "language (the default transcription model is base.en / English)."
            )
        token.throw_if_cancelled()

        raw_moments = _cached_moments(job_id)
        if raw_moments is None:
            _set(job, "detecting", 50, "Finding the best moments (AI)", token)
            raw_moments = _detect_moments_with_retry(segments, job, src_path)
            put_json(_moments_key(job_id), {"moments": raw_moments})
        else:
            _set(job, "detecting", 50, "Reusing saved moment selection", token)
        job.moments = [Moment(**m) for m in raw_moments]
        _save(job)
        token.throw_if_cancelled()

        _set(job, "rendering", 65, f"Rendering {len(job.moments)} clips", token)
        _render_and_upload(job, src_path, workdir, token)

        _set(job, "complete", 100, f"Done — {len(job.clips)} clips ready")
    except JobCancelled:
        logger.info("job %s cancelled", job_id)
        job.error = None
        _set(job, "cancelled", job.progress, "Cancelled — partial results kept")
    except Exception as exc:
        logger.exception("job %s failed", job_id)
        job.error = str(exc)
        _set(job, "failed", job.progress, f"Failed: {exc}")
    finally:
        _cleanup_dir(workdir)
        job_control.release_token(job_id)
        if job.source_hash:
            job_control.release_hash(job.source_hash, job_id)


def _cached_segments(job_id: str) -> list[dict] | None:
    data = get_json(_transcript_key(job_id))
    return data.get("segments") if data else None


def _cached_moments(job_id: str) -> list[dict] | None:
    data = get_json(_moments_key(job_id))
    return data.get("moments") if data else None


def _detect_moments_with_retry(segments: list[dict], job: JobRecord, src_path: str) -> list[dict]:
    """Pick moments, with one relaxed retry, and never return an empty list.

    The transcript has speech (the caller already guarded the empty case), so a
    zero-moment result means the model was too strict — we retry once with a
    looser brief. If even that yields nothing, raise so the job fails with an
    actionable reason instead of silently "completing" with no clips. Moments
    are bounded to the source duration (best-effort; None when ffprobe absent).
    """
    duration = render.probe_duration(src_path)
    moments = detect_moments(segments, job.clip_count, max_end=duration)
    if not moments:
        logger.warning(
            "job %s: strict pass found no moments; retrying with relaxed brief",
            job.id,
        )
        moments = detect_moments(segments, job.clip_count, relaxed=True, max_end=duration)
    if not moments:
        raise RuntimeError(
            "The AI found no clip-worthy moments in this video. Try a longer "
            "video, or one with clearer, more self-contained spoken segments."
        )
    return moments


def _render_and_upload(
    job: JobRecord, src_path: str, workdir: str, token: job_control.CancelToken
) -> None:
    """Render each moment and upload it, recording clips incrementally.

    Each clip is appended to the job record right after its upload, so the
    record and B2 stay in the same state even if a later clip fails or the
    job is cancelled mid-render. A retry resumes at the first moment that
    has no uploaded clip yet."""
    total = len(job.moments) or 1
    for i in range(len(job.clips), len(job.moments)):
        token.throw_if_cancelled()
        moment = job.moments[i]
        duration = moment.end - moment.start
        srt_path = None
        if moment.caption_lines:
            srt_path = os.path.join(workdir, f"clip_{i}.srt")
            with open(srt_path, "w", encoding="utf-8") as f:
                f.write(render.build_srt(moment.caption_lines, duration))

        out_path = os.path.join(workdir, f"clip_{i}.mp4")
        render.render_clip(
            src_path,
            render.ClipSpec(moment.start, moment.end, out_path, srt_path),
            job.aspect,
            token=token,
        )
        clip_key = f"{CLIPS_PREFIX}{job.id}/clip_{i}.mp4"
        upload_path(out_path, clip_key, "video/mp4")
        _make_thumbnail(job.id, i, out_path, workdir)
        if srt_path:
            cap_key = f"{CAPTIONS_PREFIX}{job.id}/clip_{i}.srt"
            upload_path(srt_path, cap_key, "text/plain")
        job.clips.append(
            ClipResult(
                key=clip_key,
                title=moment.title,
                duration_seconds=round(duration, 2),
                size_bytes=os.path.getsize(out_path),
            )
        )
        job.progress = max(job.progress, 65 + int(30 * (i + 1) / total))
        _save(job)


def _make_thumbnail(job_id: str, i: int, clip_path: str, workdir: str) -> None:
    """Extract + upload a first-frame poster for one clip. Non-fatal: a failure
    here is logged and swallowed so the clip (and the job) still ship."""
    try:
        thumb_path = os.path.join(workdir, f"clip_{i}.jpg")
        render.extract_thumbnail(clip_path, thumb_path)
        thumb_key = f"{THUMBNAILS_PREFIX}{job_id}/clip_{i}.jpg"
        upload_path(thumb_path, thumb_key, "image/jpeg")
    except Exception as exc:  # poster is best-effort — never fail the job over it
        logger.warning("thumbnail failed for clip %d of job %s: %s", i, job_id, exc)


def _cleanup_dir(path: str) -> None:
    import shutil

    shutil.rmtree(path, ignore_errors=True)
