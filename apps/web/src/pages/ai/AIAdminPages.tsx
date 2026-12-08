import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type AIModelInput,
  type AIProviderAdminDto,
  type AIProviderRegistration,
  aiModelInputSchema,
  aiProviderRegistrationSchema,
} from '@video/contracts';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { aiApi } from '../../api/modules/ai.js';
import { usePermission, useSession } from '../../auth/session.js';

export function ProvidersPage() {
  const write = usePermission('ai_provider:write');
  const probe = usePermission('ai_provider:probe');
  const models = usePermission('ai_model:write');
  const remove = usePermission('ai_provider:delete');
  const cache = useQueryClient();
  const [form] = Form.useForm<AIProviderRegistration>();
  const [editing, setEditing] = useState<AIProviderAdminDto | null | undefined>();
  const [inspecting, setInspecting] = useState('');
  const providers = useQuery({
    queryKey: ['ai-providers'],
    queryFn: aiApi.providers,
    refetchInterval: 5000,
  });
  const inventory = useQuery({
    queryKey: ['ai-inventory', inspecting],
    queryFn: () => aiApi.inventory(inspecting),
    enabled: !!inspecting,
  });
  const action = useMutation({
    mutationFn: (operation: () => Promise<unknown>) => operation(),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['ai-providers'] });
      void cache.invalidateQueries({ queryKey: ['ai-models'] });
    },
  });
  const failure = providers.error ?? action.error ?? inventory.error;
  const open = (row: AIProviderAdminDto | null) => {
    form.resetFields();
    form.setFieldsValue(
      row
        ? { ...row, concurrency: undefined }
        : { kind: 'LOCAL_COMFY', enabled: true, concurrency: 1 },
    );
    setEditing(row);
  };
  return (
    <section>
      <Typography.Title level={2}>AI 引擎配置</Typography.Title>
      {failure && <Alert type="error" message={errorMessage(failure)} />}
      <p>真实引擎地址和凭证由服务端环境配置。厂商侧当前使用 Mock。</p>
      {write && (
        <Button type="primary" onClick={() => open(null)}>
          注册本地引擎
        </Button>
      )}
      {(providers.data ?? []).map((row) => (
        <Card
          key={row.id}
          size="small"
          title={row.name}
          style={{ marginBlock: 12 }}
          extra={<Tag>{row.state}</Tag>}
        >
          <p>
            {row.kind} · {row.engineId} · {row.baseUrl} ·{' '}
            {row.credentialsConfigured ? '已配置凭证' : '未配置凭证'}
          </p>
          {row.lastProbedAt && <p>探测于 {new Date(row.lastProbedAt).toLocaleString()}</p>}
          {row.lastError && <Alert type="error" message={row.lastError} />}
          <Space wrap>
            {write && (
              <Button loading={action.isPending} onClick={() => open(row)}>
                编辑配置
              </Button>
            )}
            {write && (
              <Button
                loading={action.isPending}
                onClick={() =>
                  action.mutate(() => aiApi.patchProvider(row.id, { enabled: !row.enabled }))
                }
              >
                {row.enabled ? '停用' : '启用'}
              </Button>
            )}
            {probe && (
              <Button
                loading={action.isPending}
                onClick={() => action.mutate(() => aiApi.probe(row.id))}
              >
                连通性探测
              </Button>
            )}
            <Button onClick={() => setInspecting(row.id)}>引擎模型清单</Button>
            {models && (
              <Button
                loading={action.isPending}
                onClick={() => action.mutate(() => aiApi.sync(row.id))}
              >
                同步模型清单
              </Button>
            )}
            {remove && (
              <Button
                danger
                loading={action.isPending}
                onClick={() => {
                  if (window.confirm(`移除「${row.name}」？`))
                    action.mutate(() => aiApi.deleteProvider(row.id));
                }}
              >
                删除引擎
              </Button>
            )}
          </Space>
        </Card>
      ))}
      <Modal
        title="引擎模型清单"
        open={!!inspecting}
        onCancel={() => setInspecting('')}
        footer={null}
      >
        {inventory.error && <Alert type="error" message={errorMessage(inventory.error)} />}
        <Table
          rowKey={(row) => row.category + row.filename}
          loading={inventory.isPending}
          dataSource={inventory.data ?? []}
          columns={[
            { title: '分类', dataIndex: 'category' },
            { title: '文件名', dataIndex: 'filename' },
          ]}
        />
      </Modal>
      <Modal
        title={editing ? '编辑引擎' : '注册本地引擎'}
        open={editing !== undefined}
        onCancel={() => setEditing(undefined)}
        onOk={() => form.submit()}
        okText="保存配置"
        confirmLoading={action.isPending}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) =>
            action.mutate(async () => {
              if (editing) {
                const { name, baseUrl, concurrency } = values;
                await aiApi.patchProvider(editing.id, {
                  name,
                  baseUrl: baseUrl === editing.baseUrl ? undefined : baseUrl,
                  concurrency,
                });
              } else await aiApi.provider(aiProviderRegistrationSchema.parse(values));
              setEditing(undefined);
            })
          }
        >
          <Form.Item name="name" label="引擎名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="engineId" label="引擎标识" rules={[{ required: true }]}>
            <Input disabled={!!editing} />
          </Form.Item>
          <Form.Item name="kind" label="引擎类型" rules={[{ required: true }]}>
            <Select
              disabled
              options={[
                { value: 'LOCAL_COMFY', label: 'ComfyUI' },
                { value: 'VENDOR_API', label: '厂商 Mock' },
              ]}
            />
          </Form.Item>
          <Form.Item name="baseUrl" label="内网地址" rules={[{ required: true, type: 'url' }]}>
            <Input disabled={editing?.engineId.startsWith('mock-')} />
          </Form.Item>
          <Form.Item name="concurrency" label="并发上限">
            <InputNumber min={1} max={16} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}

