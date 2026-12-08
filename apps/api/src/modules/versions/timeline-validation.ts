import {
  ErrorCode,
  type MediaClip,
  type Timeline,
  type TimelineEffect,
  clipEnd,
  mediaDuration,
  orderedClips,
  phaseOneEffects,
  phaseOneTransitions,
  timelineLength,
} from '@video/contracts';

import { AppError } from '../../shared/http.js';

const effects = new Set<TimelineEffect['type']>(phaseOneEffects);
const transitions = new Set<MediaClip['transition']['type']>(phaseOneTransitions);
const invalid = (message: string) => new AppError(400, ErrorCode.TIMELINE_INVALID, message);
export const availableDuration = (timeline: Timeline) => timelineLength(timeline.tracks);

export function validateEditorTimeline(timeline: Timeline) {
  if (
    timeline.width > 4096 ||
    timeline.height > 4096 ||
    timeline.width < 2 ||
    timeline.height < 2 ||
    timeline.fps < 1 ||
    timeline.fps > 60 ||
    timeline.durationMs > 4 * 3600 * 1000
  ) {
    throw invalid('时间线需在 1–60 帧/秒、2–4096 像素和四小时以内');
  }
  if (timeline.durationMs !== availableDuration(timeline))
    throw invalid('时间线总时长与片段不一致');
  for (const track of timeline.tracks) {
    if (track.type === 'subtitle') {
      const sorted = orderedClips(track.clips);
      if (
        sorted.some(
          (clip, index) =>
            clip.text.length > 10000 || clip.startMs < (sorted[index - 1]?.endMs ?? 0),
        )
      ) {
        throw invalid('同轨字幕不能重叠，单条字幕不能超过一万字');
      }
      continue;
    }
    if (track.type === 'audio' && (track.gain < -60 || track.gain > 24))
      throw invalid('轨道增益需在 -60 至 +24 dB');
    const clips = orderedClips(track.clips);
    for (const [index, clip] of clips.entries()) {
      if (!transitions.has(clip.transition.type))
        throw new AppError(
          422,
          ErrorCode.TRANSITION_NOT_IMPLEMENTED,
          `${clip.transition.type} 即将支持`,
        );
      const unavailable = clip.effects.find(
        (effect) => !effects.has(effect.type) || track.type === 'audio',
      );
      if (unavailable)
        throw new AppError(422, ErrorCode.EFFECT_NOT_IMPLEMENTED, `${unavailable.type} 即将支持`);
      if (
        clip.speed < 0.125 ||
        clip.speed > 8 ||
        clip.volume > 8 ||
        (clip.transform && clip.transform.scale > 8) ||
        clip.keyframes.volume?.some((point) => point.v > 8) ||
        clip.keyframes['transform.scale']?.some((point) => point.v > 8)
      ) {
        throw invalid('变速需在 0.125–8 倍，音量与缩放不能超过 8 倍');
      }
      if (mediaDuration(clip) < 1000 / timeline.fps - 0.5) throw invalid('媒体片段至少需要一帧');
      const previous = clips[index - 1];
      const earlier = clips[index - 2];
      const overlap = previous ? clipEnd(previous) - clip.timelineStartMs : 0;
      if (clip.transition.type === 'CUT') {
        if (overlap > 0.5) throw invalid('同轨片段重叠时需使用转场');
        continue;
      }
      if (
        track.type !== 'video' ||
        !previous ||
        clip.transitionDurationMs < 1000 / timeline.fps - 0.5 ||
        clip.transitionDurationMs > 60000 ||
        Math.abs(overlap - clip.transitionDurationMs) > 0.5 ||
        clip.transitionDurationMs >= Math.min(mediaDuration(previous), mediaDuration(clip)) ||
        (earlier && clipEnd(earlier) > clip.timelineStartMs + 0.5)
      ) {
        throw invalid('转场需要恰好衔接两个视频片段，重叠时长须与转场一致且短于两段');
      }
    }
  }
}
