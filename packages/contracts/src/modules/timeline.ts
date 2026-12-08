import {
  type Keyframe,
  type KeyframePath,
  type MediaClip,
  type SubtitleClip,
  type Timeline,
  type TimelineTrack,
} from './editor.js';

export const editorTrackLimits = { video: 8, audio: 16, subtitle: 4 } as const;
export const defaultTransform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } as const;

export function emptyEditorTimeline(): Timeline {
  return {
    version: 1,
    durationMs: 0,
    fps: 30,
    width: 1920,
    height: 1080,
    platformOverrides: {},
    tracks: [
      {
        id: 'video-1',
        order: 0,
        type: 'video',
        blendMode: 'NORMAL',
        visible: true,
        locked: false,
        muted: false,
        clips: [],
      },
      {
        id: 'audio-1',
        order: 1,
        type: 'audio',
        gain: 0,
        pan: 0,
        visible: true,
        locked: false,
        muted: false,
        clips: [],
      },
      {
        id: 'subtitle-1',
        order: 2,
        type: 'subtitle',
        visible: true,
        locked: false,
        muted: false,
        clips: [],
      },
    ],
  };
}

export const mediaDuration = (clip: MediaClip) => (clip.sourceOutMs - clip.sourceInMs) / clip.speed;
export const clipStart = (clip: MediaClip | SubtitleClip) =>
  'assetId' in clip ? clip.timelineStartMs : clip.startMs;
export const clipEnd = (clip: MediaClip | SubtitleClip) =>
  'assetId' in clip ? clip.timelineStartMs + mediaDuration(clip) : clip.endMs;
export const orderedClips = <T extends MediaClip | SubtitleClip>(clips: readonly T[]) =>
  [...clips].sort((a, b) => clipStart(a) - clipStart(b));
export const orderedTracks = (tracks: readonly TimelineTrack[]) =>
  [...tracks].sort((a, b) => a.order - b.order);
export const timelineLength = (tracks: readonly TimelineTrack[]) =>
  Math.ceil(
    tracks.reduce(
      (max, track) => track.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), max),
      0,
    ),
  );

export function evaluateKeyframes(
  points: readonly Keyframe[] | undefined,
  localMs: number,
  fallback: number,
) {
  if (!points?.length) return fallback;
  let previous = points[0];
  if (!previous) return fallback;
  for (const next of points.slice(1)) {
    if (localMs <= previous.tMs) return previous.v;
    if (localMs < next.tMs) {
      if (previous.easing === 'hold') return previous.v;
      const fraction = (localMs - previous.tMs) / (next.tMs - previous.tMs);
      const eased =
        previous.easing === 'ease' ? fraction * fraction * (3 - 2 * fraction) : fraction;
      return previous.v + (next.v - previous.v) * eased;
    }
    previous = next;
  }
  return previous.v;
}

export function clipTransform(clip: MediaClip, time: number) {
  const base = clip.transform ?? defaultTransform;
  const local = time - clip.timelineStartMs;
  const at = (name: KeyframePath, initial: number) =>
    evaluateKeyframes(clip.keyframes[name], local, initial);
  return {
    x: at('transform.x', base.x),
    y: at('transform.y', base.y),
    scale: at('transform.scale', base.scale),
    rotation: at('transform.rotation', base.rotation),
    opacity: evaluateKeyframes(
      clip.keyframes.opacity?.length ? clip.keyframes.opacity : clip.keyframes['transform.opacity'],
      local,
      base.opacity,
    ),
  };
}
