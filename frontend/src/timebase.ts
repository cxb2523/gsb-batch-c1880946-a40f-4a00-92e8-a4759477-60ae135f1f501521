/**
 * SlowedLab — one time base for live playback, waveform display and WAV
 * export.
 *
 * There are two coordinate systems, and everything in the UI is derived from
 * the clock below instead of keeping several independent wall clocks that
 * drift apart:
 *
 *   - source seconds (`source`): position inside the decoded AudioBuffer that
 *     the AudioBufferSourceNode consumes. The waveform is a picture of that
 *     buffer, so its playhead/highlight is always expressed in this coordinate.
 *   - output seconds (`output`): position in the speed-processed mix the
 *     listener hears and the offline WAV render contains. A source segment
 *     played at rate r advances source position r times per context second,
 *     therefore `output = source / r` at the *current* rate.
 *
 * The clock models one segment at a time: an anchor = (context time, source
 * offset, rate). Rate changes rebase the anchor at the true current source
 * position (the heard position never jumps); seeks replace the anchor with an
 * exact converted offset; track switches/reset start from zero. Because every
 * reading is a pure function of the latest anchor, repeated rate changes and
 * drags cannot accumulate error — each rebase is exact and a seek fully
 * re-anchors.
 *
 * The class is DOM-free apart from an injected `now()` clock so it is unit
 * testable under plain Node.
 */

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

/** Speed slider range (must match the Sidebar control). */
export const MIN_RATE = 0.5;
export const MAX_RATE = 1.5;

export interface ClockSnapshot {
  /** Current position in source-buffer seconds (waveform coordinate). */
  source: number;
  /** Current position in output/mix seconds (readout + progress bar). */
  output: number;
  /** Source buffer duration in seconds. */
  duration: number;
  /** Full output-mix duration at the current rate: duration / rate. */
  outputDuration: number;
  /** Current playback rate. */
  rate: number;
  /** Whether a live segment is running. */
  playing: boolean;
  /** Increments on every start/seek/pause/reset — invalidates stale loops. */
  generation: number;
}

interface SegmentAnchor {
  /** AudioContext.currentTime captured when the segment was anchored. */
  anchorCtx: number;
  /** Source-buffer seconds at the anchor. */
  anchorSource: number;
  /** Rate in effect for this segment. */
  rate: number;
}

export class PlaybackClock {
  /** Source (decoded buffer) duration in seconds. */
  private durationSec = 0;
  private rateValue = 1;
  private playingValue = false;
  private generationValue = 0;
  private frozenSource = 0;
  private scrubOutput: number | null = null;
  private segment: SegmentAnchor = { anchorCtx: 0, anchorSource: 0, rate: 1 };

  /** Monotonic clock in seconds (normally AudioContext.currentTime). */
  now: () => number = () => performance.now() / 1000;

  setDuration(duration: number): void {
    this.durationSec = Math.max(0, Number.isFinite(duration) ? duration : 0);
  }

  get duration(): number {
    return this.durationSec;
  }

  get rate(): number {
    return this.rateValue;
  }

  get playing(): boolean {
    return this.playingValue;
  }

  get generation(): number {
    return this.generationValue;
  }

  /**
   * Reset all timekeeping for a freshly loaded/switched track. Does not start
   * anything — the caller creates and starts the BufferSource.
   */
  reset(rate: number = this.rateValue): void {
    this.rateValue = clamp(rate || 1, MIN_RATE, MAX_RATE);
    this.playingValue = false;
    this.frozenSource = 0;
    this.scrubOutput = null;
    this.segment = { anchorCtx: this.now(), anchorSource: 0, rate: this.rateValue };
    this.generationValue += 1;
  }

  /**
   * Begin/Update a drag-scrub preview in OUTPUT coordinates. The displayed
   * position follows the pointer immediately while the live source keeps
   * playing from its own anchor; `endScrub()`/`seekOutput()` commits.
   */
  beginScrub(outputTime: number, rate?: number): void {
    if (typeof rate === 'number' && Number.isFinite(rate)) {
      this.rateValue = clamp(rate, MIN_RATE, MAX_RATE);
    }
    this.scrubOutput = clamp(outputTime, 0, this.outputDuration());
  }

  /** Clear a scrub preview (the real anchor is untouched until commit). */
  endScrub(): void {
    this.scrubOutput = null;
  }

  get scrubbing(): boolean {
    return this.scrubOutput !== null;
  }

  /**
   * Anchor a new live source segment at source offset `offset` (buffer
   * seconds) with the given rate. Called immediately before
   * `source.start(0, offset)`.
   */
  start(offset: number, rate: number): void {
    this.rateValue = clamp(rate || 1, MIN_RATE, MAX_RATE);
    const off = clamp(offset || 0, 0, Math.max(0, this.durationSec - 1e-4));
    this.frozenSource = off;
    this.scrubOutput = null;
    this.segment = { anchorCtx: this.now(), anchorSource: off, rate: this.rateValue };
    this.playingValue = true;
    this.generationValue += 1;
  }

