import {
  type ColorGrade,
  type MediaClip,
  type Timeline,
  clipEnd,
  defaultTransform,
  type masterEncodingSchema,
  mediaDuration,
  orderedClips,
  orderedTracks,
} from '@video/contracts';
import type { z } from 'zod';

import { type LutDomain, gradeToFilters } from '../modules/grading/grade-to-ffmpeg.js';
import { ffmpegEffect, frameExpression, tempoFilters } from './editor-expressions.js';
import { subtitlesFile } from './editor-subtitles.js';

type Input = { id: string; path: string; type: 'VIDEO' | 'AUDIO' | 'IMAGE'; audio: boolean };
type Settings = {
  width: number;
  height: number;
  startMs: number;
  durationMs: number;
  output: string;
  grades?: readonly ColorGrade[];
  lutDomains?: ReadonlyMap<string, LutDomain>;
  hls?: boolean;
  master?: { encoding: z.infer<typeof masterEncodingSchema> };
};
const xfade = { DISSOLVE: 'fade', FADE_BLACK: 'fadeblack', WIPE_LEFT: 'wipeleft' } as const;
const blends = {
  ADD: 'min(255,A+B)',
  SCREEN: '255-(255-A)*(255-B)/255',
  MULTIPLY: 'A*B/255',
  OVERLAY: 'if(lt(A,127.5),2*A*B/255,255-2*(255-A)*(255-B)/255)',
} as const;
const seconds = (ms: number) => (ms / 1000).toFixed(6);

const masterVideoCodecs = {
  h264: 'libx264',
  hevc: 'libx265',
  prores: 'prores_ks',
  av1: 'libaom-av1',
} as const;
const masterLayouts = { 1: 'mono', 2: 'stereo', 6: '5.1' } as const;

/**
 * Canonical decode interpretation for every video clip. Untagged proxies and phone footage make
 * swscale/browsers infer the matrix from resolution (BT.601 below HD, BT.709 at/above HD), which
 * moves LUT colours between the proxy render and the original/master render. Naming BT.709 TV
 * range explicitly keeps the whole grading chain on one colour space.
 * https://ffmpeg.org/ffmpeg-filters.html#scale-1 (2026-12-10)
 */
const videoDecodeColor = 'scale=in_color_matrix=bt709:in_range=tv';
const bt709StreamTags: string[] = [
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_range',
  'tv',
];

/**
 * Encode-side finish for the graded proxy, reference preview and editor export. It mirrors the
 * BT.709 tail of {@link masterFormat} so transcoded proxies and masters carry identical matrix,
 * range and VUI tags and the same LUT pixels survive the final conversion. Odd canvases cannot
 * run the `colorspace` filter; the scale pass still normalises matrix/range for them.
 */
function bt709EncodeFinish(pixelFormat: string, oddSize: boolean) {
  if (oddSize) return `scale=out_color_matrix=bt709:out_range=tv,format=${pixelFormat}`;
  return `scale=out_color_matrix=bt709:out_range=tv,format=${pixelFormat},colorspace=iall=bt709:irange=tv:all=bt709:range=tv:format=${pixelFormat},setsar=1`;
}

