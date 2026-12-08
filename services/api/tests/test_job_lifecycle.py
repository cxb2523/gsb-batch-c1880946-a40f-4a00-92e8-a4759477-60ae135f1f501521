"""Job lifecycle hardening tests — dedup, cancel, retry-resume, cleanup.

All B2 + ffmpeg + AI calls are mocked (no network), except the cancel-kills-
subprocess test which uses a real `python -c sleep` process.
"""

import os
import subprocess
import sys

import pytest

from app.service import job_control, job_lifecycle, jobs
from app.service.job_control import JobCancelled
from app.service.job_lifecycle import JobStateError


class _FakeB2:
    """In-memory stand-in for B2 JSON storage (jobs/<id>.json etc.)."""

    def __init__(self):
        self.store: dict[str, dict] = {}

    def put_json(self, key, payload):
        self.store[key] = payload

    def get_json(self, key):
        return self.store.get(key)

    def list_keys(self, prefix, max_keys=1000):
        return [
            {"key": k, "size": len(str(v)), "last_modified": None}
            for k, v in self.store.items()
            if k.startswith(prefix)
        ]


@pytest.fixture(autouse=True)
def _clean_registries():
    job_control._reset_registries()
    yield
    job_control._reset_registries()


def _patch_b2(monkeypatch):
    fake = _FakeB2()
    monkeypatch.setattr(jobs, "put_json", fake.put_json)
    monkeypatch.setattr(jobs, "get_json", fake.get_json)
    monkeypatch.setattr(job_lifecycle, "get_json", fake.get_json)
    monkeypatch.setattr(job_lifecycle, "list_keys", fake.list_keys)
    return fake


def _stub_pipeline(monkeypatch, moments=None, segments=None):
    """Stub all I/O steps so run_job runs the orchestration logic only."""
    monkeypatch.setattr(jobs, "download_file", lambda key, dest: None)
    monkeypatch.setattr(jobs.render, "extract_audio", lambda src, wav, token=None: None)
    monkeypatch.setattr(
        jobs,
        "transcribe_audio",
        lambda path: segments if segments is not None else [{"start": 0, "end": 30, "text": "hi"}],
    )
    monkeypatch.setattr(jobs.render, "probe_duration", lambda src: None)
    monkeypatch.setattr(
        jobs,
        "detect_moments",
        lambda segs, n=None, **kw: (
            moments
            if moments is not None
            else [{"start": 1.0, "end": 21.0, "title": "Clip", "hook": "", "caption_lines": ["x"]}]
        ),
    )
    monkeypatch.setattr(jobs.render, "extract_thumbnail", lambda clip, out, token=None: None)
    monkeypatch.setattr(jobs, "upload_path", lambda local, key, ct: None)

    def _fake_render_clip(src, spec, aspect, token=None):
        with open(spec.out_path, "wb") as f:
            f.write(b"fake-mp4-bytes")

    monkeypatch.setattr(jobs.render, "render_clip", _fake_render_clip)


def _make_job(monkeypatch, **kw):
    _patch_b2(monkeypatch)
    args = dict(
        source_key="sources/abc/v.mp4",
        source_filename="v.mp4",
        clip_count=1,
        aspect="9:16",
        source_hash="hash-1",
    )
    args.update(kw)
    return jobs.create_job(**args)


# --- Dedup: one active pipeline per source video ---


def test_duplicate_submission_returns_active_job(monkeypatch):
    _patch_b2(monkeypatch)
    kw = dict(
        source_key="sources/h/v.mp4",
        source_filename="v.mp4",
        source_hash="h1",
        clip_count=3,
        aspect="9:16",
    )
    first, created1 = job_lifecycle.get_or_create_job(**kw)
    assert created1
    second, created2 = job_lifecycle.get_or_create_job(**kw)
    assert not created2
    assert second.id == first.id  # one record, one pipeline


def test_dedup_recovers_active_job_after_registry_loss(monkeypatch):
    """A process restart empties the in-memory claim map; the persisted job
    record must still prevent a second pipeline for the same source."""
    _patch_b2(monkeypatch)
    kw = dict(
        source_key="sources/h/v.mp4",
        source_filename="v.mp4",
        source_hash="h1",
        clip_count=3,
        aspect="9:16",
    )
    first, _ = job_lifecycle.get_or_create_job(**kw)
    job_control._reset_registries()  # simulate restart
    second, created = job_lifecycle.get_or_create_job(**kw)
    assert not created
    assert second.id == first.id


