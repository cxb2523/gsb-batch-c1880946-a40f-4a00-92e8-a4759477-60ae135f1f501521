import { openAsBlob } from 'node:fs';
import { Readable } from 'node:stream';

import {
  type AINodeIssue,
  type AINodeType,
  type JsonValue,
  aiNodeTypesSchema,
  boundedArray,
  jsonValueSchema,
} from '@video/contracts';
import { z } from 'zod';

import { compileComfy, verifiedGraph } from './comfy-graph.js';
import {
  type AIEngine,
  EngineError,
  type EngineRequest,
  type EngineStatus,
  type OutputRef,
  redactEngineText,
} from './types.js';

const nodeInfo = z.object({
  input: z
    .object({
      required: z.record(z.array(z.unknown())).optional(),
      optional: z.record(z.array(z.unknown())).optional(),
    })
    .optional(),
  output: z.array(z.string()).optional(),
  output_name: z.array(z.string()).optional(),
  display_name: z.string().optional(),
  category: z.string().optional(),
  search_aliases: z.array(z.string()).optional(),
  output_node: z.boolean().optional(),
  output_is_list: z.union([z.boolean(), z.array(z.boolean())]).optional(),
});
const optionsSchema = z.object({
  default: jsonValueSchema.optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().positive().optional(),
  multiline: z.boolean().optional(),
});
const historySchema = z.record(
  z.object({
    outputs: z.record(z.record(z.unknown())).optional(),
    status: z.object({
      status_str: z.string(),
      completed: z.boolean(),
      messages: z.array(z.unknown()).optional(),
    }),
  }),
);
const filenameSchema = z.object({
  filename: z.string().min(1).max(255),
  subfolder: z.string().optional(),
  type: z.literal('output'),
});
const queueSchema = z.object({
  queue_running: z.array(z.array(z.unknown())),
  queue_pending: z.array(z.array(z.unknown())),
});
const jobErrorsSchema = z.object({
  error: z.object({ message: z.string().optional(), details: z.string().optional() }).optional(),
  node_errors: z
    .record(
      z.object({
        errors: z.array(z.object({ message: z.string(), details: z.string().optional() })),
      }),
    )
    .optional(),
});
const devicesSchema = z.object({
  devices: z
    .array(
      z.object({
        name: z.string(),
        type: z.string().optional(),
        vram_total: z.number().optional(),
        vram_free: z.number().optional(),
      }),
    )
    .default([]),
});

export function parseComfyCatalog(raw: unknown): AINodeType[] {
  const descriptions = z.record(z.unknown()).parse(raw);
  return aiNodeTypesSchema.parse(
    Object.entries(descriptions).flatMap(([type, raw]) => {
      const { data } = nodeInfo.safeParse(raw);
      if (!data) return [];
      const inputs = (['required', 'optional'] as const).flatMap((key) =>
        Object.entries(data.input?.[key] ?? {}).flatMap(([name, [first, second]]) => {
          if (type === 'LoadImage' && name === 'image')
            return [
              { name, type: 'ASSET_IMAGE', required: key === 'required', options: undefined },
            ];
          const values = boundedArray(jsonValueSchema, 100).safeParse(first).data;
          if (typeof first !== 'string' && !values) return [];
          return [
            {
              ...optionsSchema.safeParse(second).data,
              name,
              type: values ? 'COMBO' : first,
              options: values,
              required: key === 'required',
            },
          ];
        }),
      );
      return [
        {
          type,
          name: data.display_name ?? type,
          category: data.category ?? '其他',
          aliases: data.search_aliases ?? [],
          inputs,
          outputs: (data.output ?? []).map((value, slot) => ({
            name: data.output_name?.[slot] ?? value,
            type: value,
          })),
          outputNode: data.output_node ?? false,
          listOutput:
            data.output_is_list === true ||
            (Array.isArray(data.output_is_list) && data.output_is_list.includes(true)),
        },
      ];
    }),
  );
}

function pollError(messages: unknown[]) {
  for (const entry of messages) {
    if (!Array.isArray(entry) || entry[0] !== 'execution_error') continue;
    const parsed = z.object({ exception_message: z.string().optional() }).safeParse(entry[1]).data;
    if (parsed?.exception_message) return redactEngineText(parsed.exception_message);
  }
  return 'ComfyUI execution failed';
}

/** ComfyUI server.py and execution.py, verified 2026-12-04.
 * https://github.com/Comfy-Org/ComfyUI/blob/master/server.py
 * https://github.com/Comfy-Org/ComfyUI/blob/master/execution.py
 */
