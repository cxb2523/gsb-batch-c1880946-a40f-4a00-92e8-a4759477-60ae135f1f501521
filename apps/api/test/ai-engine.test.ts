import { randomUUID } from 'node:crypto';

import { type AINodeType, validateAIWorkflow, workflowGraphSchema } from '@video/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import { importBlueprint } from '../src/modules/ai/engine/blueprint.js';
import { ComfyEngine, parseComfyCatalog } from '../src/modules/ai/engine/comfy.js';
import { compileComfy } from '../src/modules/ai/engine/comfy-graph.js';
import { MockVendorAdapter, mockNodes } from '../src/modules/ai/engine/mock.js';
import { AIEngineRegistry } from '../src/modules/ai/engine/registry.js';
import { submitWithBackoff } from '../src/worker/ai-queue.js';

afterEach(() => vi.unstubAllGlobals());

it('derives editor options and the execution output flag from real object_info field names', () => {
  const data = parseComfyCatalog({
    Class: {
      input: {
        required: {
          seed: ['INT', { default: 5, min: 0, max: 50 }],
          flavor: [['one', 'two'], { default: 'two' }],
        },
      },
      output: ['IMAGE'],
      output_name: ['Preview'],
      output_is_list: [true],
      output_node: true,
      display_name: '例程',
      search_aliases: ['sample'],
      category: 'examples',
    },
  });
  expect(data[0]).toMatchObject({
    name: '例程',
    type: 'Class',
    outputNode: true,
    listOutput: true,
    aliases: ['sample'],
    inputs: [
      { name: 'seed', type: 'INT', default: 5, required: true, min: 0, max: 50 },
      { name: 'flavor', type: 'COMBO', required: true, options: ['one', 'two'] },
    ],
  });
});

it('compiles arrays, curves, disabled nodes, metadata, widget overrides and dangling links', () => {
  const catalog: AINodeType[] = parseComfyCatalog({
    Source: { output: ['IMAGE'] },
    Target: {
      input: {
        optional: {
          series: ['ARRAY'],
          curve: ['CURVE'],
          ordinary: ['IMAGE'],
          removed: ['IMAGE'],
          disabled: ['IMAGE'],
          serialized: ['BOOLEAN'],
        },
      },
    },
  });
  const graph = workflowGraphSchema.parse({
    version: 1,
    nodes: [
      { id: 'source', type: 'Source', pos: { x: 0, y: 0 }, inputs: [], outputs: [], params: {} },
      {
        id: 'never',
        type: 'Source',
        pos: { x: 0, y: 0 },
        inputs: [],
        outputs: [],
        params: {},
        mode: 'NEVER',
      },
      {
        id: 'bypass',
        type: 'Source',
        pos: { x: 0, y: 0 },
        inputs: [],
        outputs: [],
        params: {},
        mode: 'BYPASS',
      },
      {
        id: 'virtual',
        type: 'Source',
        pos: { x: 0, y: 0 },
        inputs: [],
        outputs: [],
        params: {},
        virtual: true,
      },
      {
        id: 'target',
        title: '节点标题',
        type: 'Target',
        pos: { x: 0, y: 0 },
        inputs: [],
        outputs: [],
        unserialized: ['serialized'],
        params: {
          series: ['literal', 1],
          curve: [
            [0, 0],
            [1, 1],
          ],
          serialized: true,
        },
      },
    ],
    links: [
      { id: 'l1', from: { node: 'source', slot: 0 }, to: { node: 'target', name: 'ordinary' } },
      { id: 'l2', from: { node: 'bypass', slot: 0 }, to: { node: 'target', name: 'disabled' } },
      { id: 'l3', from: { node: 'missing', slot: 0 }, to: { node: 'target', name: 'removed' } },
      { id: 'l4', from: { node: 'source', slot: 0 }, to: { node: 'target', name: 'series' } },
    ],
    outputs: [],
  });
  expect(Object.keys(compileComfy(graph, catalog))).toEqual(['source', 'target']);
  expect(compileComfy(graph, catalog).target).toEqual({
    class_type: 'Target',
    _meta: { title: '节点标题' },
    inputs: {
      series: { __value__: ['literal', 1] },
      curve: {
        __type__: 'CURVE',
        __value__: [
          [0, 0],
          [1, 1],
        ],
      },
      ordinary: ['source', 0],
    },
  });
  expect(validateAIWorkflow(graph, catalog).map(({ message }) => message)).toEqual(
    expect.arrayContaining(['连线引用了不存在的节点', '不能将 IMAGE 连到 ARRAY']),
  );
});

