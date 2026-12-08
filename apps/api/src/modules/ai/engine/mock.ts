import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';

import { type JsonValue, aiNodeTypesSchema } from '@video/contracts';

import { compileComfy, verifiedGraph } from './comfy-graph.js';
import { type AIEngine, EngineError, type EngineRequest, type EngineStatus } from './types.js';

const common = { aliases: [], outputNode: false, listOutput: false };
const number = (name: string, value: number, min: number, max: number, type = 'INT') => ({
  name,
  default: value,
  min,
  max,
  type,
  required: true,
});

// Development engine catalog. The real engine always derives its catalog from object_info.
export const mockNodes = aiNodeTypesSchema.parse([
  {
    ...common,
    type: 'LoadImage',
    name: '读取素材库图片',
    category: 'image',
    inputs: [{ name: 'image', type: 'ASSET_IMAGE', required: true }],
    outputs: [
      { name: 'IMAGE', type: 'IMAGE' },
      { name: 'MASK', type: 'MASK' },
    ],
  },
  {
    ...common,
    type: 'EmptyImage',
    name: '空白图像',
    category: 'image',
    aliases: ['solid', 'color'],
    inputs: [
      number('width', 320, 64, 1920),
      number('height', 180, 64, 1080),
      number('batch_size', 12, 1, 120),
      number('color', 0, 0, 16777215),
    ],
    outputs: [{ name: 'IMAGE', type: 'IMAGE' }],
  },
  {
    ...common,
    type: 'CreateVideo',
    name: '合成视频',
    category: 'video',
    inputs: [{ name: 'images', type: 'IMAGE', required: true }, number('fps', 12, 1, 60, 'FLOAT')],
    outputs: [{ name: 'VIDEO', type: 'VIDEO' }],
  },
  {
    ...common,
    type: 'SaveVideo',
    name: '保存视频',
    category: 'video',
    outputNode: true,
    inputs: [
      { name: 'video', type: 'VIDEO', required: true },
      { name: 'filename_prefix', type: 'STRING', default: 'video/mock', required: true },
      { name: 'format', type: 'COMBO', options: ['auto', 'mp4'], default: 'mp4', required: true },
      { name: 'codec', type: 'COMBO', options: ['auto', 'h264'], default: 'h264', required: true },
    ],
    outputs: [],
  },
  {
    ...common,
    type: 'PreviewImage',
    name: '预览图像',
    category: 'image',
    outputNode: true,
    inputs: [{ name: 'images', type: 'IMAGE', required: true }],
    outputs: [],
  },
]);

type Scenario = 'ok' | 'timeout' | 'insufficient_quota' | 'content_rejected' | 'rate_limited';
type MockJob = { submitted: number; output: boolean; canceled: boolean };

class MockEngine implements AIEngine {
  readonly mock = true;
  private readonly jobs = new Map<string, MockJob>();
  constructor(
    readonly kind: 'LOCAL_COMFY' | 'VENDOR_API',
    private readonly ffmpeg: string,
    private readonly scenario: Scenario,
    private readonly delayMs: number,
  ) {}

  nodeTypes() {
    return Promise.resolve(this.kind === 'LOCAL_COMFY' ? mockNodes : []);
  }
  models() {
    return Promise.resolve([]);
  }
  async probe() {
    return {
      nodes: await this.nodeTypes(),
      devices: [{ name: 'Mock', type: 'simulated' } satisfies Record<string, JsonValue>],
    };
  }
  async submit(request: EngineRequest) {
    if (this.scenario === 'insufficient_quota') throw new EngineError('insufficient_quota');
    if (this.scenario === 'rate_limited') throw new EngineError('rate_limited', [], 429);
    let output = true;
    if (this.kind === 'LOCAL_COMFY') {
      const catalog = await this.nodeTypes();
      const graph = verifiedGraph(request.graph, catalog);
      const prompt = compileComfy(graph, catalog);
      const targets = new Set(graph.outputs.map(({ node }) => node));
      output = Object.entries(prompt).some(
        ([id, node]) => node.class_type === 'SaveVideo' && (!targets.size || targets.has(id)),
      );
    }
    this.jobs.set(request.attemptId, { submitted: Date.now(), output, canceled: false });
    return request.attemptId;
  }
  poll(id: string): Promise<EngineStatus> {
    const job = this.jobs.get(id);
    if (!job)
      return Promise.resolve({
        state: 'FAILED',
        error: 'Mock engine lost this attempt after restart',
      });
    const age = Date.now() - job.submitted;
    if (job.canceled) return Promise.resolve({ state: 'CANCELED' });
    if (age < this.delayMs / 3) return Promise.resolve({ state: 'SUBMITTED', progress: 8 });
    if (this.scenario === 'timeout' || age < this.delayMs)
      return Promise.resolve({ state: 'RUNNING', progress: 48 });
    this.jobs.delete(id);
    if (this.scenario === 'content_rejected')
      return Promise.resolve({ state: 'FAILED', error: 'content_rejected' });
    return Promise.resolve({
      state: 'SUCCEEDED',
      progress: 100,
      outputs: job.output ? [{ filename: 'mock-generation.mp4' }] : [],
    });
  }
  cancel(id: string) {
    const job = this.jobs.get(id);
    if (!job || Date.now() - job.submitted < this.delayMs / 3) return Promise.resolve(false);
    job.canceled = true;
    return Promise.resolve(true);
  }
  fetchOutput() {
    const child = spawn(
      this.ffmpeg,
      [
        '-v',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=12',
        '-t',
        '1',
        '-an',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        'frag_keyframe+empty_moov',
        '-f',
        'mp4',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    child.on('error', () => child.stdout.destroy(new EngineError('Mock FFmpeg could not start')));
    child.on('close', (code) => {
      if (code !== 0) child.stdout.destroy(new EngineError('Mock FFmpeg failed'));
    });
    child.stdout.once('close', () => {
      if (child.exitCode === null) child.kill();
    });
    return Promise.resolve({ stream: child.stdout });
  }
}

export class MockComfyEngine extends MockEngine {
  constructor(ffmpeg: string, delayMs = 2400) {
    super('LOCAL_COMFY', ffmpeg, 'ok', delayMs);
  }

  async uploadImage(filename: string, localPath: string) {
    await access(localPath);
    return filename;
  }
}
export class MockVendorAdapter extends MockEngine {
  constructor(ffmpeg: string, scenario: Scenario, delayMs = 2400) {
    super('VENDOR_API', ffmpeg, scenario, delayMs);
  }
}
