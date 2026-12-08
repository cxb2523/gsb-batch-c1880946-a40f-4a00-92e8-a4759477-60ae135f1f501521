import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ApprovalInstanceDto,
  type ReturnableStage,
  idSchema,
  returnableStageSchema,
} from '@video/contracts';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  List,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import {
  approvalDetail,
  approvalHistory,
  approvalTasks,
  reviewAILicenses,
  vote,
} from '../../api/modules/review.js';
import { useSession } from '../../auth/session.js';
import { ReviewPlayer } from './ReviewPlayer.js';
import { stageLabels } from './stage-labels.js';

const states = {
  PENDING: '待审批',
  APPROVED: '已通过',
  REJECTED: '已打回',
  CANCELED: '已取消',
  SKIPPED: '已跳过',
};

export function ApprovalTasksPage() {
  const query = useQuery({ queryKey: ['approval-tasks'], queryFn: approvalTasks });
  return (
    <section>
      <Typography.Title level={2}>待我审批</Typography.Title>
      {query.error && <Alert type="error" message={errorMessage(query.error)} />}
      <List
        loading={query.isPending}
        dataSource={query.data ?? []}
        locale={{ emptyText: <Empty description="暂无待审批事项" /> }}
        renderItem={(item) => (
          <List.Item key={item.id}>
            <Space wrap>
              <Link to={`/approvals/${item.id}`}>
                {item.nodes.find(({ order }) => order === item.currentOrder)?.name ?? '打开审批'}
              </Link>
              <Typography.Text type="secondary">
                {new Date(item.submittedAt).toLocaleString()}
              </Typography.Text>
            </Space>
          </List.Item>
        )}
      />
    </section>
  );
}

export function ApprovalDetailPage() {
  const id = idSchema.safeParse(useParams().instance).data ?? '';
  const query = useQuery({
    queryKey: ['approval-instance', id],
    queryFn: () => approvalDetail(id),
    enabled: !!id,
  });
  return (
    <section>
      <Link to="/approvals">返回待我审批</Link>
      <Typography.Title level={2}>审批详情</Typography.Title>
      {(!id || query.error) && (
        <Alert type="error" message={query.error ? errorMessage(query.error) : '审批不存在'} />
      )}
      {id && query.isPending && <Spin />}
      {query.data && <ApprovalInstance key={query.data.id} value={query.data} />}
    </section>
  );
}

export function ApprovalHistoryPage() {
  const { id, vid } = useParams();
  const projectId = idSchema.safeParse(id).data;
  const versionId = idSchema.safeParse(vid).data ?? '';
  const [search, setSearch] = useSearchParams();
  const query = useQuery({
    queryKey: ['approval-history', versionId],
    queryFn: () => approvalHistory(versionId),
    enabled: !!projectId && !!versionId,
  });
  const items = query.data ?? [];
  if (!projectId || !versionId || items.some((row) => row.projectId !== projectId))
    return <Alert type="error" message="版本不存在" />;
  const active = items.find(({ id }) => id === search.get('instance')) ?? items[0];
  return (
    <section>
      <Link to={`/projects/${projectId}/versions`}>返回项目版本</Link>
      <Typography.Title level={2}>审批历史</Typography.Title>
      {query.error && <Alert type="error" message={errorMessage(query.error)} />}
      {query.isPending && <Spin />}
      {active ? (
        <>
          <Select
            aria-label="选择送审记录"
            value={active.id}
            onChange={(instance) => setSearch({ instance })}
            options={items.map((item) => ({
              value: item.id,
              label: `${new Date(item.submittedAt).toLocaleString()} · ${states[item.status]}`,
            }))}
            style={{ minWidth: 260, marginBottom: 12 }}
          />
          <ApprovalInstance key={active.id} value={active} />
        </>
      ) : (
        !query.isPending && !query.error && <Empty description="该版本尚未送审" />
      )}
    </section>
  );
}

