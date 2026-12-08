<!-- last_verified: 2026-12-09 -->
# Reliability

Reliability expectations and practices for this project.

## Health Checks

- `GET /health` verifies B2 connectivity and returns `healthy` or `degraded`
- Health endpoint is always available, even when B2 is down

## Error Handling

- HTTP handlers return structured error responses with appropriate status codes
- External service failures (B2) are caught and surfaced as 500/503 responses
- No unhandled exceptions leak stack traces to clients
- Shorts pipeline outcome contract: a job never reports `complete` with zero clips. An empty transcript (no speech) and an empty moment result both fail the job with an actionable `error` message instead of silently "succeeding". The pipeline makes one relaxed retry of moment detection before giving up, and bounds moment timestamps to the source duration so model hallucinations can't slip through to the renderer (see [Shorts Pipeline](features/shorts-pipeline.md) edge cases).

## Job Lifecycle (shorts pipeline)

- **One active pipeline per source video.** Submissions are deduplicated by the SHA-256 of the source bytes: a repeated or concurrent submission of identical content returns the already-active job instead of starting a second pipeline. The dedup claim is held in-process and cross-checked against persisted job records (so it survives restarts), and released when the job reaches a terminal state.
- **Cancellation is real.** `POST /jobs/{id}/cancel` sets a token that both aborts the pipeline at the next stage boundary AND terminates the in-flight ffmpeg process — a cancel never waits for the current render to finish. The `cancelled` status is persisted immediately so polling clients converge.
- **Record/storage consistency.** Clips are appended to the job record as they are uploaded, so a failed or cancelled job's record matches exactly what exists under `clips/<id>/` in B2.
- **Retry resumes, never restarts.** `POST /jobs/{id}/retry` (failed/cancelled jobs only) reuses the persisted transcript (`transcripts/<id>.json`), moment selection (`moments/<id>.json`), and already-uploaded clips; progress restarts at the matching floor (25/50/65) rather than zero.
- **Progress is monotonic.** Stage transitions clamp `progress` to never decrease within a run, and each percentage maps to a real pipeline stage.
- **Temp resources always freed.** The per-job temp directory is removed in a `finally` on every outcome (success, failure, cancel); source uploads are spooled to a temp file that is always deleted, never held in memory.
- **Resource use is flat across jobs.** The Whisper model is loaded once and reused; ffmpeg runs are subprocesses that exit with each render; temp dirs are per-job and cleaned — processing N videos does not accumulate memory or temp disk linearly.

## Logging

- Structured JSON logging via Python stdlib
- Every request gets a `request_id` for tracing
- Log levels: ERROR for failures, WARNING for degraded state, INFO for requests

## Observability

- Request timing middleware logs duration for every request
- `/metrics` endpoint exposes basic Prometheus-format counters
- Upload success/failure counts tracked

## Graceful Degradation

- File listing returns empty list (not error) when B2 has no objects
- Metadata extraction failures don't block upload (return partial metadata)
- Frontend shows skeleton states while loading, error states on failure

## Deployment

- Railway health checks on `/health`
- Zero-downtime deploys via rolling updates
- Environment-specific configuration via env vars (no config files in prod)
