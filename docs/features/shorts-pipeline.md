<!-- last_verified: 2026-12-09 -->
# Feature: Shorts Pipeline

## Purpose
Turn one long source video into several share-ready vertical clips with burned-in
captions: upload → transcribe → score the best moments (LLM) → render → store on B2.

## Used By
- UI: `/upload` page (Generate Shorts form + live job progress), `/clips` library, dashboard stats
- API: `POST /jobs`, `GET /jobs`, `GET /jobs/{job_id}`, `POST /jobs/{job_id}/cancel`, `POST /jobs/{job_id}/retry`, `GET /clips`, `GET /clips/stats`, `GET /clips/{key}/preview`, `GET /clips/{key}/download`
- Job: `run_job()` background task (FastAPI `BackgroundTasks`)

## Core Functions
- `apps/web/src/components/upload/generate-shorts-form.tsx` — pick a video + clip count/aspect, start a job
- `apps/web/src/components/upload/job-progress.tsx` — polls job status, renders the stage/progress, Cancel button while running, Retry button on failed/cancelled, links to clips on completion
- `apps/web/src/components/clips/clip-library.tsx` + `clip-folder.tsx` + `clip-card.tsx` — clips grouped into collapsible per-source-video folders; each card shows a server-generated first-frame poster (falling back to a "Play preview" button) with inline `<video>` preview + download
- `apps/web/src/lib/api-client.ts` — `startJob()`, `getJob()`, `cancelJob()`, `retryJob()`, `getClips()`, `getClipsStats()`, `getClipPreviewUrl()`, `getClipDownloadUrl()`
- `apps/web/src/lib/queries.ts` — `useStartJob()`, `useJob()` (polling), `useCancelJob()`, `useRetryJob()`, `useClips()`, `useClipsStats()`
- `services/api/app/runtime/jobs.py` — `POST /jobs` handler (streams the source to a temp file while hashing it, dedups, enqueues `run_job`), `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel`, `POST /jobs/{id}/retry`
- `services/api/app/runtime/clips.py` — clips library + stats routes
- `services/api/app/service/jobs.py` — `create_job()`, `run_job()` pipeline orchestration, B2-as-datastore status persistence, monotonic `_set()` stage transitions, incremental clip recording, resume-from-cache on retry
- `services/api/app/service/job_lifecycle.py` — `get_or_create_job()` (content-hash dedup), `cancel_job()`, `retry_job()`, `list_jobs()`, `ensure_source_object()`
- `services/api/app/service/job_control.py` — in-process `CancelToken` (event + live ffmpeg handle) and the source-hash claim registry
- `services/api/app/service/clips.py` — `list_clips()`, `get_shorts_stats()`, presigned URL helpers (clips/ prefix only)
- `services/api/app/service/render.py` — cancellable ffmpeg runs (`_run(args, token)` registers the process so a cancel terminates it), `extract_audio()`, `build_srt()`, `render_clip()`, `extract_thumbnail()` (first-frame poster JPG), `probe_duration()` (best-effort source length used to bound moment timestamps); `ffmpeg_bin()` selects a *capable* ffmpeg — the system one only when it has the `subtitles` filter (libass), else the bundled imageio-ffmpeg binary
- `services/api/app/repo/` — `transcribe_audio()` (Whisper model loaded once per process, reused across jobs), `detect_moments()` (Genblaze/OpenAI), B2 `upload_file`/`upload_path`/`get_json`/`put_json`/`download_file`

## Canonical Files
- Job handler pattern: `services/api/app/runtime/jobs.py`
- Pipeline orchestration pattern: `services/api/app/service/jobs.py`
- Frontend job-driven flow: `apps/web/src/components/upload/generate-shorts-form.tsx`

## Inputs
- file: `File` — the source video (multipart form data). Allowed types: `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`. Max 1 GiB.
- clip_count: int (form field, default `0` → falls back to `settings.clips_per_video`, default 3)
- aspect: string (form field, default `""` → falls back to `settings.clip_aspect`, default `9:16`)

## Outputs
- `POST /jobs` → `JobCreateResponse` `{ id, status }` — if the same source content already has an active job, returns THAT job's id instead of creating a new one
- `GET /jobs` → `JobRecord[]` (newest first)
- `GET /jobs/{id}` → `JobRecord` `{ id, status, source_key, source_filename, source_hash, clip_count, aspect, created_at, updated_at, progress, message, moments[], clips[], error }`
  - `status`: `queued | transcribing | detecting | rendering | complete | failed | cancelled`
  - `clips[]`: `ClipResult` `{ key, title, duration_seconds, size_bytes }`
