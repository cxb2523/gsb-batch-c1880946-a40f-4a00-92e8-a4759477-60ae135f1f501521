import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { keyframeSchema, phaseOneTransitions, timelineSchema } from '@video/contracts';
import { expect, it } from 'vitest';

import vectors from '../../../packages/contracts/keyframe-test-vectors.json' with { type: 'json' };
import { validateEditorTimeline } from '../src/modules/versions/timeline-validation.js';
import { compileEditorRender } from '../src/worker/editor-compiler.js';
import { frameExpression } from '../src/worker/editor-expressions.js';
import { graphFileOption } from '../src/worker/media-tools.js';

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
const a = 'f09a497f-4c15-4d5d-b267-11ac7b333cd1';
const b = '8982b146-dd27-406c-9eb1-58840fe45d6e';
const media = (ref: string, assetId: string, start: number) => ({
  ref,
  assetId,
  sourceInMs: 0,
  sourceOutMs: 2000,
  timelineStartMs: start,
});

it('compiles and really renders a layered 240×135 timeline of three seconds with ffmpeg', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'video-editor-render-'));
  try {
    const first = join(cwd, 'red.mp4');
    const second = join(cwd, 'blue.mp4');
    const output = join(cwd, 'result.mp4');
    for (const [color, frequency, path] of [
      ['red', '440', first],
      ['blue', '660', second],
    ] as const) {
      await run(
        ffmpeg,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `color=c=${color}:s=160x90:r=30`,
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=${frequency}:sample_rate=48000`,
          '-t',
          '2',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          path,
        ],
        { timeout: 30000 },
      );
    }
    const timeline = timelineSchema.parse({
      version: 1,
      width: 240,
      height: 135,
      fps: 30,
      durationMs: 3000,
      tracks: [
        {
          id: 'main',
          order: 0,
          type: 'video',
          clips: [
            media('first', a, 0),
            {
              ...media('second', b, 1000),
              transition: { type: 'DISSOLVE' },
              transitionDurationMs: 1000,
              effects: [
                { type: 'saturation', params: { amount: 1.2 } },
                { type: 'contrast', params: { amount: 0.1 } },
              ],
            },
          ],
        },
        {
          id: 'pip',
          order: 1,
          type: 'video',
          blendMode: 'SCREEN',
          muted: true,
          clips: [
            {
              ...media('pip', a, 500),
              sourceOutMs: 1000,
              transform: { x: 15, y: -12, scale: 0.4, rotation: 15, opacity: 0.7 },
              keyframes: {
                'transform.x': [
                  { tMs: 0, v: 0 },
                  { tMs: 800, v: 15, easing: 'ease' },
                ],
              },
              effects: [{ type: 'invert', params: {} }],
            },
          ],
        },
        {
          id: 'music',
          order: 2,
          type: 'audio',
          gain: -3,
          pan: 0.25,
          clips: [
            {
              ...media('music', b, 500),
              sourceOutMs: 1000,
              speed: 0.5,
              volume: 0.2,
              keyframes: {
                volume: [
                  { tMs: 0, v: 0 },
                  { tMs: 1200, v: 0.75 },
                ],
              },
            },
          ],
        },
        {
          id: 'captions',
          order: 3,
          type: 'subtitle',
          clips: [{ ref: 'caption', startMs: 500, endMs: 1500, text: 'Sample subtitle' }],
        },
      ],
    });
    expect(() => validateEditorTimeline(timeline)).not.toThrow();
    const command = compileEditorRender(
      timeline,
      [
        { id: a, type: 'VIDEO', audio: true, path: first },
        { id: b, type: 'VIDEO', audio: true, path: second },
      ],
      { width: 240, height: 135, startMs: 0, durationMs: 3000, output },
    );
    expect(command.args.map((arg) => (arg.startsWith(cwd) ? arg.slice(cwd.length + 1) : arg)))
      .toMatchInlineSnapshot(`
      [
        "-hide_banner",
        "-nostdin",
        "-y",
        "-loglevel",
        "warning",
        "-filter_complex_threads",
        "1",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        "red.mp4",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        "blue.mp4",
        "-filter_complex_script",
        "timeline.ffgraph",
        "-map",
        "[v23]",
        "-map",
        "[v26]",
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv444p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        "result.mp4",
      ]
    `);
    expect(command.graph).toContain('xfade=transition=fade:duration=1.000000:offset=1.000000');
    expect(command.graph).toContain(
      'amix=inputs=4:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11',
    );
    await writeFile(join(cwd, 'timeline.ffgraph'), command.graph);
    await writeFile(join(cwd, 'captions.ass'), command.ass ?? '');
    const graphOption = await graphFileOption(ffmpeg);
    await run(
      ffmpeg,
      command.args.map((arg) => (arg === '-filter_complex_script' ? graphOption : arg)),
      { cwd, timeout: 45000 },
    );
    const { stdout } = await run(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,duration',
      '-of',
      'csv=p=0',
      output,
    ]);
    expect(stdout.trim()).toBe('240,135,3.000000');
    for (const transition of phaseOneTransitions.filter((type) => type !== 'DISSOLVE')) {
      const variant = structuredClone(timeline);
      const firstTrack = variant.tracks.find((entry) => entry.id === 'main');
      const incoming = firstTrack?.type === 'video' ? firstTrack.clips[1] : undefined;
      if (!incoming) throw new Error('No transition fixture');
      incoming.transition.type = transition;
      if (transition === 'CUT') {
        incoming.transitionDurationMs = 0;
        incoming.timelineStartMs = 2000;
        incoming.sourceOutMs = 1000;
      }
      incoming.effects.push(
        { type: 'blur', params: { radius: 3 } },
        { type: 'brightness', params: { amount: 0.15 } },
        { type: 'grayscale', params: { amount: 0.5 } },
      );
      const target = join(cwd, transition + '.mp4');
      validateEditorTimeline(variant);
      const graph = compileEditorRender(
        variant,
        [
          { id: a, type: 'VIDEO', audio: true, path: first },
          { id: b, type: 'VIDEO', audio: true, path: second },
        ],
        { width: 240, height: 135, startMs: 0, durationMs: 3000, output: target },
        graphOption,
      );
      await writeFile(join(cwd, 'timeline.ffgraph'), graph.graph);
      await run(ffmpeg, graph.args, { cwd, timeout: 45000 });
      const meta = await run(ffprobe, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,duration',
        '-of',
        'csv=p=0',
        target,
      ]);
      expect(meta.stdout.trim()).toBe('240,135,3.000000');
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 90000);

it.each(vectors)('FFmpeg geq · $name', async ({ points, fallback, samples }) => {
  const frames = Math.max(...samples.map(({ timeMs }) => timeMs)) / 50 + 1;
  const expression = `(${frameExpression(keyframeSchema.array().parse(points), fallback, 'T')}+100)*100+0.5`;
  const result = await run(
    ffmpeg,
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'nullsrc=s=16x16:r=20',
      '-vf',
      `format=gray16le,geq=lum='${expression}'`,
      '-frames:v',
      String(frames),
      '-c:v',
      'rawvideo',
      '-threads',
      '1',
      '-pix_fmt',
      'gray16le',
      '-f',
      'rawvideo',
      '-',
    ],
    { encoding: 'buffer', timeout: 30000 },
  );
  expect(result.stdout.length).toBe(frames * 16 * 16 * 2);
  for (const { timeMs, expected } of samples) {
    const actual = result.stdout.readUInt16LE((timeMs / 50) * 16 * 16 * 2) / 100 - 100;
    expect(
      Math.abs(actual - expected),
      `${timeMs} ms, expected ${expected}, got ${actual}`,
    ).toBeLessThan(0.5);
  }
});
