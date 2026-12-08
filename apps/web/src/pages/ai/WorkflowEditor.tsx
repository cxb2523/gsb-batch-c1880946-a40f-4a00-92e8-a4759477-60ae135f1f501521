import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type AINodeType,
  type AIWorkflowDto,
  type JsonValue,
  type WorkflowGraph,
  type WorkflowNode,
  idSchema,
  jsonObjectSchema,
  nodeDefaults,
  validateAIWorkflow,
} from '@video/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Modal,
  Select,
  Slider,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { aiApi } from '../../api/modules/ai.js';
import { usePermission, useSession } from '../../auth/session.js';
import { JobCard } from './JobsPage.js';
import { WorkflowCanvas } from './WorkflowCanvas.js';
import { activeAI, exportJson, newGraphId, states } from './ai-ui.js';

const noCatalog: AINodeType[] = [];
export function WorkflowEditor() {
  const id = idSchema.safeParse(useParams().id).data ?? '';
  const query = useQuery({
    queryKey: ['ai-workflow', id],
    queryFn: () => aiApi.workflow(id),
    enabled: !!id,
  });
  if (!id || query.error)
    return (
      <Alert type="error" message={query.error ? errorMessage(query.error) : '工作流不存在'} />
    );
  if (!query.data) return <Spin />;
  return query.data.kind === 'LOCAL_COMFY' ? (
    <GraphStudio key={id} workflow={query.data} />
  ) : (
    <VendorStudio key={id} workflow={query.data} />
  );
}