export class ComfyEngine implements AIEngine {
  readonly kind = 'LOCAL_COMFY' as const;
  readonly mock = false;
  private cache?: { expires: number; nodes: AINodeType[] };

  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
    private readonly targetedInterrupt = false,
  ) {}

  private fetch(
    path: string,
    init?: RequestInit,
    timeout = init?.method === 'POST' ? 15000 : 20000,
  ) {
    const base = this.baseUrl.replace(/\/+$/, '');
    const headers = new Headers(init?.headers);
    if (this.token) headers.set('Authorization', 'Bearer ' + this.token);
    return fetch(base + path, {
      ...init,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    }).catch(() => {
      throw new EngineError('ComfyUI request timed out or is unreachable');
    });
  }

  private async json(path: string) {
    const response = await this.fetch(path);
    if (!response.ok) throw new EngineError(`ComfyUI HTTP ${response.status}`, [], response.status);
    const data: unknown = await response.json();
    return data;
  }

  async nodeTypes() {
    if (this.cache && this.cache.expires > Date.now()) return this.cache.nodes;
    const nodes = parseComfyCatalog(await this.json('/object_info'));
    this.cache = { nodes, expires: Date.now() + 600000 };
    return nodes;
  }

  async probe() {
    const [nodes, info] = await Promise.all([this.nodeTypes(), this.json('/system_stats')]);
    const devices = devicesSchema
      .parse(info)
      .devices.map((item): Record<string, JsonValue> =>
        Object.fromEntries(
          Object.entries(item).filter(
            (entry): entry is [string, string | number] => entry[1] !== undefined,
          ),
        ),
      );
    return { nodes, devices };
  }

  async models() {
    const categories = z
      .array(z.string())
      .max(100)
      .parse(await this.json('/models'));
    const rows = await Promise.all(
      categories.map(async (category) =>
        z
          .array(z.string())
          .parse(await this.json('/models/' + encodeURIComponent(category)))
          .map((filename) => ({ category, filename })),
      ),
    );
    return rows.flat();
  }

  async submit({ attemptId, graph }: EngineRequest) {
    const catalog = await this.nodeTypes();
    const verified = verifiedGraph(graph, catalog);
    const prompt = compileComfy(verified, catalog);
    const response = await this.fetch('/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt_id: attemptId,
        prompt,
        ...(verified.outputs.length
          ? { partial_execution_targets: [...new Set(verified.outputs.map(({ node }) => node))] }
          : {}),
      }),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = jobErrorsSchema.safeParse(body).data;
      const issues: AINodeIssue[] = Object.entries(parsed?.node_errors ?? {}).flatMap(
        ([nodeId, { errors }]) =>
          errors.map(({ message, details }) => ({
            nodeId,
            message: redactEngineText([message, details].filter(Boolean).join(' · ')).slice(
              0,
              1000,
            ),
          })),
      );
      throw new EngineError(
        parsed?.error?.message ?? `ComfyUI HTTP ${response.status}`,
        issues,
        response.status,
      );
    }
    const { prompt_id } = z.object({ prompt_id: z.string().uuid() }).parse(body);
    if (prompt_id !== attemptId)
      throw new EngineError('ComfyUI prompt id did not match the attempt');
    return prompt_id;
  }

  async poll(id: string): Promise<EngineStatus> {
    const row = historySchema.parse(await this.json('/history/' + encodeURIComponent(id)))[id];
    if (!row) {
      const queue = queueSchema.parse(await this.json('/queue'));
      return {
        state: queue.queue_running.some((record) => record[1] === id) ? 'RUNNING' : 'SUBMITTED',
      };
    }
    const messages = row.status.messages ?? [];
    if (messages.some((item) => Array.isArray(item) && item[0] === 'execution_interrupted'))
      return { state: 'CANCELED' };
    if (row.status.status_str === 'error') return { state: 'FAILED', error: pollError(messages) };
    if (!row.status.completed) return { state: 'RUNNING' };
    if (row.status.status_str !== 'success') return { state: 'FAILED', error: pollError(messages) };
    const outputs = Object.entries(row.outputs ?? {}).flatMap(([nodeId, parts]) =>
      Object.values(parts).flatMap((entry) =>
        !Array.isArray(entry)
          ? []
          : entry.flatMap((item: unknown) => {
              const result = filenameSchema.safeParse(item).data;
              return result
                ? [
                    {
                      nodeId,
                      filename: result.filename,
                      folder: result.subfolder ?? '',
                      scope: result.type,
                    },
                  ]
                : [];
            }),
      ),
    );
    return { state: 'SUCCEEDED', progress: 100, outputs };
  }

  async cancel(id: string) {
    if (!this.targetedInterrupt) return false;
    const response = await this.fetch('/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt_id: id }),
    });
    return response.ok;
  }

  async uploadImage(filename: string, localPath: string) {
    const form = new FormData();
    form.set('image', await openAsBlob(localPath), filename);
    form.set('type', 'input');
    form.set('overwrite', 'true');
    const response = await this.fetch('/upload/image', { method: 'POST', body: form }, 120000);
    if (!response.ok)
      throw new EngineError(`ComfyUI image input HTTP ${response.status}`, [], response.status);
    const { name, subfolder } = z
      .object({ name: z.string(), subfolder: z.string().default('') })
      .parse(await response.json());
    if (name !== filename || subfolder)
      throw new EngineError('ComfyUI image input path did not match its generated name');
    return name;
  }

  async fetchOutput(ref: OutputRef) {
    if (
      /[\\/]/.test(ref.filename) ||
      ref.folder?.split(/[\\/]/).some((part) => part === '..') ||
      ref.scope !== 'output'
    )
      throw new EngineError('ComfyUI returned an invalid output reference');
    const query = new URLSearchParams({
      filename: ref.filename,
      subfolder: ref.folder ?? '',
      type: 'output',
    });
    const response = await this.fetch('/view?' + query.toString(), undefined, 120000);
    if (!response.ok || !response.body)
      throw new EngineError(`ComfyUI output HTTP ${response.status}`);
    const size = Number(response.headers.get('content-length'));
    const body = response.body;
    const input = async function* () {
      const reader = body.getReader();
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          yield item.value;
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    };
    return {
      stream: Readable.from(input(), { objectMode: false }),
      size: size > 0 ? size : undefined,
    };
  }
}