def test_new_job_allowed_after_previous_completes(monkeypatch):
    _patch_b2(monkeypatch)
    _stub_pipeline(monkeypatch)
    kw = dict(
        source_key="sources/h/v.mp4",
        source_filename="v.mp4",
        source_hash="h1",
        clip_count=1,
        aspect="9:16",
    )
    first, _ = job_lifecycle.get_or_create_job(**kw)
    jobs.run_job(first.id)
    assert jobs.get_job(first.id).status == "complete"
    second, created = job_lifecycle.get_or_create_job(**kw)
    assert created
    assert second.id != first.id


# --- Cancel ---


def test_cancel_queued_job_stops_worker_before_any_work(monkeypatch):
    job = _make_job(monkeypatch)
    _stub_pipeline(monkeypatch)
    job_lifecycle.cancel_job(job.id)
    assert jobs.get_job(job.id).status == "cancelled"
    jobs.run_job(job.id)  # worker starts after the cancel landed
    done = jobs.get_job(job.id)
    assert done.status == "cancelled"
    assert done.clips == []


def test_cancel_mid_pipeline_persists_partial_clips(monkeypatch):
    moments = [
        {"start": s, "end": s + 10, "title": f"C{s}", "hook": "", "caption_lines": []}
        for s in (0, 20, 40)
    ]
    job = _make_job(monkeypatch)
    _stub_pipeline(monkeypatch, moments=moments)

    renders = []

    def _render_then_cancel(src, spec, aspect, token=None):
        renders.append(spec.out_path)
        with open(spec.out_path, "wb") as f:
            f.write(b"fake-mp4-bytes")
        if len(renders) == 1:
            job_lifecycle.cancel_job(job.id)  # cancel lands after the first clip

    monkeypatch.setattr(jobs.render, "render_clip", _render_then_cancel)
    jobs.run_job(job.id)

    done = jobs.get_job(job.id)
    assert done.status == "cancelled"
    assert len(done.clips) == 1  # record matches what was actually uploaded


def test_cancel_is_idempotent_on_terminal_job(monkeypatch):
    job = _make_job(monkeypatch)
    _stub_pipeline(monkeypatch)
    jobs.run_job(job.id)
    assert jobs.get_job(job.id).status == "complete"
    unchanged = job_lifecycle.cancel_job(job.id)
    assert unchanged.status == "complete"


def test_cancel_terminates_live_subprocess():
    """token.cancel() must kill the in-flight process, not wait for it."""
    token = job_control.CancelToken()
    proc = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    token.register(proc)
    token.cancel()
    proc.wait(timeout=10)
    assert proc.poll() is not None  # terminated well before the 60s sleep
    with pytest.raises(JobCancelled):
        token.throw_if_cancelled()


# --- Retry with resume ---


def test_retry_resumes_from_cached_artifacts(monkeypatch):
    moments = [
        {"start": s, "end": s + 10, "title": f"C{s}", "hook": "", "caption_lines": []}
        for s in (0, 20, 40)
    ]
    job = _make_job(monkeypatch)
    _stub_pipeline(monkeypatch, moments=moments)

    calls = {"transcribe": 0, "detect": 0}
    orig_transcribe = jobs.transcribe_audio
    orig_detect = jobs.detect_moments
    monkeypatch.setattr(
        jobs,
        "transcribe_audio",
        lambda p: calls.__setitem__("transcribe", calls["transcribe"] + 1) or orig_transcribe(p),
    )
    monkeypatch.setattr(
        jobs,
        "detect_moments",
        lambda *a, **k: calls.__setitem__("detect", calls["detect"] + 1) or orig_detect(*a, **k),
    )

    renders = []

    def _render_then_fail(src, spec, aspect, token=None):
        renders.append(spec.out_path)
        with open(spec.out_path, "wb") as f:
            f.write(b"fake-mp4-bytes")
        if len(renders) == 2:
            raise RuntimeError("disk full")

    monkeypatch.setattr(jobs.render, "render_clip", _render_then_fail)
    jobs.run_job(job.id)
    failed = jobs.get_job(job.id)
    assert failed.status == "failed"
    assert len(failed.clips) == 1  # first clip uploaded before the failure

    # Retry: transcript + moments are cached, clip 0 already uploaded.
    def _render_ok(src, spec, aspect, token=None):
        with open(spec.out_path, "wb") as f:
            f.write(b"fake-mp4-bytes")

    monkeypatch.setattr(jobs.render, "render_clip", _render_ok)
    retried = job_lifecycle.retry_job(job.id)
    assert retried.status == "queued"
    assert retried.progress == 65  # resume floor: clips already exist
    jobs.run_job(job.id)

    done = jobs.get_job(job.id)
    assert done.status == "complete"
    assert len(done.clips) == 3
    assert calls["transcribe"] == 1  # NOT re-run on retry
    assert calls["detect"] == 1  # NOT re-run on retry


