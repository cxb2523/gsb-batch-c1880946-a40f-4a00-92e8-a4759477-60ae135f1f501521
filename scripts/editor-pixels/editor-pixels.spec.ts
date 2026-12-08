import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

import { expect, test } from '@playwright/test';

import { compileEditorRender } from '../../apps/api/src/worker/editor-compiler.js';
import { graphFileOption } from '../../apps/api/src/worker/media-tools.js';
import type {} from '../../apps/web/e2e/fixtures/editor-pixels.js';
import { editorAssetSchema, timelineSchema } from '../../packages/contracts/dist/index.js';

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const assetId = 'f09a497f-4c15-4d5d-b267-11ac7b333cd1';
const width = 120;
const height = 68;

const cases = [
  { transition: 'CUT', effect: { type: 'blur', params: { radius: 3 } } },
  { transition: 'DISSOLVE', effect: { type: 'brightness', params: { amount: 0.15 } } },
  { transition: 'FADE_BLACK', effect: { type: 'contrast', params: { amount: 0.2 } } },
  { transition: 'WIPE_LEFT', effect: { type: 'saturation', params: { amount: 1.5 } } },
  { transition: 'CUT', effect: { type: 'grayscale', params: { amount: 0.8 } } },
  { transition: 'CUT', effect: { type: 'invert', params: {} } },
];

test('phase-one frames agree between Chromium Canvas and FFmpeg', async ({ page }, info) => {
  const cwd = info.outputDir;
  const source = info.outputPath('source.mp4');
  const output = info.outputPath('output.mp4');
  await mkdir(cwd, { recursive: true });
  await run(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30',
      '-t',
      '3.4',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-g',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      source,
    ],
    { cwd, timeout: 30000 },
  );

  let durationMs = 0;
  const samples: { name: string; frame: number }[] = [];
  const clips = cases.map(({ transition, effect }, index) => {
    const transitionDurationMs = transition === 'CUT' ? 0 : 200;
    const timelineStartMs = durationMs - transitionDurationMs;
    durationMs = timelineStartMs + 600;
    const frame = Math.round((timelineStartMs * 30) / 1000);
    samples.push({ name: effect.type, frame: frame + 10 });
    if (transitionDurationMs) samples.push({ name: transition, frame: frame + 3 });
    if (index === 4) samples.push({ name: 'CUT', frame: frame + 2 });
    return {
      ref: `parity-${index}`,
      assetId,
      timelineStartMs,
      transitionDurationMs,
      transition: { type: transition },
      sourceInMs: index * 500,
      sourceOutMs: index * 500 + 600,
      effects: [effect],
    };
  });
  const timeline = timelineSchema.parse({
    version: 1,
    durationMs,
    fps: 30,
    width: 640,
    height: 360,
    tracks: [{ id: 'video', order: 0, type: 'video', muted: true, clips }],
  });
  const image = await readFile(source);
  await page.route('**/editor-pixel-source.mp4', async (route) => {
    const origin = route.request().headers().range;
    const bounds = /^bytes=(\d+)-(\d*)$/.exec(origin ?? '');
    if (!bounds) {
      await route.fulfill({
        body: image,
        contentType: 'video/mp4',
        headers: { 'accept-ranges': 'bytes' },
      });
      return;
    }
    const start = Number(bounds[1]);
    const end = Math.min(bounds[2] ? Number(bounds[2]) : image.length - 1, image.length - 1);
    await route.fulfill({
      status: 206,
      body: image.subarray(start, end + 1),
      contentType: 'video/mp4',
      headers: {
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${image.length}`,
      },
    });
  });
  await page.goto('/e2e/fixtures/editor-pixels.html');
  const asset = editorAssetSchema.parse({
    id: assetId,
    name: 'test card',
    type: 'VIDEO',
    tags: [],
    width: 640,
    height: 360,
    durationMs: 3400,
    proxyUrl: new URL('/editor-pixel-source.mp4', page.url()).href,
    thumbnailUrl: null,
    waveformUrl: null,
    audioChannels: null,
    bin: null,
  });
  await page.waitForFunction(() => Boolean(window.editorPixelFixture));
  await page.evaluate(({ timeline, asset }) => window.editorPixelFixture.open(timeline, asset), {
    timeline,
    asset,
  });

  try {
    const args = compileEditorRender(
      timeline,
      [{ id: assetId, path: source, type: 'VIDEO', audio: false }],
      { width: 640, height: 360, startMs: 0, durationMs, output },
      await graphFileOption(ffmpeg),
    );
    await writeFile(info.outputPath('timeline.ffgraph'), args.graph);
    await run(ffmpeg, args.args, { cwd, timeout: 30000 });
    for (const { name, frame } of samples.sort((a, b) => a.frame - b.frame)) {
      const expected = await run(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          output,
          '-vf',
          `select=eq(n\\,${frame}),scale=${width}:${height}`,
          '-frames:v',
          '1',
          '-c:v',
          'rawvideo',
          '-threads',
          '1',
          '-pix_fmt',
          'rgba',
          '-f',
          'rawvideo',
          '-',
        ],
        { encoding: 'buffer', cwd, timeout: 12000 },
      );
      const browser = await page.evaluate((request) => window.editorPixelFixture.sample(request), {
        frame,
        width,
        height,
      });
      const reference = expected.stdout;
      expect(reference.length).toBe(width * height * 4);
      expect(browser).toHaveLength(reference.length);
      const difference = reference.reduce(
        (total, value, i) => total + (i % 4 === 3 ? 0 : Math.abs((browser[i] ?? 0) - value)),
        0,
      );
      const percent = (100 * difference) / (width * height * 3 * 255);
      console.info(`${name} frame ${frame}: ${percent.toFixed(2)}%`);
      expect(percent, `${name} at frame ${frame}`).toBeLessThanOrEqual(12);
    }
  } finally {
    await page.evaluate(() => window.editorPixelFixture.close());
  }
});
