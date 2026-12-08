import {
  type EditorAsset,
  type KeyframePath,
  type MediaClip,
  type SubtitleClip,
  type Timeline,
  type TimelineTrack,
  clipEnd,
  clipStart,
  editorTrackLimits,
  evaluateKeyframes,
  mediaDuration,
  orderedClips,
  timelineLength,
  timelineSchema,
} from '@video/contracts';

export type WorkClip = MediaClip | SubtitleClip;
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
const ref = (type: 'sub' | 'clip') => `${type}-${newId()}`;
export const snapFrame = (time: number, fps: number) =>
  Math.max(0, Math.round((Math.round((time * fps) / 1000) * 1000) / fps));

export function withTracks(timeline: Timeline, tracks: TimelineTrack[]): Timeline {
  return { ...timeline, tracks, durationMs: timelineLength(tracks) };
}

export function addTrack(timeline: Timeline, type: TimelineTrack['type']) {
  if (timeline.tracks.filter((track) => track.type === type).length >= editorTrackLimits[type])
    throw new Error('此类型轨道已达上限');
  const base = {
    id: `${type}-${newId()}`,
    order: Math.max(-1, ...timeline.tracks.map((track) => track.order)) + 1,
    visible: true,
    locked: false,
    muted: false,
    clips: [],
  };
  const track =
    type === 'video'
      ? ({ ...base, type, blendMode: 'NORMAL' } as const)
      : type === 'audio'
        ? ({ ...base, type, gain: 0, pan: 0 } as const)
        : ({ ...base, type } as const);
  return withTracks(timeline, [...timeline.tracks, track]);
}

export function addAsset(
  timeline: Timeline,
  track: TimelineTrack,
  asset: EditorAsset,
  time: number,
) {
  if (
    track.type === 'subtitle' ||
    (track.type === 'audio' ? !asset.audioChannels : asset.type === 'AUDIO')
  ) {
    throw new Error('素材与轨道类型不匹配');
  }
  const clip: MediaClip = {
    ref: ref('clip'),
    assetId: asset.id,
    sourceInMs: 0,
    sourceOutMs: asset.durationMs ?? 3000,
    timelineStartMs: snapFrame(time, timeline.fps),
    speed: 1,
    volume: 1,
    effects: [],
    transition: { type: 'CUT' },
    transitionDurationMs: 0,
    keyframes: {},
  };
  return { next: replaceClip(timeline, track.id, clip), ref: clip.ref };
}

export function addCaption(timeline: Timeline, track: TimelineTrack, time: number) {
  const startMs = snapFrame(time, timeline.fps);
  const clip: SubtitleClip = {
    ref: ref('sub'),
    startMs,
    endMs: startMs + 2000,
    text: '字幕',
    style: {},
  };
  return { next: replaceClip(timeline, track.id, clip), ref: clip.ref };
}

export function replaceClip(
  timeline: Timeline,
  trackId: string,
  clip: WorkClip,
  replaced?: string,
) {
  const tracks = timeline.tracks.map((track): TimelineTrack => {
    if (track.id !== trackId) {
      if (!replaced || !track.clips.some((entry) => entry.ref === replaced)) return track;
      return track.type === 'subtitle'
        ? { ...track, clips: track.clips.filter((entry) => entry.ref !== replaced) }
        : { ...track, clips: track.clips.filter((entry) => entry.ref !== replaced) };
    }
    if (track.locked) throw new Error('轨道已锁定');
    if (track.type === 'subtitle' && !('assetId' in clip)) {
      return { ...track, clips: [...track.clips.filter((entry) => entry.ref !== replaced), clip] };
    }
    if (track.type !== 'subtitle' && 'assetId' in clip) {
      return { ...track, clips: [...track.clips.filter((entry) => entry.ref !== replaced), clip] };
    }
    throw new Error('片段与轨道类型不匹配');
  });
  return withTracks(timeline, tracks);
}

