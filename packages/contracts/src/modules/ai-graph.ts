import type { AINodeIssue, AINodeType, WorkflowGraph, WorkflowNode } from './ai.js';

type Link = WorkflowGraph['links'][number];
export const nodeActive = (node: WorkflowNode) => node.mode === 'ALWAYS' && !node.virtual;
export const portTypesMatch = (source: string, target: string) =>
  source === '*' || target === '*' || target.split(',').some((part) => part.trim() === source);

export function graphConnectionError(graph: WorkflowGraph, catalog: AINodeType[], link: Link) {
  const origin = graph.nodes.find(({ id }) => id === link.from.node);
  const target = graph.nodes.find(({ id }) => id === link.to.node);
  if (!origin || !target) return '连线引用了不存在的节点';
  const output = catalog.find(({ type }) => type === origin.type)?.outputs[link.from.slot];
  const input = catalog
    .find(({ type }) => type === target.type)
    ?.inputs.find(({ name }) => name === link.to.name);
  if (!input || !output) return '连线引用了不存在的端口';
  if (!portTypesMatch(output.type, input.type)) return `不能将 ${output.type} 连到 ${input.type}`;
  return null;
}

export function nodeDefaults(type: AINodeType): WorkflowNode['params'] {
  return Object.fromEntries(
    type.inputs.flatMap((entry) => {
      const value = entry.default ?? entry.options?.[0];
      return value === undefined ? [] : [[entry.name, value]];
    }),
  );
}

export function validateAIWorkflow(graph: WorkflowGraph, catalog: AINodeType[]): AINodeIssue[] {
  const issues: AINodeIssue[] = [];
  const missing = (nodeId: string, message: string) => issues.push({ nodeId, message });
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const types = new Map(catalog.map((node) => [node.type, node]));
  const connections = new Map<string, Set<string>>();
  const dependencies = new Map<string, Set<string>>();
  for (const link of graph.links) {
    const error = graphConnectionError(graph, catalog, link);
    if (error) {
      missing(link.to.node, error);
      continue;
    }
    const from = nodes.get(link.from.node);
    const to = nodes.get(link.to.node);
    if (!from || !to || !nodeActive(from) || !nodeActive(to)) continue;
    const inputs = connections.get(to.id) ?? new Set<string>();
    if (inputs.has(link.to.name)) missing(to.id, `「${link.to.name}」已有连线`);
    inputs.add(link.to.name);
    connections.set(to.id, inputs);
    const parents = dependencies.get(to.id) ?? new Set<string>();
    parents.add(from.id);
    dependencies.set(to.id, parents);
  }
  for (const node of graph.nodes.filter(nodeActive)) {
    const type = types.get(node.type);
    if (!type) {
      missing(node.id, `节点类「${node.type}」不在引擎目录中`);
      continue;
    }
    if (type.listOutput) missing(node.id, '多插槽输出即将支持');
    for (const name of Object.keys(node.params)) {
      if (!type.inputs.some((input) => input.name === name))
        missing(node.id, `引擎未声明参数「${name}」`);
    }
    for (const input of type.inputs) {
      if (connections.get(node.id)?.has(input.name)) continue;
      const value = node.unserialized?.includes(input.name) ? undefined : node.params[input.name];
      if (value === undefined || value === null) {
        if (input.required) missing(node.id, `必填输入「${input.name}」缺失`);
        continue;
      }
      const numeric = input.type === 'INT' || input.type === 'FLOAT';
      const invalid = input.options
        ? !input.options.some((option) => JSON.stringify(option) === JSON.stringify(value))
        : (numeric &&
            (typeof value !== 'number' ||
              (input.type === 'INT' && !Number.isInteger(value)) ||
              (input.min !== undefined && value < input.min) ||
              (input.max !== undefined && value > input.max))) ||
          (input.type === 'STRING' && typeof value !== 'string') ||
          (input.type === 'BOOLEAN' && typeof value !== 'boolean');
      if (invalid) missing(node.id, `参数「${input.name}」的值与引擎定义不匹配`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) {
      missing(id, '工作流存在循环连线');
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const parent of dependencies.get(id) ?? []) visit(parent);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of dependencies.keys()) visit(id);
  for (const output of graph.outputs) {
    const node = nodes.get(output.node);
    const type = node && types.get(node.type);
    if (!node || !type || !type.outputNode || output.slot !== 0)
      missing(output.node, '产出标记须指向有效的落盘节点');
  }
  return issues;
}
