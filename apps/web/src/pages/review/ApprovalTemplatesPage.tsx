import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApprovalTemplateInput } from '@video/contracts';
import {
  Alert,
  Button,
  Form,
  Input,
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
import {
  listApprovalRoles,
  listTemplates,
  saveApprovalTemplate,
} from '../../api/modules/review.js';

export function ApprovalTemplatesPage() {
  const cache = useQueryClient();
  const templates = useQuery({ queryKey: ['approval-templates'], queryFn: listTemplates });
  const roles = useQuery({ queryKey: ['approval-roles'], queryFn: listApprovalRoles });
  const [form] = Form.useForm<ApprovalTemplateInput>();
  const [editing, setEditing] = useState<string | null>();
  const saving = useMutation({
    mutationFn: (input: ApprovalTemplateInput) =>
      saveApprovalTemplate(editing ?? null, {
        ...input,
        nodes: input.nodes.map(({ name, roleIds, type }, index) => ({
          name,
          roleIds,
          type,
          order: index + 1,
        })),
      }),
    onSuccess: () => {
      setEditing(undefined);
      void cache.invalidateQueries({ queryKey: ['approval-templates'] });
    },
  });
  const open = (id: string | null, input: ApprovalTemplateInput) => {
    saving.reset();
    form.resetFields();
    form.setFieldsValue(input);
    setEditing(id);
  };
  const empty = { order: 1, name: '', type: 'ANY', roleIds: [] } as const;
  const error = templates.error ?? roles.error;
  return (
    <section>
      <Typography.Title level={2}>审批模板</Typography.Title>
      {error && <Alert type="error" message={errorMessage(error)} />}
      <Button
        type="primary"
        onClick={() => open(null, { name: '', active: true, nodes: [{ ...empty, roleIds: [] }] })}
      >
        新建模板
      </Button>
      <Table
        rowKey="id"
        dataSource={templates.data ?? []}
        loading={templates.isPending}
        pagination={false}
        columns={[
          { title: '名称', dataIndex: 'name' },
          {
            title: '节点',
            render: (_value: unknown, row) => row.nodes.map(({ name }) => name).join(' → '),
          },
          {
            title: '状态',
            render: (_value: unknown, row) => <Tag>{row.active ? '启用' : '停用'}</Tag>,
          },
          {
            title: '操作',
            render: (_value: unknown, row) => (
              <Button
                onClick={() =>
                  open(row.id, {
                    name: row.name,
                    active: row.active,
                    nodes: row.nodes,
                  })
                }
              >
                编辑模板
              </Button>
            ),
          },
        ]}
      />
      <Modal
        title={editing ? '编辑审批模板' : '新建审批模板'}
        open={editing !== undefined}
        width={720}
        onCancel={() => setEditing(undefined)}
        onOk={() => form.submit()}
        okText="保存模板"
        confirmLoading={saving.isPending}
      >
        {saving.error && <Alert type="error" message={errorMessage(saving.error)} />}
        <Form form={form} layout="vertical" onFinish={(value) => saving.mutate(value)}>
          <Form.Item
            name="name"
            label="模板名称"
            rules={[{ required: true, whitespace: true, max: 128 }]}
          >
            <Input maxLength={128} />
          </Form.Item>
          <Form.Item name="active" label="启用模板" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.List name="nodes">
            {(fields, { add, move, remove }) => (
              <>
                {fields.map(({ key, name }) => (
                  <fieldset key={key} style={{ marginBottom: 12 }}>
                    <legend>节点 {name + 1}</legend>
                    <Form.Item
                      name={[name, 'name']}
                      label="节点名称"
                      rules={[{ required: true, whitespace: true, max: 128 }]}
                    >
                      <Input maxLength={128} />
                    </Form.Item>
                    <Form.Item name={[name, 'type']} label="表决方式" rules={[{ required: true }]}>
                      <Select
                        options={[
                          { value: 'ANY', label: '或签 · 任一人通过' },
                          { value: 'ALL', label: '会签 · 所有人通过' },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[name, 'roleIds']}
                      label="审批角色"
                      rules={[{ required: true, type: 'array', min: 1 }]}
                    >
                      <Select
                        mode="multiple"
                        options={roles.data?.map(({ id, name }) => ({ value: id, label: name }))}
                      />
                    </Form.Item>
                    <Space>
                      <Button disabled={name === 0} onClick={() => move(name, name - 1)}>
                        上移
                      </Button>
                      <Button
                        disabled={name + 1 === fields.length}
                        onClick={() => move(name, name + 1)}
                      >
                        下移
                      </Button>
                      <Button disabled={fields.length === 1} danger onClick={() => remove(name)}>
                        删除节点
                      </Button>
                    </Space>
                  </fieldset>
                ))}
                <Button
                  disabled={fields.length >= 20}
                  onClick={() => add({ ...empty, roleIds: [] })}
                >
                  新增节点
                </Button>
              </>
            )}
          </Form.List>
        </Form>
      </Modal>
    </section>
  );
}
