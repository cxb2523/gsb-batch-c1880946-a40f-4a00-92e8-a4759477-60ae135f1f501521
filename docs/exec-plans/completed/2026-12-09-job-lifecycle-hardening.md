# Plan: Job Lifecycle Hardening (shorts pipeline)

## Scope
- One active pipeline per source video (dedup by source-content SHA-256).
- Real cancellation: stop in-flight ffmpeg, persist `cancelled`, keep partial
  clips consistent between the job record and B2.
- Retry that resumes from cached transcript/moments/already-uploaded clips.
- Monotonic progress mapped to real stages; stats consistent with storage.
- Temp dirs cleaned on every outcome; flat memory/temp-disk across jobs.

## Steps
1. Add `cancelled` status + `source_hash` to job types (API + shared TS).
2. Add `service/job_control.py`: CancelToken (event + live ffmpeg handle) and
   the source-hash claim registry.
3. Make `service/render.py` ffmpeg runs cancellable via the token.
4. Split lifecycle ops into `service/job_lifecycle.py` (dedup, cancel, retry,
   list); keep pipeline execution in `service/jobs.py` with incremental clip
   recording, resume-from-cache, and monotonic `_set`.
5. Runtime: stream uploads to a temp file while hashing; add `GET /jobs`,
   `POST /jobs/{id}/cancel`, `POST /jobs/{id}/retry`.
6. Cache the Whisper model across jobs (`repo/transcribe.py`).
7. Frontend: cancel/retry API client + hooks + job card buttons.
8. Tests: `tests/test_job_lifecycle.py`; update render/structure tests.
9. Docs: shorts-pipeline feature doc + RELIABILITY.md.

## Verification
- `pytest` (incl. new lifecycle tests), `ruff`, structural boundary tests.
- Live drive against a stubbed-B2 server: create/poll, concurrent duplicate
  submit, cancel mid-render, cancel with partial clips, retry-resume,
  injected failure + retry, memory/temp sampling across consecutive jobs.