function GraphStudio({ workflow }: { workflow: Extract<AIWorkflowDto, { kind: 'LOCAL_COMFY' }> }) {
  const edit = usePermission('ai_workflow:edit');
  const canRun = usePermission('ai_job:create');
  const user = useSession()?.user;
  const writable =
    edit &&
    !workflow.isBuiltin &&
    (user?.id === workflow.createdById || user?.roles.includes('admin'));
  const cache = useQueryClient();
  const [graph, setGraph] = useState(workflow.graphJson);
  const [committed, setCommitted] = useState({
    version: workflow.version,
    graph: workflow.graphJson,
  });
  const [selected, select] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [problem, setProblem] = useState('');
  const [past, setPast] = useState<WorkflowGraph[]>([]);
  const [future, setFuture] = useState<WorkflowGraph[]>([]);
  const [jobId, setJob] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  const [runtime, setRuntime] = useState('{}');
  const copied = useRef<WorkflowNode>();
  const catalog = useQuery({ queryKey: ['ai-catalog'], queryFn: aiApi.catalog, staleTime: 600000 });
  const definitions = catalog.data ?? noCatalog;
  const current = graph.nodes.find((node) => node.id === selected);
  const meta = definitions.find((item) => item.type === current?.type);
  const [computedErrors, setComputedErrors] = useState(false);
  const issues = useMemo(
    () => (computedErrors ? validateAIWorkflow(graph, definitions) : []),
    [computedErrors, graph, definitions],
  );
  const dirty = graph !== committed.graph;
  const job = useQuery({
    queryKey: ['ai-job', jobId],
    queryFn: () => aiApi.job(jobId),
    enabled: !!jobId,
    refetchInterval: ({ state }) =>
      state.data && activeAI(state.data.state) ? 1000 + Math.floor(Math.random() * 200) : false,
  });
  const save = useMutation({
    mutationFn: (value: WorkflowGraph) =>
      aiApi.save(workflow.id, {
        kind: 'LOCAL_COMFY',
        graphJson: value,
        version: committed.version,
      }),
    onSuccess: (result, submittedGraph) => {
      if (result.kind === 'LOCAL_COMFY')
        setCommitted({ version: result.version, graph: submittedGraph });
      cache.setQueryData(['ai-workflow', workflow.id], result);
      void cache.invalidateQueries({ queryKey: ['ai-workflows'] });
    },
  });
  const { mutate: autosave, isPending: saving, error: saveError } = save;
  useEffect(() => {
    if (!writable || !dirty || saving || saveError) return;
    const timeout = window.setTimeout(() => autosave(graph), 1000);
    return () => window.clearTimeout(timeout);
  }, [autosave, dirty, graph, saveError, saving, writable]);

  const run = useMutation({
    mutationFn: async () => {
      const params = jsonObjectSchema.parse(JSON.parse(runtime) as unknown);
      let version = committed.version;
      if (dirty) version = (await save.mutateAsync(graph)).version;
      return aiApi.run({ workflowId: workflow.id, workflowVersion: version, params });
    },
    onSuccess: (result) => {
      cache.setQueryData(['ai-job', result.id], result);
      setJob(result.id);
      setRunOpen(false);
    },
  });

  function change(next: WorkflowGraph) {
    if (!writable) return;
    setPast((items) => [...items.slice(-59), graph]);
    setGraph(next);
    setFuture([]);
    if (save.error) save.reset();
  }
  function undo() {
    const previous = past.at(-1);
    if (previous && writable) {
      setFuture((items) => [graph, ...items]);
      setPast((items) => items.slice(0, -1));
      setGraph(previous);
    }
  }
  function redo() {
    const next = future[0];
    if (next && writable) {
      setPast((items) => [...items, graph]);
      setFuture((items) => items.slice(1));
      setGraph(next);
    }
  }
  function remove() {
    if (!current) return;
    change({
      ...graph,
      nodes: graph.nodes.filter(({ id }) => id !== current.id),
      links: graph.links.filter(
        ({ from, to }) => from.node !== current.id && to.node !== current.id,
      ),
      outputs: graph.outputs.filter(({ node }) => node !== current.id),
    });
    select(null);
  }
  function paste() {
    const source = copied.current;
    if (!source || !writable) return;
    const node = {
      ...structuredClone(source),
      id: newGraphId(),
      pos: { x: source.pos.x + 35, y: source.pos.y + 35 },
    };
    change({ ...graph, nodes: [...graph.nodes, node] });
    select(node.id);
  }
  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if (
      !writable ||
      (event.target instanceof HTMLElement &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) ||
          event.target.isContentEditable))
    )
      return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    if ((event.metaKey || event.ctrlKey) && key === 'y') {
      event.preventDefault();
      redo();
    }
    if ((event.metaKey || event.ctrlKey) && key === 'c' && current) copied.current = current;
    if ((event.metaKey || event.ctrlKey) && key === 'v') paste();
    if (event.key === 'Delete' && current) remove();
  }
  function insert(definition: AINodeType) {
    if (definition.listOutput || !writable || graph.nodes.length >= 1000) return;
    const node: WorkflowNode = {
      id: newGraphId(),
      type: definition.type,
      title: definition.name,
      pos: {
        x: 40 + (graph.nodes.length % 3) * 225,
        y: 60 + Math.floor(graph.nodes.length / 3) * 130,
      },
      mode: 'ALWAYS',
      params: nodeDefaults(definition),
      inputs: definition.inputs.map(({ name, type }) => ({ name, type })),
      outputs: definition.outputs,
    };
    change({ ...graph, nodes: [...graph.nodes, node] });
    select(node.id);
  }
  function editNode(input: Partial<WorkflowNode>) {
    if (!current) return;
    change({
      ...graph,
      nodes: graph.nodes.map((node) => (node.id === current.id ? { ...node, ...input } : node)),
    });
  }
  const categories = new Map<string, AINodeType[]>();
  for (const node of definitions) {
    if (
      ![node.name, node.type, node.category, ...node.aliases].some((value) =>
        value.toLowerCase().includes(keyword.toLowerCase()),
      )
    )
      continue;
    const group = categories.get(node.category) ?? [];
    group.push(node);
    categories.set(node.category, group);
  }
  const nodeErrors = job.data?.nodeErrors;
  const feedback = useMemo(
    () => (nodeErrors ? [...issues, ...nodeErrors] : issues),
    [issues, nodeErrors],
  );
  const error = catalog.error ?? save.error ?? run.error;
  return (
    <section className="ai-studio" onKeyDown={keyboard}>
      <Space wrap>
        <Link to="/ai/workflows">返回工作流库</Link>
        <Link to={`/ai/workflows/${workflow.id}/versions`}>版本历史</Link>
      </Space>
      <Typography.Title level={2}>{workflow.name}</Typography.Title>
      <Space wrap>
        <Tag>
          {saving ? '保存中' : save.error ? '保存失败' : dirty ? '待保存' : '已保存'} · v
          {committed.version}
        </Tag>
        <Button disabled={!writable || !dirty || saving} onClick={() => save.mutate(graph)}>
          保存工作流
        </Button>
        <Button disabled={!writable || !past.length} onClick={undo}>
          撤销
        </Button>
        <Button disabled={!writable || !future.length} onClick={redo}>
          重做
        </Button>
        <Button
          disabled={!writable || !current}
          onClick={() => {
            if (current) {
              copied.current = current;
              paste();
            }
          }}
        >
          复制节点
        </Button>
        <Button disabled={!writable || !current} danger onClick={remove}>
          删除节点
        </Button>
        <Button onClick={() => exportJson(workflow.name + '.json', graph)}>导出 JSON</Button>
        <Button
          type="primary"
          disabled={!canRun || saving || catalog.isError || !catalog.isSuccess}
          onClick={() => {
            setComputedErrors(true);
            setProblem(graph.nodes.length ? '' : '请先添加运行节点');
            if (graph.nodes.length && !validateAIWorkflow(graph, definitions).length)
              setRunOpen(true);
          }}
        >
          运行工作流
        </Button>
      </Space>
      {error && <Alert type="error" message={errorMessage(error)} />}
      {problem && <Alert type="warning" message={problem} />}
      {!!feedback.length && (
        <Alert
          type="error"
          message="请检查这些节点"
          description={
            <ul>
              {feedback.map(({ nodeId, message }, index) => (
                <li key={index}>
                  <Button type="link" onClick={() => select(nodeId)}>
                    {graph.nodes.find(({ id }) => id === nodeId)?.title ?? nodeId}
                  </Button>
                  {message}
                </li>
              ))}
            </ul>
          }
        />
      )}
      <div className="ai-editor">
        <WorkflowCanvas
          graph={graph}
          catalog={definitions}
          issues={feedback}
          selected={selected}
          onChange={change}
          onSelect={select}
          onError={setProblem}
          readOnly={!writable}
          onMoveNodes={(positions) => {
            const nodes = graph.nodes.map((node) => {
              const pos = positions.get(node.id);
              return pos && (pos.x !== node.pos.x || pos.y !== node.pos.y)
                ? { ...node, pos }
                : node;
            });
            if (nodes.some((node, index) => node !== graph.nodes[index]))
              change({ ...graph, nodes });
          }}
        />
        <aside className="ai-panel">
          {current && meta && (
            <>
              <Typography.Title level={5}>{meta.name} · 参数</Typography.Title>
              <div className="ai-parameters">
                <Select
                  aria-label="节点执行模式"
                  value={current.mode}
                  disabled={!writable}
                  options={[
                    { label: '运行', value: 'ALWAYS' },
                    { label: '旁路', value: 'BYPASS' },
                    { label: '禁用', value: 'NEVER' },
                  ]}
                  onChange={(mode) => editNode({ mode })}
                />
                {meta.inputs.map((port) => (
                  <Parameter
                    key={port.name}
                    port={port}
                    value={current.params[port.name]}
                    disabled={
                      !writable ||
                      graph.links.some(({ to }) => to.node === current.id && to.name === port.name)
                    }
                    change={(value) =>
                      editNode({ params: { ...current.params, [port.name]: value } })
                    }
                  />
                ))}
                {meta.outputNode && (
                  <Checkbox
                    disabled={!writable}
                    checked={graph.outputs.some(({ node }) => node === current.id)}
                    onChange={(event) =>
                      change({
                        ...graph,
                        outputs: event.target.checked
                          ? [...graph.outputs, { node: current.id, slot: 0 }]
                          : graph.outputs.filter(({ node }) => node !== current.id),
                      })
                    }
                  >
                    作为工作流产出
                  </Checkbox>
                )}
              </div>
            </>
          )}
          <Typography.Title level={5}>节点目录</Typography.Title>
          <Input
            aria-label="搜索节点"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索节点名称或别名"
          />
          {catalog.isPending && <Spin />}
          <div className="ai-catalog-items">
            {[...categories].map(([category, nodes]) => (
              <details key={category} open={!!keyword || categories.size < 5}>
                <summary>{category}</summary>
                {nodes.map((node) => (
                  <Button
                    title={node.type}
                    key={node.type}
                    disabled={!writable || node.listOutput}
                    onClick={() => insert(node)}
                  >
                    {node.name}
                    {node.listOutput ? ' · 即将支持' : ''}
                  </Button>
                ))}
              </details>
            ))}
          </div>
        </aside>
      </div>
      {job.data && <JobCard job={job.data} />}
      <Modal
        title="运行参数"
        open={runOpen}
        onCancel={() => setRunOpen(false)}
        confirmLoading={run.isPending}
        onOk={() => run.mutate()}
        okText="提交生成"
      >
        <Input.TextArea
          aria-label="运行参数 JSON"
          rows={5}
          value={runtime}
          onChange={(event) => setRuntime(event.target.value)}
        />
        {run.error && <Alert type="error" message={errorMessage(run.error)} />}
      </Modal>
    </section>
  );
}