export function removeClip(timeline: Timeline, track: TimelineTrack, id: string) {
  if (track.locked) throw new Error('轨道已锁定');
  const next =
    track.type === 'subtitle'
      ? { ...track, clips: track.clips.filter((clip) => clip.ref !== id) }
      : { ...track, clips: track.clips.filter((clip) => clip.ref !== id) };
  return withTracks(
    timeline,
    timeline.tracks.map((entry) => (entry.id === next.id ? next : entry)),
  );
}

export function reposition(clip: WorkClip, start: number): WorkClip {
  return 'assetId' in clip
    ? { ...clip, timelineStartMs: start }
    : { ...clip, startMs: start, endMs: start + clip.endMs - clip.startMs };
}

export function pasteClip(timeline: Timeline, track: TimelineTrack, clip: WorkClip, time: number) {
  const fresh =
    'assetId' in clip
      ? { ...clip, ref: ref('clip'), transition: { type: 'CUT' } as const, transitionDurationMs: 0 }
      : { ...clip, ref: ref('sub') };
  return {
    next: replaceClip(timeline, track.id, reposition(fresh, snapFrame(time, timeline.fps))),
    ref: fresh.ref,
  };
}

function keyframesFor(clip: MediaClip, from: number, to: number) {
  const keyframes: MediaClip['keyframes'] = {};
  for (const path of Object.keys(clip.keyframes) as KeyframePath[]) {
    const points = clip.keyframes[path];
    const initial = points?.[0];
    if (!points || !initial) continue;
    const boundary = evaluateKeyframes(points, from, initial.v);
    const next = points
      .filter((point) => point.tMs > from && point.tMs <= to)
      .map((point) => ({ ...point, tMs: Math.round(point.tMs - from) }));
    const endpoint = Math.floor(to - from);
    const easing = points.filter((point) => point.tMs <= from).at(-1)?.easing;
    keyframes[path] = [
      { tMs: 0, v: boundary, easing },
      ...next.filter((point) => point.tMs > 0 && point.tMs <= endpoint),
    ];
    if (endpoint > (keyframes[path].at(-1)?.tMs ?? 0)) {
      keyframes[path].push({ tMs: endpoint, v: evaluateKeyframes(points, to, initial.v) });
    }
  }
  return keyframes;
}

export function trimClip(
  clip: WorkClip,
  edge: 'left' | 'right',
  time: number,
  fps: number,
  maxLength: number,
): WorkClip {
  const frame = Math.max(1, Math.round(1000 / fps));
  if (!('assetId' in clip))
    return edge === 'left'
      ? { ...clip, startMs: Math.max(0, Math.min(clip.endMs - frame, time)) }
      : { ...clip, endMs: Math.max(clip.startMs + frame, time) };
  const minimum = Math.min(
    clip.sourceOutMs - clip.sourceInMs,
    Math.max(1, Math.round((1000 * clip.speed) / fps)),
  );
  if (edge === 'left') {
    const sourceInMs = Math.max(
      0,
      Math.ceil(clip.sourceInMs - clip.timelineStartMs * clip.speed),
      Math.min(
        clip.sourceOutMs - minimum,
        Math.round(clip.sourceInMs + (time - clip.timelineStartMs) * clip.speed),
      ),
    );
    const from = (sourceInMs - clip.sourceInMs) / clip.speed;
    return {
      ...clip,
      sourceInMs,
      timelineStartMs: Math.round(clip.timelineStartMs + from),
      keyframes: keyframesFor(clip, from, mediaDuration(clip)),
    };
  }
  const sourceOutMs = Math.min(
    maxLength,
    Math.max(
      clip.sourceInMs + minimum,
      Math.round(clip.sourceInMs + (time - clip.timelineStartMs) * clip.speed),
    ),
  );
  return {
    ...clip,
    sourceOutMs,
    keyframes: keyframesFor(clip, 0, (sourceOutMs - clip.sourceInMs) / clip.speed),
  };
}