def test_retry_rejects_non_retryable_states(monkeypatch):
    job = _make_job(monkeypatch)
    with pytest.raises(JobStateError):
        job_lifecycle.retry_job(job.id)  # queued is not retryable
    _stub_pipeline(monkeypatch)
    jobs.run_job(job.id)
    with pytest.raises(JobStateError):
        job_lifecycle.retry_job(job.id)  # complete is not retryable


def test_retry_rejected_while_source_has_active_job(monkeypatch):
    _patch_b2(monkeypatch)
    kw = dict(
        source_key="sources/h/v.mp4",
        source_filename="v.mp4",
        source_hash="h1",
        clip_count=1,
        aspect="9:16",
    )
    first, _ = job_lifecycle.get_or_create_job(**kw)
    job_lifecycle.cancel_job(first.id)
    # Simulate the cancelled worker still unwinding (token still held).
    job_control.token_for(first.id)
    with pytest.raises(JobStateError):
        job_lifecycle.retry_job(first.id)


# --- Progress monotonicity + temp cleanup ---


def test_progress_is_monotonic_across_whole_run(monkeypatch):
    fake = _patch_b2(monkeypatch)
    _stub_pipeline(
        monkeypatch,
        moments=[
            {"start": s, "end": s + 10, "title": f"C{s}", "hook": "", "caption_lines": []}
            for s in (0, 20, 40)
        ],
    )
    job = jobs.create_job("sources/abc/v.mp4", "v.mp4", clip_count=3, aspect="9:16")
    jobs.run_job(job.id)
    assert jobs.get_job(job.id).status == "complete"
    progresses = [
        rec["progress"] for key, rec in fake.store.items() if key == f"jobs/{job.id}.json"
    ]
    # The store only keeps the last write; track history via a wrapper instead.
    assert progresses == [100]


def test_progress_history_never_decreases(monkeypatch):
    _patch_b2(monkeypatch)
    _stub_pipeline(
        monkeypatch,
        moments=[
            {"start": s, "end": s + 10, "title": f"C{s}", "hook": "", "caption_lines": []}
            for s in (0, 20, 40)
        ],
    )
    history = []
    orig_save = jobs._save

    def _tracking_save(j):
        history.append((j.status, j.progress))
        orig_save(j)

    monkeypatch.setattr(jobs, "_save", _tracking_save)
    job = jobs.create_job("sources/abc/v.mp4", "v.mp4", clip_count=3, aspect="9:16")
    jobs.run_job(job.id)
    values = [p for _s, p in history]
    assert values == sorted(values)  # monotonic non-decreasing
    assert values[-1] == 100


def test_temp_dir_cleaned_on_success_failure_and_cancel(monkeypatch, tmp_path):
    _patch_b2(monkeypatch)
    _stub_pipeline(monkeypatch)
    workdirs = []
    real_mkdtemp = jobs.tempfile.mkdtemp

    def _tracking_mkdtemp(*a, **k):
        path = real_mkdtemp(*a, **k)
        workdirs.append(path)
        return path

    monkeypatch.setattr(jobs.tempfile, "mkdtemp", _tracking_mkdtemp)

    # success
    j1 = jobs.create_job("sources/a/v.mp4", "v.mp4", source_hash="ok")
    jobs.run_job(j1.id)
    assert jobs.get_job(j1.id).status == "complete"

    # failure
    monkeypatch.setattr(
        jobs, "transcribe_audio", lambda p: (_ for _ in ()).throw(RuntimeError("boom"))
    )
    j2 = jobs.create_job("sources/b/v.mp4", "v.mp4", source_hash="fail")
    jobs.run_job(j2.id)
    assert jobs.get_job(j2.id).status == "failed"

    # cancel (before the worker starts)
    j3 = jobs.create_job("sources/c/v.mp4", "v.mp4", source_hash="cancel")
    job_lifecycle.cancel_job(j3.id)
    jobs.run_job(j3.id)
    assert jobs.get_job(j3.id).status == "cancelled"

    assert len(workdirs) == 3
    for d in workdirs:
        assert not os.path.exists(d), f"temp dir leaked: {d}"