function Parameter({
  port,
  value,
  disabled,
  change,
}: {
  port: AINodeType['inputs'][number];
  value: JsonValue | undefined;
  disabled: boolean;
  change: (value: JsonValue) => void;
}) {
  const { type, name, min, max, step, options, multiline } = port;
  let control;
  if (options) {
    const index = options.findIndex((item) => JSON.stringify(item) === JSON.stringify(value));
    control = (
      <Select
        aria-label={name}
        value={index < 0 ? undefined : index}
        disabled={disabled}
        options={options.map((item, value) => ({
          value,
          label: typeof item === 'string' ? item : JSON.stringify(item),
        }))}
        onChange={(key) => {
          const chosen = options[key];
          if (chosen !== undefined) change(chosen);
        }}
      />
    );
  } else if (type === 'INT' || type === 'FLOAT') {
    const numeric = typeof value === 'number' ? value : undefined;
    control = (
      <Space>
        {type === 'FLOAT' && min !== undefined && max !== undefined && (
          <Slider
            ariaLabelForHandle={name + '滑杆'}
            style={{ width: 85 }}
            min={min}
            max={max}
            step={step ?? 0.01}
            value={numeric}
            onChange={change}
            disabled={disabled}
          />
        )}
        <InputNumber
          aria-label={name}
          value={numeric}
          min={min}
          max={max}
          step={step ?? (type === 'INT' ? 1 : 0.01)}
          disabled={disabled}
          onChange={(value) => {
            if (value !== null) change(value);
          }}
        />
      </Space>
    );
  } else if (type === 'BOOLEAN')
    control = (
      <Switch aria-label={name} checked={value === true} onChange={change} disabled={disabled} />
    );
  else if (type === 'STRING' || type === 'ASSET_IMAGE') {
    const Field = multiline ? Input.TextArea : Input;
    control = (
      <Field
        aria-label={name}
        value={typeof value === 'string' ? value : ''}
        placeholder={type === 'ASSET_IMAGE' ? '输入素材库图片 ID' : undefined}
        onChange={(event) => change(event.target.value)}
        disabled={disabled}
      />
    );
  } else
    return (
      <Typography.Text type="secondary">
        {name} · {type}
        {disabled ? ' · 已连线' : ''}
      </Typography.Text>
    );
  return (
    <div>
      <Typography.Text>{name}</Typography.Text>
      <div>{control}</div>
    </div>
  );
}

