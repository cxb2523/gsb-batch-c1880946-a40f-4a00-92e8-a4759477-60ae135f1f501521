import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AIGenerationOutputDto, type AIJobView, aiJobStateSchema } from '@video/contracts';
import {
  Alert,
  Button,
  Card,
  Empty,
  List,
  Progress,
  Select,
  Space,
  Statistic,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { aiApi } from '../../api/modules/ai.js';
import { useSession } from '../../auth/session.js';
import { activeAI, states } from './ai-ui.js';

export function JobsPage() {
  const [state, setState] = useState<string>();
  const [selected, setSelected] = useState('');
  const jobs = useQuery({
    queryKey: ['ai-jobs', state],
    queryFn: () => aiApi.jobs(state),
    refetchInterval: 3000,
  });
  const queue = useQuery({ queryKey: ['ai-queue'], queryFn: aiApi.queue, refetchInterval: 5000 });
  const active = selected || jobs.data?.items[0]?.id || '';
  const detail = useQuery({
    queryKey: ['ai-job', active],
    queryFn: () => aiApi.job(active),
    enabled: !!active,
    refetchInterval: ({ state }) =>
      state.data && activeAI(state.data.state) ? 1000 + Math.floor(Math.random() * 200) : false,
  });
  const failure = jobs.error ?? queue.error ?? detail.error;
  return (
    <section>
      <Typography.Title level={2}>AI 生成任务</Typography.Title>
      {failure && <Alert type="error" message={errorMessage(failure)} />}
      {queue.data?.warning && <Alert type="warning" message="当前排队较多" />}
      {queue.data?.mockActive && <Tag color="geekblue">已启用开发 Mock</Tag>}
      <Select
        aria-label="任务状态"
        allowClear
        placeholder="全部状态"
        value={state}
        onChange={(value) => {
          setState(value);
          setSelected('');
        }}
        options={aiJobStateSchema.options.map((value) => ({ value, label: states[value] }))}
        style={{ width: 180 }}
      />
      <List
        loading={jobs.isPending}
        dataSource={jobs.data?.items ?? []}
        renderItem={(job) => (
          <List.Item key={job.id}>
            <Space wrap>
              <Button type="link" onClick={() => setSelected(job.id)}>
                生成 {job.id.slice(0, 8)}
              </Button>
              <Tag>{states[job.state]}</Tag>
              <Typography.Text type="secondary">
                {new Date(job.queuedAt).toLocaleString()}
              </Typography.Text>
            </Space>
          </List.Item>
        )}
      />
      {detail.data && <JobCard key={detail.data.id} job={detail.data} />}
    </section>
  );
}

export function JobCard({ job }: { job: AIJobView }) {
  const user = useSession()?.user;
  const owner = user?.id === job.createdById || user?.roles.includes('admin');
  const cache = useQueryClient();
  const change = useMutation({
    mutationFn: (action: 'cancel' | 'retry') =>
      action === 'cancel' ? aiApi.cancel(job.id) : aiApi.retry(job.id),
    onSuccess: (value) => {
      cache.setQueryData(['ai-job', value.id], value);
      void cache.invalidateQueries({ queryKey: ['ai-jobs'] });
      void cache.invalidateQueries({ queryKey: ['ai-queue'] });
    },
  });
  const waits = job.startedAt
    ? Math.max(0, Math.round((Date.parse(job.startedAt) - Date.parse(job.queuedAt)) / 1000))
    : null;
  const execution =
    job.startedAt && job.finishedAt
      ? Math.max(0, Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000))
      : null;
  return (
    <Card size="small" title={`生成 ${job.id.slice(0, 8)} · ${states[job.state]}`}>
      <Space wrap>
        {job.position !== null && <Tag>排队第 {job.position} 位</Tag>}
        <Tag>工作流 v{job.workflowVersion}</Tag>
        <Tag>尝试 {job.attempt}</Tag>
        {waits !== null && <Tag>等待 {waits} 秒</Tag>}
        {execution !== null && <Tag>执行 {execution} 秒</Tag>}
        {owner &&
          user?.permissions.includes('ai_job:cancel') &&
          activeAI(job.state) &&
          !job.cancelRequested &&
          !job.outputs.length && (
            <Button onClick={() => change.mutate('cancel')} loading={change.isPending}>
              取消任务
            </Button>
          )}
        {owner &&
          user?.permissions.includes('ai_job:retry') &&
          ['FAILED', 'CANCELED'].includes(job.state) &&
          !job.outputs.length && (
            <Button onClick={() => change.mutate('retry')} loading={change.isPending}>
              重试生成
            </Button>
          )}
      </Space>
      <Progress percent={job.progress} status={job.state === 'FAILED' ? 'exception' : undefined} />
      {job.cancelRequested && activeAI(job.state) && (
        <Alert type="info" message="已请求取消，等待当前引擎任务结束或确认中断" />
      )}
      {(job.errorMessage || change.error) && (
        <Alert
          type={job.state === 'FAILED' ? 'error' : 'warning'}
          message={job.errorMessage ?? errorMessage(change.error)}
        />
      )}
      {job.state === 'SUCCEEDED' && !job.outputs.length && (
        <Empty description="本次生成没有产出文件" />
      )}
      {job.outputs.map((row) => (
        <OutputCard
          key={row.id}
          row={row}
          owner={!!owner && !!user?.permissions.includes('ai_job:retry')}
        />
      ))}
    </Card>
  );
}

