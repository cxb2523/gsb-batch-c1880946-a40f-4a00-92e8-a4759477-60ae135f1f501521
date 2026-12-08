import {
  type EditorAsset,
  type MediaClip,
  type Timeline,
  type TimelineEffect,
  type TimelineTrack,
  clipEnd,
  clipTransform,
  evaluateKeyframes,
  orderedClips,
  orderedTracks,
} from '@video/contracts';

import { type ProxyDecoder, openProxyDecoder } from './proxy-decoder.js';

type Media = {
  url: string;
  element: HTMLVideoElement | HTMLAudioElement | HTMLImageElement;
  decoder?: ProxyDecoder;
  controller: AbortController;
  failed: boolean;
  blend?: GainNode;
  pan?: StereoPannerNode;
  audioNode?: MediaElementAudioSourceNode;
};
const blends: Record<string, GlobalCompositeOperation> = {
  NORMAL: 'source-over',
  ADD: 'lighter',
  SCREEN: 'screen',
  MULTIPLY: 'multiply',
  OVERLAY: 'overlay',
};

function easedProgress(value: number) {
  const p = Math.max(0, Math.min(1, value));
  return p * p * (3 - 2 * p);
}

function effectFilter(effect: TimelineEffect, scale: number) {
  switch (effect.type) {
    case 'blur':
      return `blur(${Math.min(100, effect.params.radius) * scale}px)`;
    case 'brightness':
      return `brightness(${1 + effect.params.amount})`;
    case 'contrast':
      return `contrast(${1 + effect.params.amount})`;
    case 'saturation':
      return `saturate(${effect.params.amount})`;
    case 'grayscale':
      return `grayscale(${effect.params.amount})`;
    case 'invert':
      return 'invert(1)';
    default:
      throw new Error(`${effect.type} 即将支持`);
  }
}

const sourceSize = (input: ImageBitmap | HTMLVideoElement | HTMLImageElement) => {
  if (input instanceof HTMLVideoElement) return [input.videoWidth, input.videoHeight] as const;
  if (input instanceof HTMLImageElement) return [input.naturalWidth, input.naturalHeight] as const;
  return [input.width, input.height] as const;
};

export class EditorPlayer {
  private entries = new Map<string, Media>();
  private picture = document.createElement('canvas');
  private audio?: AudioContext;
  private volume?: GainNode;
  private frameChanged: () => void;
  private failure: (text: string) => void;

  constructor(frameChanged: () => void, failure: (text: string) => void) {
    this.frameChanged = frameChanged;
    this.failure = failure;
  }

  startAudio() {
    if (!this.audio) {
      this.audio = new AudioContext();
      this.volume = this.audio.createGain();
      this.volume.connect(this.audio.destination);
    }
    void this.audio.resume().catch(() => this.failure('浏览器尚未允许预览音频'));
  }

  private source(clip: MediaClip, asset: EditorAsset): Media | undefined {
    const url = asset.proxyUrl;
    if (!url) return undefined;
    const existing = this.entries.get(clip.ref);
    if (existing?.url === url) return existing;
    if (existing) this.dispose(existing);
    const element =
      asset.type === 'IMAGE'
        ? new Image()
        : document.createElement(asset.type === 'AUDIO' ? 'audio' : 'video');
    element.crossOrigin = 'anonymous';
    const media: Media = { element, url, controller: new AbortController(), failed: false };
    const available = () => this.frameChanged();
    element.addEventListener('error', () => {
      if (!media.controller.signal.aborted)
        this.failure('部分代理文件无法加载，请刷新素材或使用服务端预览');
    });
    element.addEventListener('loadeddata', available);
    element.addEventListener('load', available);
    element.addEventListener('seeked', available);
    if (element instanceof HTMLMediaElement) {
      element.preload = 'auto';
      element.muted = true;
    }
    if (element instanceof HTMLVideoElement) element.playsInline = true;
    element.src = url;
    this.entries.set(clip.ref, media);
    if (element instanceof HTMLVideoElement && typeof VideoDecoder !== 'undefined') {
      const fallback = () => {
        media.failed = true;
        media.decoder?.close();
        media.decoder = undefined;
        this.frameChanged();
      };
      void openProxyDecoder(url, media.controller.signal, fallback, this.frameChanged)
        .then((decoder) => {
          if (media.controller.signal.aborted || media.failed) decoder.close();
          else {
            media.decoder = decoder;
            this.frameChanged();
          }
        })
        .catch(fallback);
    }
    return media;
  }