function VendorStudio({ workflow }: { workflow: Extract<AIWorkflowDto, { kind: 'VENDOR_API' }> }) {
  const [text, setText] = useState('{}');
  const [jobId, setJob] = useState('');
  const canRun = usePermission('ai_job:create');
  const run = useMutation({
    mutationFn: () =>
      aiApi.run({
        workflowId: workflow.id,
        workflowVersion: workflow.version,
        params: jsonObjectSchema.parse(JSON.parse(text) as unknown),
      }),
    onSuccess: (job) => setJob(job.id),
  });
  const job = useQuery({
    queryKey: ['ai-job', jobId],
    queryFn: () => aiApi.job(jobId),
    enabled: !!jobId,
    refetchInterval: ({ state }) => (state.data && activeAI(state.data.state) ? 1100 : false),
  });
  return (
    <section className="ai-studio">
      <Link to="/ai/workflows">返回工作流库</Link>
      <Typography.Title level={2}>{workflow.name}</Typography.Title>
      <Alert type="info" message="当前使用厂商 Mock。真实厂商接入即将支持。" />
      <Input.TextArea
        aria-label="厂商运行参数 JSON"
        rows={5}
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={!canRun}
      />
      <Button disabled={!canRun} onClick={() => run.mutate()} loading={run.isPending}>
        提交生成
      </Button>
      {run.error && <Alert type="error" message={errorMessage(run.error)} />}
      {job.data && (
        <>
          <Tag>{states[job.data.state]}</Tag>
          <JobCard job={job.data} />
        </>
      )}
    </section>
  );
}
