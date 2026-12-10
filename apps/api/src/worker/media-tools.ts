import { execFile } from 'node:child_process';
import { basename } from 'node:path';

import type { Asset } from '@prisma/client';
import { z } from 'zod';

import { InvalidAsset, MediaToolError } from './queue.js';

const allowedFormats =
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,flac,ogg,image2,image2pipe,jpeg_pipe,png_pipe,webp_pipe,gif';
const inputLimits = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', allowedFormats];

export function execute(
  executable: string,
  args: string[],
  timeout: number,
  progress?: (microseconds: number) => void,
  cwd?: string,
) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      {
        timeout,
        cwd,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const clean = args.reduce(
          (output, arg) =>
            arg.startsWith('/') || /^[a-z]:[\\/]/i.test(arg)
              ? output.replaceAll(arg, basename(arg))
              : output,
          stderr,
        );
        const exitCode =
          !error.killed && !error.signal && typeof error.code === 'number' ? error.code : undefined;
        reject(
          new MediaToolError(
            clean.trim().slice(-2000) || '媒体工具执行失败（' + (error.code ?? error.name) + '）',
            exitCode,
          ),
        );
      },
    );
    if (!progress) return;
    let pending = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const match = /^out_time_us=(\d+)$/.exec(line);
        if (match) progress(Number(match[1]));
      }
    });
  });
}

const stream = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  avg_frame_rate: z.string().optional(),
  r_frame_rate: z.string().optional(),
  channels: z.number().int().optional(),
  sample_rate: z.string().optional(),
  disposition: z.object({ attached_pic: z.number().optional() }).optional(),
});
const mediaInfo = z.object({
  streams: z.array(stream),
  format: z.object({
    duration: z.string().optional(),
    bit_rate: z.string().optional(),
    format_name: z.string().optional(),
  }),
});
function positiveInt(value: number) {
  return Number.isFinite(value) && value > 0 && value <= 2147483647 ? Math.round(value) : null;
}
function frameRate(value: string | undefined) {
  if (!value) return null;
  const [numerator, denominator = '1'] = value.split('/');
  const rate = Number(numerator) / Number(denominator);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}
export type ToolConfig = { FFMPEG_PATH: string; FFPROBE_PATH: string };

const graphOptions = new Map<string, Promise<'-filter_complex_script' | '-/filter_complex'>>();
export function graphFileOption(executable: string) {
  const existing = graphOptions.get(executable);
  if (existing) return existing;
  // New FFmpeg uses the option-file syntax. Debian bookworm ships the prior script option.
  // https://ffmpeg.org/ffmpeg.html#Options (2026-12-04)
  const option = execute(executable, ['-hide_banner', '-h', 'full'], 20000).then((help) =>
    help.includes('-filter_complex_script')
      ? ('-filter_complex_script' as const)
      : ('-/filter_complex' as const),
  );
  graphOptions.set(executable, option);
  void option.catch(() => graphOptions.delete(executable));
  return option;
}

export async function probe(config: ToolConfig, input: string, kind: Asset['type']) {
  // ffprobe JSON writer and demuxer options, consulted 2026-12-03: https://ffmpeg.org/ffprobe.html
  let raw: string;
  try {
    raw = await execute(
      config.FFPROBE_PATH,
      ['-v', 'error', ...inputLimits, '-of', 'json', '-show_streams', '-show_format', input],
      60000,
    );
  } catch (error) {
    if (error instanceof MediaToolError && error.exitCode !== undefined) {
      throw new InvalidAsset('ffprobe 校验失败：' + error.message);
    }
    throw error;
  }
  const { streams, format } = mediaInfo.parse(JSON.parse(raw) as unknown);
  const video = streams.find(
    (entry) => entry.codec_type === 'video' && entry.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((entry) => entry.codec_type === 'audio');
  const picked = kind === 'AUDIO' ? audio : video;
  if (
    !picked ||
    (kind === 'IMAGE' &&
      !/^(image2|jpeg_pipe|png_pipe|webp_pipe|gif)/.test(format.format_name ?? ''))
  ) {
    throw new InvalidAsset('实际媒体格式与声明的素材类型不匹配');
  }
  return {
    durationMs: kind === 'IMAGE' ? null : positiveInt(Number(format.duration) * 1000),
    width: kind === 'AUDIO' ? null : positiveInt(video?.width ?? 0),
    height: kind === 'AUDIO' ? null : positiveInt(video?.height ?? 0),
    fps:
      kind === 'VIDEO'
        ? (frameRate(video?.avg_frame_rate) ?? frameRate(video?.r_frame_rate))
        : null,
    codec: picked.codec_name?.slice(0, 64) ?? null,
    bitrate: positiveInt(Number(format.bit_rate)),
    audioChannels: positiveInt(audio?.channels ?? 0),
    sampleRate: positiveInt(Number(audio?.sample_rate)),
  };
}

export function transcode(
  config: ToolConfig,
  input: string,
  output: string,
  kind: 'VIDEO' | 'AUDIO',
  progress: (us: number) => void,
) {
  const tracks =
    kind === 'VIDEO'
      ? [
          '-map',
          '0:V:0',
          '-map',
          '0:a:0?',
          '-vf',
          // Name BT.709 TV range on both decode and encode so generated proxies carry explicit
          // colour metadata and match the graded proxy/master chain instead of relying on
          // swscale's resolution-based matrix default.
          // https://ffmpeg.org/ffmpeg-filters.html#scale-1 (2026-12-10)
          'scale=-2:trunc(min(720\\,ih)/2)*2:in_color_matrix=bt709:in_range=tv,scale=out_color_matrix=bt709:out_range=tv',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-color_range',
          'tv',
          '-preset',
          'veryfast',
          '-crf',
          '28',
        ]
      : ['-map', '0:a:0', '-vn'];
  return runFfmpeg(
    config,
    input,
    [
      '-progress',
      'pipe:1',
      '-nostats',
      ...tracks,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
    ],
    output,
    progress,
  );
}

export function thumbnail(config: ToolConfig, input: string, output: string, height: number) {
  return runFfmpeg(
    config,
    input,
    ['-map', '0:V:0', '-vf', 'scale=-2:min(' + height + '\\,ih)', '-frames:v', '1', '-update', '1'],
    output,
  );
}

export function waveform(config: ToolConfig, input: string, output: string) {
  return runFfmpeg(
    config,
    input,
    [
      '-filter_complex',
      '[0:a:0]showwavespic=s=720x96:colors=1c71d8[waves]',
      '-map',
      '[waves]',
      '-frames:v',
      '1',
      '-update',
      '1',
    ],
    output,
  );
}

function runFfmpeg(
  config: ToolConfig,
  input: string,
  args: string[],
  output: string,
  progress?: (us: number) => void,
) {
  // ffmpeg progress output and options, consulted 2026-12-03: https://ffmpeg.org/ffmpeg.html
  return execute(
    config.FFMPEG_PATH,
    [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-filter_threads',
      '1',
      '-filter_complex_threads',
      '1',
      ...inputLimits,
      '-threads',
      '1',
      '-i',
      input,
      ...args,
      '-threads',
      '1',
      '-y',
      output,
    ],
    30 * 60 * 1000,
    progress,
  );
}