/** FFmpeg colorspace and loudnorm, https://ffmpeg.org/ffmpeg-filters.html (2026-12-04). */
function masterFormat(encoding: z.infer<typeof masterEncodingSchema>) {
  const {
    width,
    height,
    colorSpace,
    fps,
    bitDepth,
    videoCodec,
    audioCodec,
    audioBitrate,
    audioBitDepth,
    videoBitrate,
    sampleRate,
    audioLoudness,
    audioChannels,
    container,
  } = encoding;
  const format = videoCodec === 'prores' ? 'yuv422p10' : bitDepth === 10 ? 'yuv420p10' : 'yuv420p';
  const pixelFormat = format === 'yuv420p' ? format : format + 'le';
  const space = colorSpace === 'bt2020' ? 'bt2020' : 'bt709';
  const transfer = colorSpace === 'srgb' ? ':trc=iec61966-2-1' : '';
  return {
    video: `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps},scale=out_color_matrix=bt709,format=${pixelFormat},colorspace=iall=bt709:irange=tv:all=${space}${transfer}:range=tv:format=${format},setsar=1`,
    audio: `aresample=48000:out_chlayout=${masterLayouts[audioChannels]},loudnorm=I=${audioLoudness}:TP=-1.5:LRA=11,aresample=${sampleRate}:out_chlayout=${masterLayouts[audioChannels]}`,
    args: [
      '-c:v',
      masterVideoCodecs[videoCodec],
      '-threads',
      '2',
      '-pix_fmt',
      pixelFormat,
      '-b:v',
      videoBitrate + 'k',
      ...(videoCodec === 'h264' || videoCodec === 'hevc' ? ['-preset', 'veryfast'] : []),
      ...(videoCodec === 'hevc' && container === 'mp4' ? ['-tag:v', 'hvc1'] : []),
      ...(videoCodec === 'prores' ? ['-profile:v', '3'] : []),
      ...(videoCodec === 'av1' ? ['-cpu-used', '6'] : []),
      '-c:a',
      audioCodec === 'aac' ? 'aac' : 'pcm_s' + (audioBitDepth ?? 16) + 'le',
      ...(audioCodec === 'aac' ? ['-b:a', audioBitrate + 'k'] : []),
      ...(container === 'mkv' ? [] : ['-movflags', '+faststart']),
    ],
  };
}

function transformFilters(clip: MediaClip, scaleX: number, scaleY: number) {
  const { keyframes: kf, transform: base = defaultTransform } = clip;
  const opacityPoints = kf.opacity?.length ? kf.opacity : kf['transform.opacity'];
  const opacity = frameExpression(opacityPoints, base.opacity, 'T');
  if (
    base.x === 0 &&
    base.y === 0 &&
    base.scale === 1 &&
    base.rotation === 0 &&
    !kf['transform.x']?.length &&
    !kf['transform.y']?.length &&
    !kf['transform.scale']?.length &&
    !kf['transform.rotation']?.length
  ) {
    return opacity === '1'
      ? []
      : [`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${opacity})'`];
  }
  const x = frameExpression(kf['transform.x'], base.x, 'T');
  const y = frameExpression(kf['transform.y'], base.y, 'T');
  const zoom = frameExpression(kf['transform.scale'], base.scale, 'T');
  const angle = `(${frameExpression(kf['transform.rotation'], base.rotation, 'T')})*PI/180`;
  const dx = `(X-W/2-(${x})*${scaleX})`;
  const dy = `(Y-H/2-(${y})*${scaleY})`;
  const sx = `(W/2+(${dx}*cos(${angle})+${dy}*sin(${angle}))/(${zoom}))`;
  const sy = `(H/2+(-${dx}*sin(${angle})+${dy}*cos(${angle}))/(${zoom}))`;
  const color = (channel: string) => `${channel}(${sx},${sy})`;
  const alpha = `if(between(${sx},0,W-1)*between(${sy},0,H-1),alpha(${sx},${sy})*(${opacity}),0)`;
  return [`geq=r='${color('r')}':g='${color('g')}':b='${color('b')}':a='${alpha}'`];
}