- `POST /jobs/{id}/cancel` → `JobRecord` (idempotent; terminal jobs returned unchanged)
- `POST /jobs/{id}/retry` → `JobRecord` (409 unless the job is `failed`/`cancelled` and no other job is active on the same source)
- `GET /clips` → `ClipItem[]` `{ key, filename, job_id, size_bytes, size_human, uploaded_at, thumbnail_url, source_filename, job_created_at }` (most recent first; `thumbnail_url` is a presigned poster URL or `null`; `source_filename`/`job_created_at` come from the job record and label the clip's folder)
- `GET /clips/stats` → `ClipsStats` `{ videos_processed, clips_generated, total_clip_seconds, storage_bytes, storage_human }`
- `GET /clips/{key}/preview` → `{ url }` (inline/streamable presigned URL for `<video>`)
- `GET /clips/{key}/download` → `{ url }` (attachment presigned URL)
- Side effects (all on B2, the sole datastore):
  - source at `sources/<sha256-12>/<filename>` (content-addressed: re-submitting the same video reuses the stored object)
  - job record at `jobs/<id>.json` (rewritten after each stage transition)
  - transcript at `transcripts/<id>.json`, moments at `moments/<id>.json`
  - rendered clips at `clips/<id>/clip_N.mp4`, caption tracks at `captions/<id>/clip_N.srt`
  - first-frame poster JPGs at `thumbnails/<id>/clip_N.jpg` (one per clip; a future clip/job deletion must remove this prefix alongside `clips/<id>/`)

## Flow
- User drops a video and picks clip count + aspect on `/upload`, then clicks Generate shorts
- Client `startJob()` POSTs multipart `file` + `clip_count` + `aspect` to `/jobs` (XHR, upload progress)
- API validates content type (415 if unsupported) and size (413 if > 1 GiB), rejects empty files (400)
- API streams the upload to a temp file while computing its SHA-256 (a 1 GiB source is never held in memory), then dedups: if an active job exists for the same content hash — checked under one lock, so concurrent identical submissions converge to one job — it returns that job and skips the source upload entirely. Otherwise it stores the source under `sources/<hash>/`, creates the job record (`queued`), enqueues `run_job` as a background task, returns `{ id, status }`
- `useJob(id)` polls `GET /jobs/{id}` every 2s; UI shows the stage label + `progress`
- `run_job` pipeline: download source → extract audio → transcribe (Whisper, `transcribing`, 10–25%) → detect best moments via LLM (`detecting`, 50%) → render each clip with burned-in captions, extract its first-frame poster, and upload both to `clips/<id>/` + `thumbnails/<id>/` (`rendering`, 65–95%) → mark `complete` (100%). Progress never decreases within a run (`_set` clamps), and each clip is appended to the job record as it uploads so the record always matches B2 — even mid-failure
- Cancel: `POST /jobs/{id}/cancel` sets the job's `CancelToken`, which terminates the in-flight ffmpeg process and aborts the pipeline at the next stage boundary; the record is persisted as `cancelled` immediately. Partial clips already uploaded stay in the record and in B2
- Retry: `POST /jobs/{id}/retry` resets a `failed`/`cancelled` job to `queued` and re-enqueues it. The pipeline reuses the persisted transcript (`transcripts/<id>.json`) and moment selection (`moments/<id>.json`) and resumes rendering at the first moment with no uploaded clip — progress restarts at the matching floor (25/50/65), not zero
- Every `run_job` outcome (complete/failed/cancelled) removes the per-job temp dir in a `finally`; the Whisper model is loaded once per process and reused across jobs
- Zero-clip guards (a job must never `complete` with no clips): if transcription returns no speech segments, the job fails immediately with a "No speech detected" message; moment detection runs through `_detect_moments_with_retry()`, which bounds moments to the probed source duration and, when the strict first pass returns nothing, retries `detect_moments(relaxed=True)` once with a looser brief — if that still yields nothing the job fails with a "no clip-worthy moments" message
- On completion, `useJob` stops polling (terminal status), the progress card links to `/clips`
- `/clips` lists rendered clips via `GET /clips`, grouped into one collapsible folder per source video (labeled with the source filename + date + clip count); each card shows its poster up front and lazily fetches a streamable preview URL for inline playback plus a separate attachment URL for download
- The dashboard `useClipsStats()` shows videos processed, clips generated, total clip length, and storage used

## Edge Cases
- Unsupported source type → API returns 415
- Source video > 1 GiB → API returns 413 (client also rejects with a toast before upload)
- Empty file → API returns 400
- Job id not found → `GET /jobs/{id}` returns 404; UI shows an error card
- Pipeline step throws (transcription/detection/render failure) → job persisted as `failed` with `error` set; UI shows the error message, polling stops. Clips uploaded before the failure remain in the record (and in B2)
- Same video submitted twice (sequentially while active, or concurrently) → same job id returned; one pipeline, one job record, one clip set
- Cancel a queued job before its worker starts → the worker sees the cancelled token on entry and exits without doing any work
- Retry while the job is still running, or while another job is active on the same source → 409
- Retry of a `complete` or active job → 409 (`JobStateError`)
- No speech in the source (silent / music-only, or non-English audio against the default English `base.en` model) → transcription returns no segments → job `failed` with a "No speech detected…" message; it never silently `complete`s with zero clips
- LLM returns no usable moments → `run_job` retries `detect_moments` once with a relaxed brief (wider 10–90s band, sentence boundaries optional, "return at least one moment"); if it still returns nothing → job `failed` with a "no clip-worthy moments…" message. The configured clip count is a *target* sent to the model, not a guarantee — but the pipeline guarantees at least one clip or an explanatory failure
- Moment timestamps out of range → moments are bounded to the source duration (best-effort `render.probe_duration`, skipped when system `ffprobe` is absent): a moment starting at/after the end is dropped, an overshooting `end` is clamped to the duration, and a resulting span under 1s (`_MIN_CLIP_SECONDS`) is dropped
- System ffmpeg present but built without libass (no `subtitles` filter, e.g. the slim Homebrew default) → `ffmpeg_bin()` skips it and uses the bundled imageio-ffmpeg binary so captions still burn in; `pnpm doctor` warns about the slim system build
- Clip key outside the `clips/` prefix or containing path-traversal → preview/download return 400 (`ClipKeyError`)
- Clip rendered before posters existed (or whose poster JPG is missing) → `thumbnail_url` is `null` and the card falls back to the "Play preview" button
- Poster extraction fails during a job (`extract_thumbnail` raises) → logged as a warning and swallowed; the clip and the job still complete normally
- Poster presigned URL expires while the page is open → the `<img>` `onError` handler swaps the card back to the "Play preview" button
- No clips yet → `/clips` shows an EmptyState with a "Generate shorts" call to action

## UX States
- Empty: `/clips` EmptyState; dashboard stats render zeros
- Loading: upload progress bar during source upload; per-card skeletons in the clips grid; polling spinner on the job card
- Running: stage label (Transcribing / Scoring moments / Rendering) + percentage progress bar + Cancel button
- Error: job-failed card with the backend error message and a Retry button; toast on start/preview/download failures
- Cancelled: cancelled card with a Retry button (resume); partial clips remain visible in `/clips`
- Complete: green check, "View N clips" link to `/clips`

## Verification
- Test files: `services/api/tests/` (backend job/clip routes + `tests/test_structure.py` for boundaries)
- Required cases: start job happy path, unsupported type rejected, oversized/empty rejected, job-not-found 404, clip key validation, clips list + stats, empty transcript → job failed, zero moments after relaxed retry → job failed, zero moments recovered by relaxed retry → job complete, moment timestamps bounded to source duration
- Lifecycle cases (`tests/test_job_lifecycle.py`): duplicate submission dedups to the active job (in-memory and after simulated restart), new job allowed after completion, cancel before/during the run (partial clips kept, record matches storage), cancel terminates a live subprocess, cancel is idempotent on terminal jobs, retry resumes from cached transcript/moments/clips without re-running them, retry rejects non-retryable states and active-source conflicts, progress never decreases, temp dir removed on success/failure/cancel
- Quick verify command: `pnpm test:api`
- Full verify command: `pnpm lint && pnpm build && pnpm lint:api && pnpm test:api && pnpm check:structure`
- Pass criteria: lint clean, Next build/type-check succeeds, all pytest tests green, no ruff violations

## Related Docs
- [README.md](../../README.md)
- [ARCHITECTURE.md](../../ARCHITECTURE.md)
- [File Upload](file-upload.md)
- [App Workflows](../app-workflows.md)