export function ModelsPage() {
  const actor = useSession()?.user;
  const canManage = actor?.roles.some((role) => role === 'admin' || role === 'publisher');
  const edit = usePermission('ai_model:write');
  const remove = usePermission('ai_model:delete');
  const cache = useQueryClient();
  const [form] = Form.useForm<AIModelInput>();
  const [selected, setSelected] = useState<string | null>();
  const list = useQuery({ queryKey: ['ai-models'], queryFn: aiApi.models, enabled: !!canManage });
  const action = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['ai-models'] });
      setSelected(undefined);
    },
  });
  if (!canManage) return <Alert type="error" message="当前角色无法进入模型登记页" />;
  return (
    <section>
      <Typography.Title level={2}>AI 模型登记</Typography.Title>
      {(list.error || action.error) && (
        <Alert type="error" message={errorMessage(list.error ?? action.error)} />
      )}
      {edit && (
        <Button
          type="primary"
          onClick={() => {
            form.resetFields();
            setSelected(null);
          }}
        >
          登记模型
        </Button>
      )}
      <Table
        rowKey="id"
        loading={list.isPending}
        dataSource={list.data ?? []}
        columns={[
          { title: '名称', dataIndex: 'name' },
          { title: '分类', dataIndex: 'category' },
          { title: '许可', render: (_: unknown, row) => row.license ?? '未核实' },
          {
            title: '商用状态',
            render: (_: unknown, row) => <Tag>{row.commercialUse ? '允许' : '待核查或受限'}</Tag>,
          },
          {
            title: '操作',
            render: (_: unknown, row) => (
              <Space>
                {edit && (
                  <Button
                    onClick={() => {
                      form.resetFields();
                      form.setFieldsValue(aiModelInputSchema.strip().parse(row));
                      setSelected(row.id);
                    }}
                  >
                    编辑
                  </Button>
                )}
                {remove && (
                  <Button
                    danger
                    onClick={() => {
                      if (window.confirm(`移除模型「${row.name}」的登记？`))
                        action.mutate(() => aiApi.deleteModel(row.id));
                    }}
                  >
                    移除
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title="模型登记"
        open={selected !== undefined}
        onCancel={() => setSelected(undefined)}
        onOk={() => form.submit()}
        okText="保存模型"
        confirmLoading={action.isPending}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) =>
            action.mutate(() =>
              aiApi.model(
                selected ?? null,
                aiModelInputSchema.parse({
                  ...values,
                  license: values.license?.trim() || null,
                  licenseUrl: values.licenseUrl?.trim() || null,
                }),
              ),
            )
          }
        >
          <Form.Item name="name" label="模型名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="category" label="分类" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="source" label="来源" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="filename" label="模型文件名">
            <Input />
          </Form.Item>
          <Form.Item name="vendorModelId" label="厂商模型标识">
            <Input />
          </Form.Item>
          <Form.Item name="license" label="模型许可">
            <Input />
          </Form.Item>
          <Form.Item name="licenseUrl" label="许可来源 URL">
            <Input />
          </Form.Item>
          <Space>
            <Form.Item name="commercialUse" label="允许商用" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked" initialValue={true}>
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </section>
  );
}
