import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { masterEncodingSchema, neutralColorGrade, timelineSchema } from '@video/contracts';
import { expect, it } from 'vitest';

import { compileEditorRender } from '../src/worker/editor-compiler.js';
import { graphFileOption } from '../src/worker/media-tools.js';

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
const assetId = 'f09a497f-4c15-4d5d-b267-11ac7b333cd1';
const lutId = 'f1111111-1111-4111-8111-111111111111';
// Full channel inversion on a 2x2 cube (row order: R fastest).
const invertCube = 'LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n';

const timeline = timelineSchema.parse({
  version: 1,
  width: 160,
  height: 90,
  fps: 25,
  durationMs: 1000,
  tracks: [
    {
      id: 'video',
      order: 0,
      type: 'video',
      clips: [{ ref: 'clip-a', assetId, sourceInMs: 0, sourceOutMs: 1000, timelineStartMs: 0 }],
    },
  ],
});

async function rawFrame(file: string) {
  const { stdout } = await run(
    ffmpeg,
    ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', timeout: 30000, maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout as Buffer;
}
function centerPixel(buf: Buffer, width: number, height: number) {
  const i = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 3;
  return [buf[i]!, buf[i + 1]!, buf[i + 2]!];
}
async function probeMeta(file: string) {
  const { stdout } = await run(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'stream=width,height,pix_fmt,color_space,color_primaries,color_transfer,color_range',
    '-of',
    'compact',
    file,
  ]);
  return stdout.replace(/\n+/g, ' ').trim();
}

it('names the BT.709 decode/encode chain and keeps the intensity blend expression', async () => {
  const graphOption = await graphFileOption(ffmpeg);
  const grade = {
    ...neutralColorGrade,
    scope: 'CLIP' as const,
    clipRef: 'clip-a',
    lutAssetId: lutId,
    lutIntensity: 0.35,
  };
  const command = compileEditorRender(
    timeline,
    [{ id: assetId, type: 'VIDEO' as const, audio: false, path: 'source.mp4' }],
    {
      width: 160,
      height: 90,
      startMs: 0,
      durationMs: 1000,
      output: 'out.mp4',
      grades: [grade],
      lutDomains: new Map([[lutId, { min: [0, 0, 0], max: [1, 1, 1] }]]),
    },
    graphOption,
  );
  expect(command.graph).toContain('scale=in_color_matrix=bt709:in_range=tv');
  expect(command.graph).toContain('lut3d=file=' + lutId + '.cube:interp=tetrahedral');
  expect(command.graph).toContain("blend=all_expr='A*0.65+B*0.35'");
  expect(command.graph).toContain(
    'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,colorspace=iall=bt709:irange=tv:all=bt709:range=tv:format=yuv420p,setsar=1',
  );
  expect(command.args).toEqual(
    expect.arrayContaining(['-colorspace', 'bt709', '-color_primaries', 'bt709']),
  );

  // Odd canvases take the scale-only finish and no VUI tag flags (matches the 240x135 snapshot).
  const odd = compileEditorRender(
    { ...timeline, width: 161, height: 91 },
    [{ id: assetId, type: 'VIDEO' as const, audio: false, path: 'source.mp4' }],
    { width: 161, height: 91, startMs: 0, durationMs: 1000, output: 'odd.mp4' },
    graphOption,
  );
  expect(odd.graph).toContain('scale=out_color_matrix=bt709:out_range=tv,format=yuv444p');
  expect(odd.args).not.toContain('-color_primaries');
}, 30000);

