import {
  type AINodeType,
  type JsonValue,
  type WorkflowGraph,
  boundedArray,
  jsonObjectSchema,
  jsonValueSchema,
  workflowGraphSchema,
} from '@video/contracts';
import { z } from 'zod';

import { EngineError } from './types.js';

const blueprintId = z.union([z.number().int(), z.string()]);
const slot = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(Number);
const blueprintPosition = z.union([
  z.tuple([z.number(), z.number()]).transform(([x, y]) => ({ x, y })),
  z.object({ 0: z.number(), 1: z.number() }).transform((point) => ({ x: point[0], y: point[1] })),
]);
const blueprintNode = z.object({
  id: blueprintId,
  type: z.string(),
  title: z.string().optional(),
  pos: blueprintPosition,
  inputs: boundedArray(z.object({ name: z.string(), widget: z.unknown().optional() }), 64).optional(),
  widgets_values: z.union([boundedArray(jsonValueSchema, 100), jsonObjectSchema]).optional(),
  mode: z.number().int().optional(),
});
const blueprintLink = z.union([
  z
    .tuple([blueprintId, blueprintId, slot, blueprintId, slot, z.unknown()])
    .transform(([id, origin_id, origin_slot, target_id, target_slot]) => ({
      id,
      origin_id,
      origin_slot,
      target_id,
      target_slot,
    })),
  z.object({
    id: blueprintId,
    origin_id: blueprintId,
    origin_slot: slot,
    target_id: blueprintId,
    target_slot: slot,
  }),
]);
const blueprintSchema = z.object({
  nodes: boundedArray(blueprintNode, 1000),
  links: boundedArray(blueprintLink, 5000).nullish(),
  definitions: z.object({ subgraphs: boundedArray(z.unknown(), 32).optional() }).optional(),
});
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

/** ComfyUI workflow JSON v0.4/v1.0, https://docs.comfy.org/specs/workflow_json (2026-12-04). */
export function importBlueprint(input: unknown, catalog: AINodeType[]): WorkflowGraph {
  const nested = z
    .object({ definitions: z.object({ subgraphs: boundedArray(z.unknown(), 32).optional() }).optional() })
    .safeParse(input).data;
  if (nested?.definitions?.subgraphs?.length) throw new EngineError('嵌套子图即将支持', [], 501);
  const own = workflowGraphSchema.safeParse(input);
  if (own.success) {
    for (const node of own.data.nodes) {
      const meta = catalog.find(({ type }) => type === node.type);
      if (
        !meta ||
        Object.keys(node.params).some((name) => !meta.inputs.some((port) => port.name === name))
      )
        throw new EngineError(`节点「${node.title ?? node.type}」有无法确认的类或参数`);
      if (meta.listOutput) throw new EngineError('多插槽输出即将支持', [], 501);
    }
    return own.data;
  }
  const blueprint = blueprintSchema.safeParse(input).data;
  if (!blueprint) throw new EngineError('工作流文件格式无效，或 widget 参数名称无法确认');
  const types = new Map(catalog.map((meta) => [meta.type, meta]));
  const originals = new Map(blueprint.nodes.map((node) => [String(node.id), node]));
  const nodes = blueprint.nodes.map((raw) => {
    if (uuid.test(raw.type)) throw new EngineError('嵌套子图即将支持', [], 501);
    const type = types.get(raw.type);
    if (!type) throw new EngineError(`节点类「${raw.type}」未安装，请在引擎确认后重试`);
    if (type.listOutput) throw new EngineError('多插槽输出即将支持', [], 501);
    const params: [string, JsonValue][] = [];
    const widgets = raw.inputs?.filter(({ widget }) => widget !== undefined) ?? [];
    const values = raw.widgets_values ?? [];
    const entries = Array.isArray(values)
      ? values.map((value, index): [string, JsonValue] => [widgets[index]?.name ?? '', value])
      : Object.entries(values);
    for (const [index, [name, value]] of entries.entries()) {
      if (!type.inputs.some((port) => port.name === name))
        throw new EngineError(
          `节点「${raw.title ?? raw.type}」的参数「${name || index + 1}」无法确认，请在导出文件中补齐`,
        );
      params.push([name, value]);
    }
    if (raw.mode !== undefined && ![0, 2, 4].includes(raw.mode))
      throw new EngineError('该节点执行模式即将支持', [], 501);
    const mode = raw.mode === 2 ? 'NEVER' : raw.mode === 4 ? 'BYPASS' : 'ALWAYS';
    return {
      id: String(raw.id),
      type: raw.type,
      title: raw.title,
      pos: raw.pos,
      params: Object.fromEntries(params),
      inputs: type.inputs.map(({ name, type }) => ({ name, type })),
      outputs: type.outputs,
      mode,
    };
  });
  const links = (blueprint.links ?? []).map((link) => {
    const from = originals.get(String(link.origin_id));
    const to = originals.get(String(link.target_id));
    const target = to?.inputs?.[link.target_slot];
    if (
      !from ||
      !target ||
      !types.get(from.type)?.outputs[link.origin_slot] ||
      !types.get(to?.type ?? '')?.inputs.some(({ name }) => name === target.name)
    )
      throw new EngineError('模板包含悬空连线或未知输入端口');
    return {
      id: String(link.id),
      from: { node: String(link.origin_id), slot: link.origin_slot },
      to: { node: String(link.target_id), name: target.name },
    };
  });
  const outputs = nodes
    .filter((node) => node.mode === 'ALWAYS' && types.get(node.type)?.outputNode)
    .map((node) => ({ node: node.id, slot: 0 }));
  return workflowGraphSchema.parse({ version: 1, nodes, links, outputs });
}