  private sync(
    media: Media,
    clip: MediaClip,
    track: TimelineTrack,
    time: number,
    audioFade: number,
    playing: boolean,
  ) {
    const start = clip.sourceInMs + (time - clip.timelineStartMs) * clip.speed;
    const element = media.element;
    if (!(element instanceof HTMLMediaElement)) return;
    const seconds = Math.max(0, Math.min(start, clip.sourceOutMs - 10) / 1000);
    if (
      element.readyState > 0 &&
      Math.abs(element.currentTime - seconds) > (playing ? 0.22 : 0.012)
    ) {
      element.currentTime = seconds;
    }
    if (playing && this.audio && this.volume && !media.audioNode) {
      media.audioNode = this.audio.createMediaElementSource(element);
      media.blend = this.audio.createGain();
      media.pan = this.audio.createStereoPanner();
      media.audioNode.connect(media.blend).connect(media.pan).connect(this.volume);
      element.muted = false;
    }
    if (media.blend && media.pan) {
      const gain = track.type === 'audio' ? 10 ** (track.gain / 20) : 1;
      media.blend.gain.value = track.muted
        ? 0
        : gain *
          audioFade *
          evaluateKeyframes(clip.keyframes.volume, time - clip.timelineStartMs, clip.volume);
      media.pan.pan.value = track.type === 'audio' ? track.pan : 0;
    }
    if (playing && element.paused) {
      element.playbackRate = clip.speed;
      void element.play().catch(() => undefined);
    } else if (!playing && !element.paused) element.pause();
  }

  private draw(
    ctx: CanvasRenderingContext2D,
    media: Media,
    clip: MediaClip,
    timeline: Timeline,
    time: number,
  ) {
    const local = time - clip.timelineStartMs;
    const proxy = media.decoder?.frame(clip.sourceInMs + local * clip.speed);
    const input = proxy?.image ?? media.element;
    if (
      input instanceof HTMLAudioElement ||
      (input instanceof HTMLVideoElement && input.readyState < 2)
    )
      return undefined;
    const [sourceWidth, sourceHeight] = sourceSize(input);
    if (!sourceWidth || !sourceHeight) return undefined;
    const { width, height } = ctx.canvas;
    const crop = clip.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const transform = clipTransform(clip, time);
    const sx = width / timeline.width;
    const sy = height / timeline.height;
    const fit = Math.min(width / (sourceWidth * crop.w), height / (sourceHeight * crop.h));
    const w = sourceWidth * crop.w * fit;
    const h = sourceHeight * crop.h * fit;
    ctx.save();
    ctx.translate(width / 2 + transform.x * sx, height / 2 + transform.y * sy);
    ctx.rotate((transform.rotation * Math.PI) / 180);
    ctx.scale(transform.scale, transform.scale);
    ctx.globalAlpha *= transform.opacity;
    ctx.filter = clip.effects.map((effect) => effectFilter(effect, sx)).join(' ') || 'none';
    ctx.drawImage(
      input,
      sourceWidth * crop.x,
      sourceHeight * crop.y,
      sourceWidth * crop.w,
      sourceHeight * crop.h,
      -w / 2,
      -h / 2,
      w,
      h,
    );
    ctx.restore();
    return proxy?.timestamp;
  }