/** FFmpeg filters and xfade options, https://ffmpeg.org/ffmpeg-filters.html (2026-12-04). */
export function compileEditorRender(
  timeline: Timeline,
  inputs: Input[],
  settings: Settings,
  graphOption = '-filter_complex_script',
) {
  const { width, height, startMs, durationMs, output } = settings;
  const inputMap = new Map(inputs.map((input, index) => [input.id, { ...input, index }]));
  const graph: string[] = [];
  let sequence = 0;
  const filter = (source: string, operation: string) => {
    const label = `[v${++sequence}]`;
    graph.push(`${source}${operation}${label}`);
    return label;
  };
  const split = (label: string) => {
    const first = `[v${++sequence}]`;
    const second = `[v${++sequence}]`;
    graph.push(`${label}split=2${first}${second}`);
    return [first, second] as const;
  };
  function applyGrades(label: string, grades: readonly ColorGrade[]) {
    const steps = [...grades]
      .sort((left, right) => left.order - right.order)
      .map((grade) => gradeToFilters(grade, settings.lutDomains?.get(grade.lutAssetId ?? '')));
    if (!steps.some(({ filters, lut }) => filters.length || lut)) return label;
    const [color, maskSource] = split(label);
    let current = color;
    for (const { filters, lut } of steps) {
      if (filters.length) current = filter(current, filters.join(','));
      if (!lut) continue;
      current = filter(current, 'format=gbrp');
      if (lut.blend) {
        const [original, converted] = split(current);
        const processed = filter(converted, lut.filter);
        current = filter(original + processed, lut.blend);
      } else {
        current = filter(current, lut.filter);
      }
    }
    return filter(
      filter(current, 'format=gbrp') + filter(maskSource, 'alphaextract'),
      'alphamerge,format=gbrap',
    );
  }
  const clipGrades = new Map<string, ColorGrade[]>();
  const globalGrades: ColorGrade[] = [];
  for (const grade of settings.grades ?? []) {
    if (grade.scope === 'GLOBAL') globalGrades.push(grade);
    else if (grade.clipRef) {
      const grades = clipGrades.get(grade.clipRef) ?? [];
      grades.push(grade);
      clipGrades.set(grade.clipRef, grades);
    }
  }
  const color = (transparent: boolean, length: number) =>
    colorFilter(transparent, Math.max(1, length));
  const colorFilter = (transparent: boolean, length: number) =>
    filter(
      '',
      `color=c=black@${transparent ? 0 : 1}:s=${width}x${height}:r=${timeline.fps}:d=${seconds(length)},format=gbrap,settb=AVTB`,
    );
  const frameRate = `fps=${timeline.fps},settb=AVTB`;
  const append = (left: string, right: string) =>
    filter(left + right, `concat=n=2:v=1:a=0,${frameRate},format=gbrap`);
  const audios: string[] = [];
  let picture = color(false, timeline.durationMs);
  for (const track of orderedTracks(timeline.tracks)) {
    if (track.type === 'subtitle') continue;
    let layer: string | undefined;
    let end = 0;
    const clips = orderedClips(track.clips);
    for (const [index, clip] of clips.entries()) {
      const input = inputMap.get(clip.assetId);
      if (!input) throw new Error('TIMELINE_INPUT_MISSING');
      const duration = mediaDuration(clip);
      if (!track.muted && input.audio) {
        const audio = clip.keyframes.volume;
        const volume = frameExpression(audio, clip.volume, 't');
        const gain = track.type === 'audio' ? 10 ** (track.gain / 20) : 1;
        const pan = track.type === 'audio' ? track.pan : 0;
        const incoming = clip.transitionDurationMs;
        const outgoing = clips[index + 1]?.transitionDurationMs ?? 0;
        audios.push(
          filter(
            `[${input.index}:a:0]`,
            [
              `atrim=start=${seconds(clip.sourceInMs)}:end=${seconds(clip.sourceOutMs)}`,
              'asetpts=PTS-STARTPTS',
              ...tempoFilters(clip.speed),
              'aresample=48000',
              'aformat=sample_fmts=fltp:channel_layouts=stereo',
              `volume='(${volume})*${gain}':eval=frame`,
              `pan=stereo|c0=${Math.min(1, 1 - pan)}*c0|c1=${Math.min(1, 1 + pan)}*c1`,
              ...(incoming ? [`afade=t=in:d=${seconds(incoming)}`] : []),
              ...(outgoing
                ? [`afade=t=out:st=${seconds(duration - outgoing)}:d=${seconds(outgoing)}`]
                : []),
              `adelay=${clip.timelineStartMs}:all=1`,
            ].join(','),
          ),
        );
      }
      if (track.type !== 'video' || !track.visible) continue;
      const crop = clip.crop;
      let source = filter(
        `[${input.index}:v:0]`,
        [
          ...(input.type === 'IMAGE'
            ? [
                'loop=loop=-1:size=1:start=0',
                `trim=duration=${seconds(duration)}`,
                'setpts=PTS-STARTPTS',
              ]
            : [
                `trim=start=${seconds(clip.sourceInMs)}:end=${seconds(clip.sourceOutMs)}`,
                `setpts=(PTS-STARTPTS)/${clip.speed}`,
              ]),
          frameRate,
          // Images are already RGB; video inputs must name their decode matrix/range before the
          // first YUV→RGB conversion so clip/global grades see the same values as the master chain.
          ...(input.type === 'IMAGE' ? ['format=rgb24'] : [videoDecodeColor]),
          'format=rgba',
          ...(crop
            ? [
                `crop=w='max(1,floor(iw*${crop.w}))':h='max(1,floor(ih*${crop.h}))':x='floor(iw*${crop.x})':y='floor(ih*${crop.y})':exact=1`,
              ]
            : []),
          ...clip.effects.map(ffmpegEffect),
          `scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease`,
          'setsar=1',
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
          'format=gbrap',
          ...transformFilters(clip, width / timeline.width, height / timeline.height),
        ].join(','),
      );
      source = applyGrades(source, clipGrades.get(clip.ref) ?? []);
      const gap = clip.timelineStartMs - end;
      if (gap >= 1000 / timeline.fps - 0.5)
        layer = layer ? append(layer, color(true, gap)) : color(true, gap);
      const transition = clip.transition.type;
      if (!layer) layer = source;
      else if (transition === 'CUT') layer = append(layer, source);
      else if (
        transition === 'DISSOLVE' ||
        transition === 'FADE_BLACK' ||
        transition === 'WIPE_LEFT'
      ) {
        layer = filter(
          layer + source,
          `xfade=transition=${xfade[transition]}:duration=${seconds(clip.transitionDurationMs)}:offset=${seconds(clip.timelineStartMs)},${frameRate},format=gbrap`,
        );
      } else throw new Error(`TRANSITION_NOT_IMPLEMENTED: ${transition} 即将支持`);
      end = clipEnd(clip);
    }
    if (!layer || track.type !== 'video') continue;
    if (track.blendMode !== 'NORMAL') {
      const tail = timeline.durationMs - end;
      if (tail >= 1000 / timeline.fps - 0.5) layer = append(layer, color(true, tail));
      const [original, lower] = split(picture);
      const [upper, maskSource] = split(layer);
      const blended = filter(
        lower + upper,
        `blend=all_expr='${blends[track.blendMode]}':shortest=1`,
      );
      const mask = filter(maskSource, 'alphaextract');
      layer = filter(blended + mask, 'alphamerge');
      picture = original;
    }
    picture = filter(
      picture + layer,
      'overlay=eof_action=pass:repeatlast=0:format=gbrp,format=gbrap',
    );
  }
  picture = applyGrades(picture, globalGrades);
  const ass = subtitlesFile(timeline);
  if (ass) picture = filter(picture, 'ass=captions.ass');
  const master = settings.master && masterFormat(settings.master.encoding);
  const oddSize = width % 2 === 1 || height % 2 === 1;
  const pixelFormat = oddSize ? 'yuv444p' : 'yuv420p';
  picture = filter(
    picture,
    `trim=start=${seconds(startMs)}:duration=${seconds(durationMs)},setpts=PTS-STARTPTS,${master?.video ?? bt709EncodeFinish(pixelFormat, oddSize)}`,
  );
  const silence = filter('', `anullsrc=r=48000:cl=stereo:d=${seconds(timeline.durationMs)}`);
  const mixed = audios.length
    ? filter(
        silence + audios.join(''),
        `amix=inputs=${audios.length + 1}:duration=first:dropout_transition=0:normalize=0${master ? '' : ',loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000:out_chlayout=stereo'}`,
      )
    : silence;
  const audio = filter(
    mixed,
    `atrim=start=${seconds(startMs)}:duration=${seconds(durationMs)},asetpts=PTS-STARTPTS${master ? ',' + master.audio : ''}`,
  );
  return {
    ass,
    args: [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-loglevel',
      'warning',
      '-filter_complex_threads',
      '1',
      ...inputs.flatMap((input) => ['-protocol_whitelist', 'file,pipe', '-i', input.path]),
      graphOption,
      'timeline.ffgraph',
      '-map',
      picture,
      '-map',
      audio,
      ...(master?.args ?? [
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-preset',
        'veryfast',
        '-crf',
        '21',
        '-pix_fmt',
        pixelFormat,
        ...(oddSize ? [] : bt709StreamTags),
        ...(settings.hls ? ['-force_key_frames', 'expr:gte(t,n_forced*6)'] : []),
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
      ]),
      '-progress',
      'pipe:1',
      '-nostats',
      output,
    ],
    graph: graph.join(';\n'),
  };
}