  /**
   * Apply a new rate to the running segment. The anchor is rebased at the
   * position the source has actually reached, so changing speed never moves
   * the playhead or the heard position — only the slope of future motion.
   * Returns the rebased source position.
   */
  setRate(rate: number): number {
    const r = clamp(rate || 1, MIN_RATE, MAX_RATE);
    const sourceNow = this.sourcePosition();
    this.rateValue = r;
    this.segment = { anchorCtx: this.now(), anchorSource: sourceNow, rate: r };
    // While paused there is no moving segment; just remember the rate for the
    // next start and keep the frozen position in the current coordinate.
    if (!this.playingValue) {
      this.frozenSource = clamp(this.frozenSource, 0, this.durationSec);
    }
    return sourceNow;
  }

  /** Freeze the clock at the current position (manual pause). */
  pause(): number {
    this.frozenSource = this.sourcePosition();
    this.playingValue = false;
    this.scrubOutput = null;
    this.generationValue += 1;
    return this.frozenSource;
  }

  /**
   * Seek to an OUTPUT coordinate `t` (seconds in the mix at `rate`). This is
   * the coordinate the progress bars and waveform click mapping use. Returns
   * the equivalent SOURCE offset the BufferSource must start at.
   */
  seekOutput(t: number, rate?: number): number {
    if (typeof rate === 'number' && Number.isFinite(rate)) {
      this.rateValue = clamp(rate, MIN_RATE, MAX_RATE);
    }
    const outDur = this.outputDuration();
    const tt = clamp(Number.isFinite(t) ? t : 0, 0, outDur);
    const source = clamp(tt * this.rateValue, 0, this.durationSec);
    this.frozenSource = source;
    this.scrubOutput = null;
    this.segment = { anchorCtx: this.now(), anchorSource: source, rate: this.rateValue };
    this.generationValue += 1;
    return source;
  }

  /** Source-buffer position at context time `at` (defaults to now). */
  sourcePosition(at?: number): number {
    if (this.scrubOutput !== null) {
      return clamp(this.scrubOutput * this.rateValue, 0, this.durationSec);
    }
    if (!this.playingValue) return clamp(this.frozenSource, 0, this.durationSec);
    const now = at ?? this.now();
    const p =
      this.segment.anchorSource +
      (now - this.segment.anchorCtx) * this.segment.rate;
    return clamp(p, 0, this.durationSec);
  }

  /** Output/mix position at `at`, in seconds of the current-rate render. */
  outputPosition(at?: number): number {
    if (this.scrubOutput !== null) return this.scrubOutput;
    return this.sourcePosition(at) / (this.rateValue || 1);
  }

  /** Full output duration for the given rate (defaults to current rate). */
  outputDuration(rate: number = this.rateValue): number {
    return this.durationSec / (rate || 1);
  }

  /** The live segment has consumed the whole source buffer. */
  reachedEnd(at?: number, epsilon = 0.03): boolean {
    if (this.scrubOutput !== null) return false; // dragging must not trigger advance
    return (
      this.playingValue &&
      this.sourcePosition(at) >= this.durationSec - epsilon
    );
  }

  snapshot(): ClockSnapshot {
    const source = this.sourcePosition();
    return {
      source,
      output: this.outputPosition(),
      duration: this.durationSec,
      outputDuration: this.outputDuration(),
      rate: this.rateValue,
      playing: this.playingValue,
      generation: this.generationValue,
    };
  }
}

/**
 * Canonical rendered length for an export at `rate`.
 *
 * The offline render uses the same BufferSource + playbackRate as live
 * playback, so the body of the mix is exactly `duration / rate` output
 * seconds — the same value the transport shows as the track length. We render
 * exactly that many frames (one sample of rounding at most) and apply a short
 * fade-out inside the last 120 ms so reverb tails / waveform edges do not
 * click. This keeps WAV duration vs displayed playback duration inside one
 * sample rather than the old +0.1 s/+2 s tail mismatch.
 */
export function exportFrameCount(duration: number, rate: number, sampleRate: number): number {
  const seconds = Math.max(0, duration / (rate || 1));
  return Math.max(1, Math.ceil(seconds * sampleRate));
}

/** Fade-out duration embedded at the end of an export (seconds). */
export const EXPORT_FADE_SECONDS = 0.12;

/**
 * Read the duration of a PCM WAV from its ArrayBuffer by walking chunks.
 * Used by the probe (and available to any future in-app verification).
 */
export function wavDurationFromBuffer(buffer: ArrayBuffer): number | null {
  if (buffer.byteLength < 44) return null;
  const dv = new DataView(buffer);
  const magic = String.fromCharCode(
    dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)
  );
  if (magic !== 'RIFF') return null;
  let off = 12;
  let sampleRate = 0;
  let channels = 1;
  let bitsPerSample = 16;
  let dataBytes = 0;
  while (off + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3)
    );
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ' && off + 16 <= buffer.byteLength) {
      channels = dv.getUint16(off + 10, true);
      sampleRate = dv.getUint32(off + 12, true);
      bitsPerSample = dv.getUint16(off + 22, true);
    } else if (id === 'data') {
      dataBytes = size;
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!sampleRate || !dataBytes) return null;
  const bytesPerFrame = channels * (bitsPerSample / 8);
  return dataBytes / (sampleRate * bytesPerFrame);
}

/** Yield to the main thread so long synchronous encoding never stalls UI. */
export function yieldToMain(): Promise<void> {
  return new Promise(resolve => {
    // scheduler.yield() exists in modern Chromium; setTimeout is the portable
    // fallback and is plenty for chunked WAV encoding.
    const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (sched && typeof sched.yield === 'function') {
      sched.yield().then(resolve, resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });
}