function ApprovalInstance({ value }: { value: ApprovalInstanceDto }) {
  const actor = useSession()?.user;
  const cache = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const warnings = useQuery({
    queryKey: ['ai-license-warnings', value.versionId],
    queryFn: () => reviewAILicenses(value.versionId),
    enabled: value.status === 'PENDING',
  });
  const [mode, setMode] = useState<'approve' | 'return'>();
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState<ReturnableStage>();
  const node =
    value.status === 'PENDING'
      ? value.nodes.find(
          ({ order, status }) => order === value.currentOrder && status === 'PENDING',
        )
      : undefined;
  const mayAct = node?.assignees.some(
    ({ approverId, decision }) => approverId === actor?.id && !decision,
  );
  const mutation = useMutation({
    mutationFn: () => {
      if (!node || (!target && mode === 'return')) throw new Error('请选择打回环节');
      return vote(node.id, reason, mode === 'return' ? target : undefined);
    },
    onSuccess: (updated) => {
      setMode(undefined);
      cache.setQueryData(['approval-instance', value.id], updated);
      void cache.invalidateQueries({ queryKey: ['approval-history', value.versionId] });
      void cache.invalidateQueries({ queryKey: ['approval-tasks'] });
      void cache.invalidateQueries({ queryKey: ['versions', value.projectId] });
    },
  });
  const open = (next: 'approve' | 'return') => {
    mutation.reset();
    setReason('');
    setTarget(undefined);
    setMode(next);
  };
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Tag>{states[value.status]}</Tag>
      {value.status === 'PENDING' && <ReviewPlayer id={value.versionId} player={player} />}
      {warnings.error && <Alert type="error" message={errorMessage(warnings.error)} />}
      {warnings.data?.map((warning) => (
        <Alert
          key={warning.assetId}
          type="warning"
          message={`${warning.assetName} · AI 模型许可或商用状态待核查`}
          description={`${warning.workflow} · ${warning.models.join('、')}`}
        />
      ))}
      {value.nodes.map((item) => (
        <Card
          key={item.id}
          size="small"
          title={`${item.order}. ${item.name}`}
          extra={
            <Space>
              <Tag>{item.type === 'ALL' ? '会签' : '或签'}</Tag>
              <Tag>{states[item.status]}</Tag>
            </Space>
          }
        >
          <ul>
            {item.assignees.map((person) => (
              <li key={person.approverId}>
                {person.displayName} ·{' '}
                {person.decision
                  ? states[person.decision]
                  : item.status === 'PENDING'
                    ? '待处理'
                    : '未表决'}
                {person.actedAt && ` · ${new Date(person.actedAt).toLocaleString()}`}
                {person.comment && <p style={{ whiteSpace: 'pre-wrap' }}>{person.comment}</p>}
              </li>
            ))}
          </ul>
          {item.returnToStage && (
            <Alert
              type="warning"
              message={`打回至${stageLabels[item.returnToStage]}`}
              description={item.comment}
            />
          )}
          {item.id === node?.id && mayAct && (
            <Space>
              {actor?.permissions.includes('approval:approve') && (
                <Button type="primary" onClick={() => open('approve')}>
                  通过
                </Button>
              )}
              {actor?.permissions.includes('approval:return') && (
                <Button danger onClick={() => open('return')}>
                  打回
                </Button>
              )}
            </Space>
          )}
        </Card>
      ))}
      <Modal
        title={mode === 'return' ? '打回版本' : '通过审批'}
        open={!!mode}
        onCancel={() => setMode(undefined)}
        onOk={() => mutation.mutate()}
        okText={mode === 'return' ? '确认打回' : '确认通过'}
        okButtonProps={{
          disabled: mode === 'return' && (!target || !reason.trim()),
          danger: mode === 'return',
        }}
        confirmLoading={mutation.isPending}
      >
        {mutation.error && <Alert type="error" message={errorMessage(mutation.error)} />}
        <Space direction="vertical" style={{ width: '100%' }}>
          {mode === 'return' && (
            <Select
              aria-label="打回环节"
              value={target}
              onChange={setTarget}
              placeholder="选择打回环节"
              style={{ width: '100%' }}
              options={returnableStageSchema.options.map((stage) => ({
                value: stage,
                label: stageLabels[stage],
              }))}
            />
          )}
          <Input.TextArea
            aria-label="审批意见"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={mode === 'return' ? '填写打回理由' : '审批意见（选填）'}
            maxLength={4000}
            rows={4}
          />
        </Space>
      </Modal>
    </Space>
  );
}
