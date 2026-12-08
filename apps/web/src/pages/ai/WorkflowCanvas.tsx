import {
  Background,
  type Connection,
  Controls,
  type Edge,
  Handle,
  type Node,
  type NodeChangeset,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type XYPosition,
} from '@xyflow/react';
import {
  type AINodeIssue,
  type AINodeType,
  type WorkflowGraph,
  graphConnectionError,
} from '@video/contracts';
import { memo, useLayoutEffect, useMemo, useState } from 'react';

import { newGraphId } from './ai-ui.js';

import '@xyflow/react/dist/style.css';
import './ai.css';

type CanvasNode = Node<
  {
    title: string;
    mode: string;
    inputs: { name: string; type: string }[];
    outputs: { name: string; type: string }[];
    issue?: string;
  },
  'workflow'
>;

const sameNodeData = (previous: CanvasNode['data'], next: CanvasNode['data']) =>
  previous.title === next.title &&
  previous.mode === next.mode &&
  previous.issue === next.issue &&
  previous.inputs === next.inputs &&
  previous.outputs === next.outputs;

const GraphNode = memo(
  function GraphNode({ data }: NodeProps<CanvasNode>) {
    return (
      <div className={`ai-node${data.issue ? ' ai-node-error' : ''}`} title={data.issue}>
        <strong>{data.title}</strong>
        {data.mode !== 'ALWAYS' && <small>{data.mode === 'BYPASS' ? '旁路' : '禁用'}</small>}
        <div className="ai-ports">
          <div>
            {data.inputs.map((input) => (
              <div className="ai-port" key={input.name}>
                <Handle id={input.name} type="target" position={Position.Left} title={input.type} />
                {input.name}
              </div>
            ))}
          </div>
          <div>
            {data.outputs.map((output, slot) => (
              <div className="ai-port" key={slot}>
                {output.name}
                <Handle
                  id={String(slot)}
                  type="source"
                  position={Position.Right}
                  title={output.type}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  },
  ({ data: previous }, { data: next }) => sameNodeData(previous, next),
);

const nodeTypes = { workflow: GraphNode };
const types = (catalog: AINodeType[]) => new Map(catalog.map((entry) => [entry.type, entry]));
export function WorkflowCanvas({
  graph,
  catalog,
  issues,
  selected,
  onSelect,
  onChange,
  onMoveNodes,
  onError,
  readOnly,
}: {
  graph: WorkflowGraph;
  catalog: AINodeType[];
  issues: AINodeIssue[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (graph: WorkflowGraph) => void;
  onMoveNodes: (positions: ReadonlyMap<string, XYPosition>) => void;
  onError: (message: string) => void;
  readOnly: boolean;
}) {
  const [flow, setFlow] = useState<ReactFlowInstance<CanvasNode>>();
  const nodes = useMemo(() => {
    const index = types(catalog);
    const errors = new Map(issues.map(({ nodeId, message }) => [nodeId, message]));
    return graph.nodes.map((node): CanvasNode => ({
      id: node.id,
      type: 'workflow',
      position: node.pos,
      selected: selected === node.id,
      deletable: false,
      data: {
        title: node.title ?? node.type,
        mode: node.mode,
        // Fall back to the ports stored on the node itself. The catalog is
        // fetched asynchronously; until it arrives the node still has to render
        // its input handles, or every edge that targets it has no handle to
        // attach to and silently disappears from the canvas.
        inputs: index.get(node.type)?.inputs ?? node.inputs,
        outputs: index.get(node.type)?.outputs ?? node.outputs,
        issue: errors.get(node.id),
      },
    }));
  }, [graph.nodes, catalog, issues, selected]);
  useLayoutEffect(() => {
    // React Flow owns transient positions; synchronize edits, selection and undo from the graph.
    flow?.setNodes((liveNodes) => {
      const live = new Map(liveNodes.map((node) => [node.id, node]));
      return nodes.map((node) => {
        const previous = live.get(node.id);
        if (!previous) return node;
        const position = previous.dragging ? previous.position : node.position;
        if (
          previous.position.x === position.x &&
          previous.position.y === position.y &&
          previous.selected === node.selected &&
          sameNodeData(previous.data, node.data)
        )
          return previous;
        return { ...previous, ...node, position };
      });
    });
  }, [flow, nodes]);
  const edges = useMemo(
    () =>
      graph.links.map((link): Edge => ({
        id: link.id,
        source: link.from.node,
        sourceHandle: String(link.from.slot),
        target: link.to.node,
        targetHandle: link.to.name,
      })),
    [graph.links],
  );


  function linkFor(value: Connection | Edge) {
    if (value.sourceHandle == null || value.targetHandle == null) return null;
    return {
      id: '',
      from: { node: value.source, slot: Number(value.sourceHandle) },
      to: { node: value.target, name: value.targetHandle },
    };
  }

  function connectionError(value: Connection | Edge) {
    const link = linkFor(value);
    if (!link) return '请选择有效的输入和输出端口';
    if (link.from.node === link.to.node) return '不能将节点连到自身';
    return graphConnectionError(graph, catalog, link);
  }

  function connect(value: Connection) {
    const candidate = linkFor(value);
    if (!candidate) return;
    const link = { ...candidate, id: newGraphId() };
    onError('');
    onChange({
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.id === link.to.node
          ? {
              ...node,
              params: Object.fromEntries(
                Object.entries(node.params).filter(([name]) => name !== link.to.name),
              ),
            }
          : node,
      ),
      links: [
        ...graph.links.filter(({ to }) => to.node !== link.to.node || to.name !== link.to.name),
        link,
      ],
    });
  }

  function move(changes: NodeChangeset<CanvasNode>) {
    if (readOnly) return;
    const positions = new Map<string, XYPosition>();
    for (const change of changes) {
      if (change.type === 'position' && change.position && change.dragging === false)
        positions.set(change.id, change.position);
    }
    if (positions.size) onMoveNodes(positions);
  }

  return (
    <div className="ai-canvas" aria-label="工作流节点画布">
      <ReactFlow
        defaultNodes={nodes}
        edges={edges}
        onInit={setFlow}
        nodeTypes={nodeTypes}
        onNodesChange={move}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        onlyRenderVisibleElements={nodes.length > 300}
        onConnect={connect}
        isValidConnection={(connection) => !connectionError(connection)}
        onConnectEnd={(_event, { fromHandle, toHandle, isValid }) => {
          if (isValid || !fromHandle || !toHandle) return;
          const [source, target] =
            fromHandle.type === 'source' ? [fromHandle, toHandle] : [toHandle, fromHandle];
          if (source.type !== 'source' || target.type !== 'target') {
            onError('请将输出端口连到输入端口');
            return;
          }
          const error = connectionError({
            source: source.nodeId,
            sourceHandle: source.id ?? null,
            target: target.nodeId,
            targetHandle: target.id ?? null,
          });
          if (error) onError(error);
        }}
        onNodeClick={(_event, node) => onSelect(node.id)}
        onPaneClick={() => onSelect(null)}
        onEdgesChange={(changes) => {
          const removed = new Set(
            [...changes].filter((change) => change.type === 'remove').map(({ id }) => id),
          );
          if (!readOnly && removed.size)
            onChange({ ...graph, links: graph.links.filter(({ id }) => !removed.has(id)) });
        }}
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        fitView
        fitViewOptions={{ maxZoom: 1 }}
        minZoom={0.2}
        maxZoom={2.5}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
