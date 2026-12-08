import { type MediaClip, type TimelineTrack, clipEnd, emptyEditorTimeline } from '@video/contracts';
import { describe, expect, it } from 'vitest';

import {
  addTrack,
  computeSnap,
  readSrt,
  snapFrame,
  splitClip,
  trimClip,
  validateEdit,
  withTracks,
} from './timeline-actions.js';

const assetId = '926fa627-e718-47eb-9bc6-d7da2d1d3c38';
const clip = (fields: Partial<MediaClip> = {}): MediaClip => ({
  ref: 'clip-fixture',
  assetId,
  sourceInMs: 200,
  sourceOutMs: 1200,
  timelineStartMs: 500,
  speed: 2,
  volume: 1,
  transition: { type: 'CUT' },
  transitionDurationMs: 0,
  keyframes: {},
  effects: [],
  ...fields,
});
const video = (...clips: MediaClip[]): Extract<TimelineTrack, { type: 'video' }> => ({
  id: 'video-fixture',
  order: 0,
  type: 'video',
  visible: true,
  locked: false,
  muted: false,
  blendMode: 'NORMAL',
  clips,
});
const timeline = (...tracks: TimelineTrack[]) => withTracks(emptyEditorTimeline(), tracks);

describe('computeSnap', () => {
  it('uses the playhead at the inclusive seven-pixel limit on an empty track', () => {
    expect(computeSnap(600, 830, 670, video(), 'none', 0.1)).toEqual({ delta: 70, position: 670 });
    expect(computeSnap(600, 830, 671, video(), 'none', 0.1)).toBeUndefined();
  });
  it('uses the closest edge, excludes the moving clip and considers whole seconds', () => {
    const own = clip({ timelineStartMs: 601, sourceOutMs: 640 });
    const other = clip({ ref: 'other', timelineStartMs: 1230, sourceOutMs: 640 });
    expect(computeSnap(600, 820, 2000, video(own), own.ref, 0.1)).toBeUndefined();
    expect(computeSnap(910, 1226, 2000, video(other), own.ref, 0.1)).toEqual({
      delta: 4,
      position: 1230,
    });
    expect(computeSnap(964, 1450, 2000, video(), own.ref, 0.1)).toEqual({
      delta: 36,
      position: 1000,
    });
  });
});

describe('trimClip', () => {
  it('translates a left trim through speed and preserves both boundary keyframe values', () => {
    const source = clip({
      keyframes: {
        volume: [
          { tMs: 0, v: 0 },
          { tMs: 500, v: 1 },
        ],
      },
    });
    const edited = trimClip(source, 'left', 700, 25, 2000);
    expect(edited).toMatchObject({
      sourceInMs: 600,
      sourceOutMs: 1200,
      timelineStartMs: 700,
      keyframes: {
        volume: [
          { tMs: 0, v: 0.4 },
          { tMs: 300, v: 1 },
        ],
      },
    });
    expect(source.sourceInMs).toBe(200);
  });
  it('clamps source end to the asset and leaves one timeline frame on an inward trim', () => {
    expect(trimClip(clip(), 'right', 5000, 25, 1300)).toMatchObject({ sourceOutMs: 1300 });
    expect(trimClip(clip(), 'right', 0, 25, 1300)).toMatchObject({ sourceOutMs: 280 });
    expect(trimClip(clip(), 'left', 5000, 25, 1300)).toMatchObject({
      sourceInMs: 1120,
      timelineStartMs: 960,
    });
  });
  it('keeps a legal 33 ms clip intact at 30 fps and clamps left extension at timeline zero', () => {
    const frame = clip({ sourceInMs: 100, sourceOutMs: 133, speed: 1, timelineStartMs: 0 });
    expect(trimClip(frame, 'left', 500, 30, 900)).toMatchObject({
      sourceInMs: 100,
      timelineStartMs: 0,
    });
    expect(trimClip(frame, 'right', 0, 30, 900)).toMatchObject({ sourceOutMs: 133 });
    expect(trimClip(clip({ timelineStartMs: 50 }), 'left', -200, 25, 1200)).toMatchObject({
      sourceInMs: 100,
      timelineStartMs: 0,
    });
  });
  it('keeps subtitles in bounds and never creates an empty subtitle', () => {
    const subtitle = { ref: 'sub-1', startMs: 30, endMs: 100, text: '字幕', style: {} };
    expect(trimClip(subtitle, 'left', -30, 25, 0)).toMatchObject({ startMs: 0 });
    expect(trimClip(subtitle, 'right', 0, 25, 0)).toMatchObject({ endMs: 70 });
  });
});

