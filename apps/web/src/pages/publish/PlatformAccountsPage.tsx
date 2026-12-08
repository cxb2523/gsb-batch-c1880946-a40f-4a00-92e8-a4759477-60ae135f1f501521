import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type PlatformAccountDto,
  type PlatformAccountInput,
  platformCodeSchema,
} from '@video/contracts';
import {
  Alert,
  Button,
  Form,
  Input,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { Link } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { publishApi } from '../../api/modules/publish.js';
import { usePermission } from '../../auth/session.js';
import { accountLabels, labels } from './labels.js';

export function PlatformAccountsPage() {
  const write = usePermission('platform_account:write');
  const authorize = usePermission('platform_account:authorize');
  const [page, setPage] = useState(1);
  const cache = useQueryClient();
  const [form] = Form.useForm<PlatformAccountInput>();
  const accounts = useQuery({
    queryKey: ['platform-accounts', page],
    queryFn: () => publishApi.accounts(page),
  });
  const presets = useQuery({ queryKey: ['platforms'], queryFn: () => publishApi.platforms() });
  const enabled = presets.data?.some((preset) => preset.enabled);
  const invalidate = () => cache.invalidateQueries({ queryKey: ['platform-accounts'] });
  const add = useMutation({
    mutationFn: (input: PlatformAccountInput) => publishApi.addAccount(input),
    onSuccess: async () => {
      form.resetFields();
      await invalidate();
    },
  });
  const action = useMutation({
    mutationFn: ({ row, bind }: { row: PlatformAccountDto; bind: boolean }) =>
      bind
        ? publishApi.authorize(row.id)
        : publishApi.updateAccount(row.id, { disabled: row.status !== 'DISABLED' }),
    onSuccess: invalidate,
  });
  const error = accounts.error ?? presets.error ?? add.error ?? action.error;
  return (
    <section aria-label="平台账号">
      <Link to="/publish">返回发布中心</Link>
      <Typography.Title level={2}>平台账号</Typography.Title>
      {error && <Alert type="error" showIcon message={errorMessage(error)} />}
      {presets.data && !enabled && <Alert type="info" message="模拟发布尚未启用。" />}
      <Space direction="vertical" style={{ display: 'flex' }}>
        {write && (
          <Form form={form} layout="inline" onFinish={(input) => add.mutate(input)}>
            <Form.Item label="平台" name="platform" rules={[{ required: true }]}>
              <Select
                aria-label="平台"
                style={{ width: 150 }}
                options={platformCodeSchema.options.map((value) => ({
                  value,
                  label: labels[value],
                }))}
              />
            </Form.Item>
            <Form.Item
              label="账号名称"
              name="displayName"
              rules={[{ required: true, whitespace: true }]}
            >
              <Input maxLength={128} placeholder="例如 测试账号" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={add.isPending} disabled={!enabled}>
              添加模拟账号
            </Button>
          </Form>
        )}
        {authorize && <Button disabled>真实平台授权（即将支持）</Button>}
        <Table<PlatformAccountDto>
          rowKey="id"
          scroll={{ x: 560 }}
          pagination={false}
          loading={accounts.isPending}
          dataSource={accounts.data?.items ?? []}
          columns={[
            { title: '平台', render: (_, row) => labels[row.platform] },
            { title: '账号名称', dataIndex: 'displayName' },
            {
              title: '授权状态',
              render: (_, row) => (
                <Space>
                  <Tag>Mock</Tag>
                  <Tag color={row.status === 'ACTIVE' ? 'green' : undefined}>
                    {accountLabels[row.status]}
                  </Tag>
                </Space>
              ),
            },
            {
              title: '授权到期',
              render: (_, row) =>
                row.tokenExpiresAt ? new Date(row.tokenExpiresAt).toLocaleString() : '—',
            },
            {
              title: '操作',
              render: (_, row) => (
                <Space wrap>
                  {authorize && (
                    <Button
                      disabled={!enabled || row.status === 'DISABLED'}
                      onClick={() => action.mutate({ row, bind: true })}
                    >
                      {row.status === 'ACTIVE' ? '刷新模拟授权' : '模拟授权'}
                    </Button>
                  )}
                  {write && (
                    <Popconfirm
                      title={row.status === 'DISABLED' ? '启用此模拟账号？' : '停用此账号？'}
                      onConfirm={() => action.mutate({ row, bind: false })}
                    >
                      <Button>{row.status === 'DISABLED' ? '启用' : '停用'}</Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
        <Pagination
          current={page}
          pageSize={80}
          total={accounts.data?.total ?? 0}
          onChange={setPage}
          showSizeChanger={false}
        />
      </Space>
    </section>
  );
}