function OutputCard({ row, owner }: { row: AIGenerationOutputDto; owner: boolean }) {
  const cache = useQueryClient();
  const [visible, setVisible] = useState(false);
  const preview = useQuery({
    queryKey: ['ai-output', row.id],
    queryFn: () => aiApi.preview(row.id),
    enabled: row.ingested,
    refetchInterval: ({ state }) =>
      state.data?.status && !['READY', 'FAILED', 'QUARANTINED'].includes(state.data.status)
        ? 1800
        : false,
  });
  const retry = useMutation({
    mutationFn: () => aiApi.reingest(row.id),
    onSuccess: () => void cache.invalidateQueries({ queryKey: ['ai-job', row.jobId] }),
  });
  const source = row.provenance;
  return (
    <Card size="small" title={row.filename} style={{ marginTop: 10 }}>
      <Space wrap>
        <Tag>
          {row.ingested
            ? preview.data?.status === 'READY'
              ? '素材已就绪'
              : '已入库 · 等待代理'
            : '待回填'}
        </Tag>
        {owner && !row.ingested && (
          <Button loading={retry.isPending} onClick={() => retry.mutate()}>
            重试回填
          </Button>
        )}
        {preview.data?.downloadUrl && (
          <a href={preview.data.downloadUrl} rel="noreferrer">
            下载原文件
          </a>
        )}
        <Button onClick={() => setVisible(!visible)}>溯源详情</Button>
      </Space>
      {(preview.error || retry.error) && (
        <Alert type="error" message={errorMessage(preview.error ?? retry.error)} />
      )}
      {preview.data?.url && row.mediaKind === 'VIDEO' && (
        <video
          aria-label={row.filename}
          src={preview.data.url}
          controls
          preload="metadata"
          style={{ display: 'block', maxWidth: 420, width: '100%' }}
        />
      )}
      {preview.data?.url && row.mediaKind === 'IMAGE' && (
        <img
          src={preview.data.url}
          alt={row.filename}
          style={{ display: 'block', maxWidth: 420 }}
        />
      )}
      {preview.data?.url && row.mediaKind === 'AUDIO' && (
        <audio src={preview.data.url} controls preload="metadata" />
      )}
      {visible && (
        <div>
          <p>
            {source.workflow.name} · v{source.workflow.version} ·{' '}
            {new Date(source.generatedAt).toLocaleString()}
          </p>
          {source.models.map((model, index) => (
            <div key={index}>
              {model.name} · {model.license ?? '许可未核实'} ·{' '}
              {model.commercialUse ? '已登记可商用' : '商用状态待核查'}
            </div>
          ))}
          {source.inputs.map((input) => (
            <div key={input.assetId + input.role}>
              {input.role} · {input.assetId}
            </div>
          ))}
          <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(source.params, null, 2)}</pre>
        </div>
      )}
    </Card>
  );
}

export function AIQueuePage() {
  const queue = useQuery({ queryKey: ['ai-queue'], queryFn: aiApi.queue, refetchInterval: 4000 });
  const stats = useQuery({ queryKey: ['ai-stats'], queryFn: aiApi.stats, refetchInterval: 6000 });
  const data = queue.data;
  return (
    <section>
      <Typography.Title level={2}>AI 算力监控</Typography.Title>
      {(queue.error || stats.error) && (
        <Alert type="error" message={errorMessage(queue.error ?? stats.error)} />
      )}
      {data?.mockActive && <Alert type="info" message="当前存在开发 Mock，显示的算力为模拟状态" />}
      {data?.warning && <Alert type="warning" message="当前排队较多" />}
      <Space wrap size="large">
        <Statistic title="待调度" value={data?.queued ?? 0} />
        <Statistic title="使用中" value={data?.running ?? 0} />
        <Statistic title="可用总并发" value={data?.capacity ?? 0} />
        <Statistic title="我的排队位置" value={data?.position ?? '—'} />
        <Statistic title="已完成" value={stats.data?.succeeded ?? 0} />
        <Statistic title="失败" value={stats.data?.failed ?? 0} />
      </Space>
      {data?.engineStates.map((row) => (
        <Tag key={row.kind + row.state}>
          {row.kind} · {row.state} · {row.count}
        </Tag>
      ))}
      {data?.workers.map((worker) => (
        <Card key={worker.id} size="small" title={worker.name}>
          <p>
            {worker.state} · {worker.runningJobs} / {worker.concurrency}
          </p>
          {worker.gpuInfo && (
            <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(worker.gpuInfo, null, 2)}</pre>
          )}
        </Card>
      ))}
    </section>
  );
}