  render(
    canvas: HTMLCanvasElement,
    timeline: Timeline,
    assets: ReadonlyMap<string, EditorAsset>,
    time: number,
    playing: boolean,
    volume: number,
    onDecodedFrame?: (ref: string, timestamp: number) => void,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (this.volume) this.volume.gain.value = volume;
    const { width, height } = canvas;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    const relevant = new Set<string>();
    let presented: number | undefined;
    const drawLayer = (
      surface: CanvasRenderingContext2D,
      { media, clip }: { media: Media; clip: MediaClip },
    ) => {
      const timestamp = this.draw(surface, media, clip, timeline, time);
      if (timestamp === undefined) return;
      presented = timestamp;
      onDecodedFrame?.(clip.ref, timestamp);
    };
    for (const track of orderedTracks(timeline.tracks)) {
      if (track.type === 'subtitle') continue;
      const clips = orderedClips(track.clips);
      const active = clips.filter((clip) => clip.timelineStartMs <= time && clipEnd(clip) > time);
      const approaching = playing
        ? clips.find((clip) => clip.timelineStartMs > time && clip.timelineStartMs - time < 500)
        : undefined;
      const approachingAsset = approaching && assets.get(approaching.assetId);
      if (approaching && approachingAsset) {
        const upcoming = this.source(approaching, approachingAsset);
        if (upcoming) {
          relevant.add(approaching.ref);
          upcoming.decoder?.frame(approaching.sourceInMs);
        }
      }
      const sources = active.flatMap((clip) => {
        const asset = assets.get(clip.assetId);
        if (!asset) return [];
        const media = this.source(clip, asset);
        if (!media) return [];
        relevant.add(clip.ref);
        return [{ clip, media }];
      });
      const top = sources.at(-1);
      if (!top) continue;
      const bottom = sources.length === 2 ? sources[0] : undefined;
      const transition = top.clip.transition.type;
      const blend = bottom
        ? Math.min(
            1,
            (time - top.clip.timelineStartMs) / Math.max(1, top.clip.transitionDurationMs),
          )
        : 1;
      this.sync(top.media, top.clip, track, time, blend, playing);
      if (bottom) this.sync(bottom.media, bottom.clip, track, time, 1 - blend, playing);
      if (track.type !== 'video' || !track.visible) continue;
      if (!bottom && track.blendMode === 'NORMAL') {
        drawLayer(ctx, top);
        continue;
      }
      if (this.picture.width !== width || this.picture.height !== height) {
        this.picture.width = width;
        this.picture.height = height;
      }
      const layer = this.picture.getContext('2d');
      if (!layer) continue;
      layer.clearRect(0, 0, width, height);
      if (bottom && transition === 'DISSOLVE') {
        layer.save();
        layer.globalAlpha = 1 - blend;
        drawLayer(layer, bottom);
        layer.globalCompositeOperation = 'lighter';
        layer.globalAlpha = blend;
        drawLayer(layer, top);
        layer.restore();
      } else if (bottom && transition === 'FADE_BLACK') {
        // Match the fading windows of FFmpeg 5.1.9's fadeblack filter (2026-12-04).
        // https://github.com/FFmpeg/FFmpeg/blob/n5.1.9/libavfilter/vf_xfade.c
        const leaving = (1 - blend) * easedProgress(1 - 5 * blend);
        const entering = blend * easedProgress(blend / 0.8);
        layer.save();
        layer.globalAlpha = 1 - leaving - entering;
        layer.fillStyle = '#000';
        layer.fillRect(0, 0, width, height);
        layer.globalCompositeOperation = 'lighter';
        layer.globalAlpha = leaving;
        drawLayer(layer, bottom);
        layer.globalAlpha = entering;
        drawLayer(layer, top);
        layer.restore();
      } else if (bottom && transition === 'WIPE_LEFT') {
        drawLayer(layer, bottom);
        layer.save();
        layer.beginPath();
        layer.rect(width * (1 - blend), 0, width * blend, height);
        layer.clip();
        drawLayer(layer, top);
        layer.restore();
      } else drawLayer(layer, top);
      ctx.globalCompositeOperation = blends[track.blendMode] ?? 'source-over';
      ctx.drawImage(this.picture, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
    canvas.dataset.decoder = presented === undefined ? 'video' : 'webcodecs';
    canvas.dataset.frame = presented === undefined ? '' : String(presented);
    this.captions(ctx, timeline, time);
    for (const [ref, media] of this.entries) {
      if (relevant.has(ref)) continue;
      this.dispose(media);
      this.entries.delete(ref);
    }
  }

  private captions(ctx: CanvasRenderingContext2D, timeline: Timeline, time: number) {
    const { width, height } = ctx.canvas;
    for (const track of orderedTracks(timeline.tracks)) {
      if (track.type !== 'subtitle' || !track.visible || track.muted) continue;
      const clip = track.clips.find((entry) => entry.startMs <= time && entry.endMs > time);
      if (!clip) continue;
      const style = clip.style;
      const size = ((style.fontSize ?? timeline.height * 0.045) * height) / timeline.height;
      const lines = clip.text.split(/\r?\n/);
      ctx.font = `${size}px ${style.fontFamily ?? 'sans-serif'}`;
      ctx.textAlign = style.alignment ?? 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = style.outlineColor ?? '#000000';
      ctx.fillStyle = style.color ?? '#ffffff';
      ctx.lineWidth = ((style.outlineWidth ?? 2) * 2 * height) / timeline.height;
      lines.forEach((line, index) => {
        const x = (style.x ?? 0.5) * width;
        const y = (style.y ?? 0.9) * height - (lines.length - index - 1) * size * 1.15;
        if (ctx.lineWidth > 0) ctx.strokeText(line, x, y);
        ctx.fillText(line, x, y);
      });
    }
  }

  private dispose(media: Media) {
    media.controller.abort();
    media.decoder?.close();
    media.audioNode?.disconnect();
    media.pan?.disconnect();
    media.blend?.disconnect();
    if (media.element instanceof HTMLMediaElement) {
      media.element.pause();
      media.element.removeAttribute('src');
      media.element.load();
    }
  }

  close() {
    this.entries.forEach((media) => this.dispose(media));
    this.entries.clear();
    void this.audio?.close().catch(() => undefined);
  }
}