it('imports blueprint widgets by explicit name and rejects unsupported graphs or unconfirmed widgets', () => {
  const sample = {
    id: 1,
    type: 'EmptyImage',
    pos: [40, 50],
    inputs: [{ name: 'width', widget: { name: 'width' } }],
    widgets_values: [256],
    mode: 2,
  };
  expect(importBlueprint({ nodes: [sample], links: [] }, mockNodes).nodes[0]).toMatchObject({
    params: { width: 256 },
    mode: 'NEVER',
  });
  expect(
    importBlueprint({ nodes: [{ ...sample, mode: 4 }], links: [] }, mockNodes).nodes[0]?.mode,
  ).toBe('BYPASS');
  expect(() =>
    importBlueprint({ nodes: [sample], definitions: { subgraphs: [{}] } }, mockNodes),
  ).toThrow('嵌套子图');
  expect(() => importBlueprint({ nodes: [{ ...sample, inputs: [] }] }, mockNodes)).toThrow(
    '无法确认',
  );
  expect(
    importBlueprint(
      {
        version: 1,
        nodes: [
          { ...sample, mode: 0, pos: { 0: 12, 1: 40 }, widgets_values: { width: 384 } },
          { id: 2, type: 'CreateVideo', pos: [100, 40], inputs: [{ name: 'images' }] },
        ],
        links: [
          { id: 1, origin_id: 1, origin_slot: '0', target_id: 2, target_slot: 0, type: 'IMAGE' },
        ],
      },
      mockNodes,
    ),
  ).toMatchObject({
    nodes: [{ params: { width: 384 }, pos: { x: 12, y: 40 } }, { id: '2' }],
    links: [{ id: '1', from: { node: '1', slot: 0 }, to: { node: '2', name: 'images' } }],
  });
});

it('uses the documented ComfyUI history, targets and original byte download contracts', async () => {
  const attemptId = randomUUID();
  const trace: { path: string; method?: string; body?: unknown }[] = [];
  const fetch = vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input);
    trace.push({
      path: url.pathname + url.search,
      method: init?.method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    if (url.pathname === '/object_info')
      return Promise.resolve(Response.json({ PreviewImage: { output_node: true } }));
    if (url.pathname === '/prompt')
      return Promise.resolve(Response.json({ prompt_id: attemptId, number: 0, node_errors: {} }));
    if (url.pathname === '/view') return Promise.resolve(new Response(Uint8Array.of(5, 23)));
    if (url.pathname === '/interrupt') return Promise.resolve(new Response());
    return Promise.resolve(
      Response.json({
        [attemptId]: { status: { status_str: 'success', completed: true }, outputs: {} },
      }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  const engine = new ComfyEngine('http://engine.invalid', undefined, true);
  const graph = workflowGraphSchema.parse({
    version: 1,
    nodes: [
      { id: 'out', type: 'PreviewImage', pos: { x: 0, y: 0 }, inputs: [], outputs: [], params: {} },
    ],
    links: [],
    outputs: [{ node: 'out', slot: 0 }],
  });
  expect(await engine.submit({ attemptId, graph, params: {} })).toBe(attemptId);
  expect(await engine.poll(attemptId)).toEqual({ state: 'SUCCEEDED', progress: 100, outputs: [] });
  expect(await engine.cancel(attemptId)).toBe(true);
  const output = await engine.fetchOutput({
    filename: 'video.mp4',
    folder: 'test',
    scope: 'output',
  });
  const chunks: Buffer[] = [];
  for await (const chunk of output.stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(Buffer.from([5, 23]));
  expect(trace).toEqual([
    { path: '/object_info', method: undefined, body: undefined },
    {
      path: '/prompt',
      method: 'POST',
      body: {
        prompt_id: attemptId,
        prompt: {
          out: { class_type: 'PreviewImage', inputs: {}, _meta: { title: 'PreviewImage' } },
        },
        partial_execution_targets: ['out'],
      },
    },
    { path: '/history/' + attemptId, method: undefined, body: undefined },
    { path: '/interrupt', method: 'POST', body: { prompt_id: attemptId } },
    {
      path: '/view?filename=video.mp4&subfolder=test&type=output',
      method: undefined,
      body: undefined,
    },
  ]);
});

it('keeps mock vendor timeout, quotas, content rejection and rate limiting distinguishable', async () => {
  const attemptId = randomUUID();
  const request = { attemptId, graph: {}, params: {} };
  const timeout = new MockVendorAdapter('ffmpeg', 'timeout', 0);
  await timeout.submit(request);
  expect(await timeout.poll(attemptId)).toMatchObject({ state: 'RUNNING' });
  await expect(
    new MockVendorAdapter('ffmpeg', 'insufficient_quota').submit(request),
  ).rejects.toThrow('insufficient_quota');
  const content = new MockVendorAdapter('ffmpeg', 'content_rejected', 0);
  await content.submit(request);
  expect(await content.poll(attemptId)).toMatchObject({
    state: 'FAILED',
    error: 'content_rejected',
  });
  const delays: number[] = [];
  const backoff = (delay: number) => {
    delays.push(delay);
    return Promise.resolve();
  };
  await expect(
    submitWithBackoff(new MockVendorAdapter('ffmpeg', 'rate_limited'), request, backoff),
  ).rejects.toThrow('rate_limited');
  expect(delays).toEqual([1000, 2000, 4000]);
});

it('limits real engines to the configured URL list and encrypts only environment-sourced credentials', () => {
  const registry = new AIEngineRegistry({
    AI_COMFY_BASE_URL: 'http://engine.invalid:8188',
    AI_ENGINE_ENCRYPTION_KEY: randomUUID(),
    AI_COMFY_TOKEN: randomUUID(),
  });
  expect(registry.mockEnabled).toBe(false);
  expect(() => registry.validateEndpoint('http://another.invalid')).toThrow('许可清单');
  expect(() => registry.validateEndpoint('http://engine.invalid:8188')).not.toThrow();
  const first = registry.configuredCredential();
  expect(first).not.toBe(registry.settings.AI_COMFY_TOKEN);
  expect(first).not.toBe(registry.configuredCredential());
});
