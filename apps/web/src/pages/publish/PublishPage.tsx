import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type PublishTaskDto,
  idSchema,
  platformCodeSchema,
  publishTaskStatusSchema,
} from '@video/contracts';
import {
  Alert,
  Button,
  Pagination,
  Popconfirm,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { publishApi } from '../../api/modules/publish.js';
import { usePermission } from '../../auth/session.js';
import { PublishPlan } from './PublishPlan.js';
import { labels, taskLabels } from './labels.js';

const pageSize = 25;
const complete = new Set<PublishTaskDto['status']>(['PUBLISHED', 'FAILED', 'CANCELED']);
function describeTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : '立即';
}

export function PublishPage() {
  const [query] = useSearchParams();
  const initialVersion = idSchema.safeParse(query.get('version')).data;
  const create = usePermission('publish:create');
  const retry = usePermission('publish:retry');
  const cancel = usePermission('publish:cancel');
  const readAccounts = usePermission('platform_account:read');
  const [open, setOpen] = useState(!!initialVersion && !!create);
  const [status, setStatus] = useState<PublishTaskDto['status']>();
  const [platform, setPlatform] = useState<PublishTaskDto['platform']>();
  const [page, setPage] = useState(1);
  const cache = useQueryClient();
  const tasks = useQuery({
    queryKey: ['publish-tasks', page, status, platform],
    queryFn: () => publishApi.list({ page, pageSize, status, platform }),
    refetchInterval: ({ state }) =>
      state.data?.items.some((row) => !complete.has(row.status)) ? 1500 : false,
  });
  const action = useMutation({
    mutationFn: ({ id, type }: { id: string; type: 'cancel' | 'retry' }) =>
      publishApi.action(id, type),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['publish-tasks'] });
    },
  });
  const error = tasks.error ?? action.error;
  return (
    <section aria-label="发布中心">
      <Typography.Title level={2}>多平台发布</Typography.Title>
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        <Alert type="info" message="当前六个平台使用 Mock。模拟发布成功后，可在站内播放变体。" />
        {error && <Alert type="error" showIcon message={errorMessage(error)} />}
        <Space wrap>
          {create && (
            <Button type="primary" onClick={() => setOpen(true)}>
              新建发布计划
            </Button>
          )}
          {readAccounts && <Link to="/platform-accounts">管理平台账号</Link>}
          <Select
            aria-label="筛选平台"
            placeholder="全部平台"
            allowClear
            value={platform}
            style={{ width: 145 }}
            options={platformCodeSchema.options.map((value) => ({ value, label: labels[value] }))}
            onChange={(value: PublishTaskDto['platform'] | undefined) => {
              setPlatform(value);
              setPage(1);
            }}
          />
          <Select
            aria-label="筛选发布状态"
            placeholder="全部状态"
            allowClear
            value={status}
            style={{ width: 150 }}
            options={publishTaskStatusSchema.options.map((value) => ({
              value,
              label: taskLabels[value],
            }))}
            onChange={(value: PublishTaskDto['status'] | undefined) => {
              setStatus(value);
              setPage(1);
            }}
          />
        </Space>
        <Table<PublishTaskDto>
          rowKey="id"
          scroll={{ x: 825 }}
          pagination={false}
          loading={tasks.isPending}
          dataSource={tasks.data?.items ?? []}
          columns={[
            {
              title: '文案与版本',
              render: (_, row) => (
                <Space direction="vertical" size={0}>
                  <Typography.Text strong>{row.title}</Typography.Text>
                  <Typography.Text type="secondary">{row.versionTitle}</Typography.Text>
                </Space>
              ),
            },
            {
              title: '平台账号',
              render: (_, row) => (
                <Space direction="vertical" size={0}>
                  <span>
                    {labels[row.platform]} · {row.accountName}
                  </span>
                  <Tag>Mock</Tag>
                </Space>
              ),
            },
            { title: '发布时间', render: (_, row) => describeTime(row.scheduledAt) },
            {
              title: '状态',
              render: (_, row) => (
                <Space direction="vertical" size={1}>
                  <Tag
                    color={
                      row.status === 'PUBLISHED'
                        ? 'green'
                        : row.status === 'FAILED'
                          ? 'red'
                          : undefined
                    }
                  >
                    {taskLabels[row.status]}
                  </Tag>
                  {!complete.has(row.status) && (
                    <Progress percent={row.progress} style={{ width: 110 }} />
                  )}
                  {!!row.retryCount && (
                    <Typography.Text type="secondary">已重试 {row.retryCount} 次</Typography.Text>
                  )}
                  {row.errorMessage && (
                    <Typography.Text
                      type="danger"
                      ellipsis={{ tooltip: row.errorMessage }}
                      style={{ maxWidth: 230 }}
                    >
                      {row.errorMessage}
                    </Typography.Text>
                  )}
                </Space>
              ),
            },
            {
              title: '操作',
              render: (_, row) => (
                <Space wrap>
                  {row.status === 'PUBLISHED' && row.publishUrl && (
                    <Link to={'/publish/mock/' + row.id}>查看模拟结果</Link>
                  )}
                  {retry && row.canRetry && (
                    <Button onClick={() => action.mutate({ id: row.id, type: 'retry' })}>
                      重试
                    </Button>
                  )}
                  {cancel && row.canCancel && (
                    <Popconfirm
                      title="取消此发布任务？"
                      onConfirm={() => action.mutate({ id: row.id, type: 'cancel' })}
                    >
                      <Button danger>取消发布</Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
        <Pagination
          current={page}
          total={tasks.data?.total ?? 0}
          pageSize={pageSize}
          showSizeChanger={false}
          onChange={setPage}
        />
      </Space>
      {open && create && (
        <PublishPlan initialVersion={initialVersion} close={() => setOpen(false)} />
      )}
    </section>
  );
}
