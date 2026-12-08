import {
  type AINodeType,
  type JsonValue,
  type WorkflowGraph,
  nodeActive,
  validateAIWorkflow,
  workflowGraphSchema,
} from '@video/contracts';

import { EngineError } from './types.js';

export function workflowImagePorts(graph: WorkflowGraph) {
  return graph.nodes
    .filter((node) => nodeActive(node) && node.type === 'LoadImage')
    .map((node) => ({ node, name: 'image', role: `${node.id}:image` }));
}

export function compileComfy(graph: WorkflowGraph, catalog: AINodeType[]) {
  const active = new Set(graph.nodes.filter(nodeActive).map(({ id }) => id));
  const sourceLinks = graph.links.filter(
    ({ from, to }) => active.has(from.node) && active.has(to.node),
  );
  const definitions = new Map(catalog.map((type) => [type.type, type]));
  return Object.fromEntries(
    graph.nodes.filter(nodeActive).map((node) => {
      const values = Object.entries(node.params)
        .filter(([key]) => !node.unserialized?.includes(key))
        .map(([key, value]): [string, JsonValue] => {
          const type = definitions.get(node.type)?.inputs.find((input) => input.name === key)?.type;
          if (type === 'CURVE') return [key, { __type__: 'CURVE', __value__: value }];
          return [key, Array.isArray(value) ? { __value__: value } : value];
        });
      const linked: [string, JsonValue][] = sourceLinks
        .filter(({ to }) => to.node === node.id && !values.some(([key]) => key === to.name))
        .map(({ from, to }) => [to.name, [from.node, from.slot]]);
      return [
        node.id,
        {
          inputs: Object.fromEntries([...values, ...linked]),
          class_type: node.type,
          _meta: { title: node.title ?? node.type },
        },
      ];
    }),
  );
}

export function verifiedGraph(input: unknown, catalog: AINodeType[]) {
  const graph = workflowGraphSchema.parse(input);
  const issues = validateAIWorkflow(graph, catalog);
  for (const node of graph.nodes.filter(nodeActive)) {
    const prefix = node.params.filename_prefix;
    if (
      typeof prefix === 'string' &&
      (prefix.startsWith('/') ||
        prefix.includes('\\') ||
        prefix.includes(':') ||
        prefix.split('/').some((part) => part === '..'))
    ) {
      issues.push({ nodeId: node.id, message: '输出文件名前缀只能使用引擎输出目录内的相对路径' });
    }
  }
  if (!graph.nodes.some(nodeActive)) throw new EngineError('工作流至少需要一个运行节点');
  if (issues.length) throw new EngineError('工作流校验未通过', issues);
  return graph;
}