it('renders LUT intensity 0..1 continuously with 0 equal to the ungraded look', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'videosystem-lut-chain-'));
  try {
    const source = join(cwd, 'source.mp4');
    await run(
      ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=160x90:r=25',
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-pix_fmt',
        'yuv420p',
        source,
      ],
      { cwd, timeout: 30000 },
    );
    await writeFile(join(cwd, lutId + '.cube'), invertCube, 'utf8');
    const graphOption = await graphFileOption(ffmpeg);
    const pixels: Record<number, number[]> = {};
    for (const intensity of [0, 0.5, 1]) {
      const output = join(cwd, `i-${intensity}.mp4`);
      const grade = {
        ...neutralColorGrade,
        scope: 'CLIP' as const,
        clipRef: 'clip-a',
        lutAssetId: lutId,
        lutIntensity: intensity,
      };
      const command = compileEditorRender(
        timeline,
        [{ id: assetId, type: 'VIDEO', audio: false, path: source }],
        {
          width: 160,
          height: 90,
          startMs: 0,
          durationMs: 1000,
          output,
          grades: [grade],
          lutDomains: new Map([[lutId, { min: [0, 0, 0], max: [1, 1, 1] }]]),
        },
        graphOption,
      );
      await writeFile(join(cwd, 'timeline.ffgraph'), command.graph, 'utf8');
      await run(
        ffmpeg,
        command.args.map((arg) => (arg === '-filter_complex_script' ? graphOption : arg)),
        { cwd, timeout: 45000 },
      );
      const buf = await rawFrame(output);
      pixels[intensity] = centerPixel(buf, 160, 90);
      const meta = await probeMeta(output);
      expect(meta).toContain('color_primaries=bt709');
    }
    // intensity 0 keeps the red source; intensity 1 inverts red -> cyan; 0.5 lands near neutral.
    expect(pixels[0]![0]).toBeGreaterThan(200);
    expect(pixels[0]![1]).toBeLessThan(70);
    expect(pixels[0]![2]).toBeLessThan(70);
    expect(pixels[1]![0]).toBeLessThan(80);
    expect(pixels[1]![1]).toBeGreaterThan(180);
    expect(pixels[1]![2]).toBeGreaterThan(180);
    const mid = pixels[0.5]!;
    expect(Math.max(...mid) - Math.min(...mid)).toBeLessThan(90);
    expect(mid.reduce((a, b) => a + b, 0) / 3).toBeGreaterThan(90);
    expect(mid.reduce((a, b) => a + b, 0) / 3).toBeLessThan(190);
    // Monotonic blend tracking against the measured endpoints.
    const expected = pixels[0]!.map((c, k) => Math.round(c * 0.5 + pixels[1]![k]! * 0.5));
    expect(Math.max(...mid.map((c, k) => Math.abs(c - (expected[k] ?? 0))))).toBeLessThan(24);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 90000);

it('keeps landscape, portrait and square masters on the tagged BT.709 chain', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'videosystem-lut-specs-'));
  try {
    const source = join(cwd, 'source.mp4');
    await run(
      ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x90:rate=25',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        source,
      ],
      { cwd, timeout: 30000 },
    );
    const graphOption = await graphFileOption(ffmpeg);
    const specs = [
      { code: 'H', width: 320, height: 180 },
      { code: 'V', width: 180, height: 320 },
      { code: 'S', width: 320, height: 320 },
    ];
    for (const spec of specs) {
      const encoding = masterEncodingSchema.parse({
        width: spec.width,
        height: spec.height,
        fps: 25,
        videoCodec: 'h264',
        videoBitrate: 900,
        audioCodec: 'aac',
        audioBitrate: 128,
        audioChannels: 2,
        sampleRate: 48000,
        container: 'mp4',
        bitDepth: 8,
        colorSpace: 'bt709',
        audioLoudness: -23,
      });
      const output = join(cwd, `master-${spec.code}.mp4`);
      const command = compileEditorRender(
        timeline,
        [{ id: assetId, type: 'VIDEO', audio: true, path: source }],
        {
          width: 160,
          height: 90,
          startMs: 0,
          durationMs: 1000,
          output,
          master: { encoding },
        },
        graphOption,
      );
      await writeFile(join(cwd, `graph-${spec.code}.ffgraph`), command.graph, 'utf8');
      // The compiler always names timeline.ffgraph; point the script option at the per-spec file.
      const args = command.args.map((arg) => {
        if (arg === '-filter_complex_script') return graphOption;
        if (arg === 'timeline.ffgraph') return `graph-${spec.code}.ffgraph`;
        return arg;
      });
      await run(ffmpeg, args, { cwd, timeout: 60000 });
      const meta = await probeMeta(output);
      expect(meta).toContain(`width=${spec.width}|height=${spec.height}`);
      expect(meta).toContain('pix_fmt=yuv420p');
      expect(meta).toContain('color_primaries=bt709');
      expect(meta).toContain('color_range=tv');
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 120000);