describe('splitClip', () => {
  it('splits a retimed clip at one source position, rebases animation and allocates a new ref', () => {
    const source = clip({
      timelineStartMs: 520,
      keyframes: {
        volume: [
          { tMs: 0, v: 0 },
          { tMs: 500, v: 1 },
        ],
      },
    });
    const track = video(source);
    const original = { ...timeline(track), fps: 25 };
    const result = splitClip(original, track, source, 755);
    expect(result.ref).not.toBe(source.ref);
    expect(result.next.tracks[0]?.clips).toMatchObject([
      {
        ref: source.ref,
        sourceOutMs: 680,
        keyframes: {
          volume: [
            { tMs: 0, v: 0 },
            { tMs: 240, v: 0.48 },
          ],
        },
      },
      {
        ref: result.ref,
        sourceInMs: 680,
        timelineStartMs: 760,
        transition: { type: 'CUT' },
        keyframes: {
          volume: [
            { tMs: 0, v: 0.48 },
            { tMs: 260, v: 1 },
          ],
        },
      },
    ]);
    expect(result.next.durationMs).toBe(original.durationMs);
    expect(() => validateEdit(result.next)).not.toThrow();
  });
  it.each([0, 40, 60, 80, 120])(
    'rejects an endpoint or a split shorter than one frame at %i ms',
    (at) => {
      const short = clip({ sourceInMs: 0, sourceOutMs: 40, speed: 1, timelineStartMs: 40 });
      const track = video(short);
      expect(() => splitClip({ ...timeline(track), fps: 25 }, track, short, at)).toThrow(
        /至少一帧/,
      );
    },
  );
  it('splits a subtitle without losing its text or style', () => {
    const subtitle = {
      ref: 'sub-one',
      startMs: 40,
      endMs: 240,
      text: '字幕',
      style: { color: '#abcdef' },
    };
    const track = {
      ...emptyEditorTimeline().tracks.find((entry) => entry.type === 'subtitle')!,
      clips: [subtitle],
    };
    const result = splitClip({ ...timeline(track), fps: 25 }, track, subtitle, 120);
    expect(result.next.tracks[0]?.clips).toMatchObject([
      { ...subtitle, endMs: 120 },
      { ...subtitle, ref: result.ref, startMs: 120 },
    ]);
  });
});

it('snapFrame clamps before zero and aligns integer and NTSC rates within half a frame', () => {
  expect(snapFrame(-700, 30)).toBe(0);
  expect([snapFrame(16, 30), snapFrame(17, 30), snapFrame(50, 30), snapFrame(980, 25)]).toEqual([
    0, 33, 67, 1000,
  ]);
  const rate = 30000 / 1001;
  for (const time of [33, 1234.5, 3600123]) {
    expect(Math.abs(snapFrame(time, rate) - time)).toBeLessThanOrEqual(500 / rate + 0.5);
  }
});

describe('readSrt', () => {
  it('reads BOM/CRLF, keeps multiline text, accepts dot milliseconds, and allocates distinct IDs', () => {
    const cues = readSrt(
      '\uFEFF1\r\n00:00:00,125 --> 00:00:01,500\r\n第一行\r\n第二行\r\n\r\n01:02:03.400 --> 01:02:05.200\r\n尾句\r\n',
    );
    expect(cues).toMatchObject([
      { startMs: 125, endMs: 1500, text: '第一行\n第二行' },
      { startMs: 3723400, endMs: 3725200, text: '尾句' },
    ]);
    expect(new Set(cues.map(({ ref }) => ref)).size).toBe(2);
  });
  it.each([
    '',
    '1\nnot a time\n字幕',
    '00:60:00,000 --> 00:61:00,000\n超出分钟',
    '00:00:00,000 --> 00:00:01,000',
    '00:00:02,000 --> 00:00:01,000\n倒序',
    '00:00:01,000 --> 00:00:01,000\n零时长',
  ])('rejects malformed SRT %#', (input) => {
    expect(() => readSrt(input)).toThrow(/SRT/);
  });
});

describe('validateEdit', () => {
  it('accepts empty and cross-track layouts, and rejects a zero-length cut and same-track overlap', () => {
    expect(validateEdit(timeline()).durationMs).toBe(0);
    const first = clip();
    const second = clip({ ref: 'second', timelineStartMs: 800 });
    expect(() => validateEdit(timeline(video(first, second)))).toThrow(/重叠/);
    expect(() =>
      validateEdit(timeline(video(first), { ...video(second), id: 'above', order: 1 })),
    ).not.toThrow();
    expect(() => validateEdit(timeline(video(clip({ sourceOutMs: 200 }))))).toThrow(/出点/);
  });
  it('counts the exact transition overlap once and rejects a mismatched overlap', () => {
    const first = clip();
    const second = clip({
      ref: 'second',
      timelineStartMs: 800,
      transition: { type: 'DISSOLVE' },
      transitionDurationMs: 200,
    });
    expect(validateEdit(timeline(video(first, second))).durationMs).toBe(1300);
    expect(clipEnd(first)).toBe(1000);
    expect(() =>
      validateEdit(timeline(video(first, { ...second, transitionDurationMs: 150 }))),
    ).toThrow(/衔接/);
  });
  it('enforces the 8 / 16 / 4 per-type limits in the editing action', () => {
    let result = timeline();
    for (const [type, limit] of [
      ['video', 8],
      ['audio', 16],
      ['subtitle', 4],
    ] as const) {
      for (let index = 0; index < limit; index += 1) result = addTrack(result, type);
      expect(() => addTrack(result, type)).toThrow(/上限/);
    }
    expect(validateEdit(result).tracks).toHaveLength(28);
  });
});