export function splitClip(
  timeline: Timeline,
  track: TimelineTrack,
  clip: WorkClip,
  cursor: number,
) {
  const time = snapFrame(cursor, timeline.fps);
  const frame = 1000 / timeline.fps;
  if (time - clipStart(clip) < frame - 0.5 || clipEnd(clip) - time < frame - 0.5)
    throw new Error('播放头需要在片段内部，且两侧至少一帧');
  if (!('assetId' in clip)) {
    const right = { ...clip, startMs: time, ref: ref('sub') };
    return {
      next: replaceClip(
        replaceClip(timeline, track.id, { ...clip, endMs: time }, clip.ref),
        track.id,
        right,
      ),
      ref: right.ref,
    };
  }
  const local = time - clip.timelineStartMs;
  const sourceTime = Math.round(clip.sourceInMs + local * clip.speed);
  const left = { ...clip, sourceOutMs: sourceTime, keyframes: keyframesFor(clip, 0, local) };
  const right: MediaClip = {
    ...clip,
    ref: ref('clip'),
    sourceInMs: sourceTime,
    timelineStartMs: time,
    transition: { type: 'CUT' },
    transitionDurationMs: 0,
    keyframes: keyframesFor(clip, local, mediaDuration(clip)),
  };
  return {
    next: replaceClip(replaceClip(timeline, track.id, left, clip.ref), track.id, right),
    ref: right.ref,
  };
}

export function computeSnap(
  start: number,
  end: number,
  cursor: number,
  track: TimelineTrack,
  exclude: string,
  pxPerMs: number,
) {
  const nearestSecond = (time: number) => Math.round(time / 1000) * 1000;
  const candidates = [
    cursor,
    nearestSecond(start),
    nearestSecond(end),
    ...track.clips
      .filter((clip) => clip.ref !== exclude)
      .flatMap((clip) => [clipStart(clip), clipEnd(clip)]),
  ];
  const threshold = 7 / pxPerMs;
  let best: { delta: number; position: number } | undefined;
  for (const position of candidates)
    for (const edge of [start, end]) {
      const delta = position - edge;
      if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta)))
        best = { delta, position };
    }
  return best;
}

export function validateEdit(value: Timeline) {
  timelineSchema.parse(value);
  for (const track of value.tracks) {
    const sorted = orderedClips<WorkClip>(track.clips);
    for (const [index, clip] of sorted.entries()) {
      const previous = sorted[index - 1];
      const overlap = previous ? clipEnd(previous) - clipStart(clip) : 0;
      const transition = 'assetId' in clip ? clip.transitionDurationMs : 0;
      if ((!transition && overlap > 0.5) || (transition && Math.abs(overlap - transition) > 0.5)) {
        throw new Error('同一轨道的片段不能重叠，转场须与上一个片段衔接');
      }
    }
  }
  return value;
}

const timestamp = '(\\d{1,3}):(\\d{2}):(\\d{2})[,.](\\d{3})';
const srtTiming = new RegExp(`^${timestamp}\\s*-->\\s*${timestamp}(?:\\s.*)?$`);
export function readSrt(source: string): SubtitleClip[] {
  const blocks = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n\s*\n/);
  const time = (match: RegExpExecArray, base: number) => {
    const [h, m, s, ms] = match.slice(base, base + 4).map(Number);
    if (
      h === undefined ||
      m === undefined ||
      s === undefined ||
      ms === undefined ||
      m >= 60 ||
      s >= 60
    )
      throw new Error('SRT 时间格式不正确');
    return ((h * 60 + m) * 60 + s) * 1000 + ms;
  };
  return blocks.map((block, index) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0]?.trim() ?? '')) lines.shift();
    const match = srtTiming.exec(lines.shift()?.trim() ?? '');
    if (!match || !lines.length) throw new Error(`第 ${index + 1} 条 SRT 字幕格式不正确`);
    const startMs = time(match, 1);
    const endMs = time(match, 5);
    if (endMs <= startMs) throw new Error(`第 ${index + 1} 条 SRT 字幕结束时间必须晚于开始时间`);
    return {
      ref: ref('sub'),
      startMs,
      endMs,
      text: lines.join('\n'),
      style: {},
    };
  });
}
