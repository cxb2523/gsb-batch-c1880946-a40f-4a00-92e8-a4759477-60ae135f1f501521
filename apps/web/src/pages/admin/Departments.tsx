import { PageContainer } from '@ant-design/pro-components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DepartmentDto, DepartmentInput, MoveDepartment } from '@video/contracts';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Skeleton,
  Space,
  Switch,
  Tag,
  Tree,
  type TreeDataNode,
  type TreeProps,
} from 'antd';
import { useState } from 'react';

import { apiError, errorMessage } from '../../api/errors.js';
import { listUsers } from '../../api/modules/admin.js';
import {
  createDepartment,
  deleteDepartment,
  listDepartments,
  moveDepartment,
  updateDepartment,
} from '../../api/modules/departments.js';
import { usePermission, useSession } from '../../auth/session.js';

type ModalState =
  | { mode: 'create'; parent: DepartmentDto | null }
  | { mode: 'update' | 'move' | 'delete'; item: DepartmentDto };
type Fields = DepartmentInput & { position?: number };
type TreeNode = TreeDataNode & { children: TreeNode[] };
const departmentsKey = ['admin', 'departments'];
const organizationRoles = new Set(['admin', 'legal', 'publisher']);

function buildTree(items: DepartmentDto[]): TreeNode[] {
  const nodes = new Map<string, TreeNode>(
    items.map((item) => [
      item.id,
      {
        key: item.id,
        title: (
          <Space size="small">
            <span>{item.name}</span>
            {!item.enabled && <Tag>已停用</Tag>}
          </Space>
        ),
        children: [],
      },
    ]),
  );
  const roots: TreeNode[] = [];
  for (const item of items) {
    const node = nodes.get(item.id);
    if (!node) continue;
    const parent = item.parentId ? nodes.get(item.parentId) : undefined;
    (parent?.children ?? roots).push(node);
  }
  return roots;
}

export function Departments() {
  const session = useSession();
  const canWrite = usePermission('department:write');
  const canDelete = usePermission('department:delete');
  const canReadUsers = usePermission('user:read');
  const companyWide = !!session?.user.roles.some((role) => organizationRoles.has(role));
  const [form] = Form.useForm<Fields>();
  const [editing, setEditing] = useState<ModalState>();
  const [selectedId, setSelectedId] = useState<string>();
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const [leaderSearch, setLeaderSearch] = useState('');
  const [notice, setNotice] = useState<string>();
  const cache = useQueryClient();
  const departments = useQuery({
    queryKey: departmentsKey,
    queryFn: listDepartments,
    retry: false,
  });
  const users = useQuery({
    queryKey: ['admin', 'department-leaders', leaderSearch],
    queryFn: () => listUsers(1, 30, leaderSearch),
    enabled: canReadUsers && (editing?.mode === 'create' || editing?.mode === 'update'),
    retry: false,
  });
  const items = departments.data ?? [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const active =
    (selectedId ? byId.get(selectedId) : undefined) ?? items.find((item) => item.parentId === null);
  const parentIds = [...new Set(items.flatMap(({ parentId }) => (parentId ? [parentId] : [])))];
  const expandParent = (id: string | null) => {
    if (id) setCollapsed((prev) => new Set([...prev].filter((item) => item !== id)));
  };
  const canMove = (item: DepartmentDto) =>
    canWrite && (companyWide || item.id !== session?.user.departmentId);
  const isTargetAllowed = (moving: DepartmentDto, parent: DepartmentDto | null) =>
    canMove(moving) && (parent ? !parent.path.startsWith(moving.path) : companyWide);
  const invalidate = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: departmentsKey }),
      cache.invalidateQueries({ queryKey: ['admin', 'users'] }),
    ]);
  };
  const move = useMutation({
    mutationFn: ({ id, input }: { id: string; input: MoveDepartment }) => moveDepartment(id, input),
    onSuccess: async (item) => {
      expandParent(item.parentId);
      setSelectedId(item.id);
      await invalidate();
      setNotice('部门位置已更新');
      setEditing(undefined);
    },
    onError: async (failure) => {
      if (apiError(failure)?.code === 'CONFLICT') await invalidate();
    },
  });
  const save = useMutation({
    mutationFn: async (values: Fields) => {
      if (editing?.mode === 'create')
        return createDepartment({ ...values, parentId: editing.parent?.id ?? null });
      if (editing?.mode === 'update') {
        const input = { code: values.code, name: values.name, enabled: values.enabled };
        return updateDepartment(editing.item.id, {
          ...input,
          leaderId:
            canReadUsers && form.isFieldTouched('leaderId') ? (values.leaderId ?? null) : undefined,
        });
      }
      throw new Error('当前操作无法保存');
    },
    onSuccess: async (item) => {
      expandParent(item.parentId);
      setSelectedId(item.id);
      await invalidate();
      setNotice('部门已保存');
      setEditing(undefined);
    },
    onError: (error) => {
      const details = apiError(error)?.details ?? [];
      for (const entry of details) {
        if (entry.field === 'code' || entry.field === 'name' || entry.field === 'leaderId') {
          form.setFields([{ name: entry.field, errors: [entry.message] }]);
        }
      }
    },
  });
  const remove = useMutation({
    mutationFn: deleteDepartment,
    onSuccess: async () => {
      setSelectedId(undefined);
      await invalidate();
      setNotice('部门已删除');
      setEditing(undefined);
    },
  });
  const saving = move.isPending || save.isPending || remove.isPending;
  const error = save.error ?? move.error ?? remove.error;
  const open = (state: ModalState) => {
    save.reset();
    move.reset();
    remove.reset();
    setNotice(undefined);
    setLeaderSearch('');
    setEditing(state);
  };
  const currentLeader = editing?.mode === 'update' ? editing.item : undefined;
  const leaderOptions = new Map(users.data?.items.map((user) => [user.id, user.displayName]));
  if (currentLeader?.leaderId && currentLeader.leaderName) {
    leaderOptions.set(currentLeader.leaderId, currentLeader.leaderName);
  }

  const onDrop: NonNullable<TreeProps['onDrop']> = (info) => {
    const moving = byId.get(String(info.dragNode.key));
    const target = byId.get(String(info.node.key));
    if (!moving || !target || saving) return;
    const parentId = info.dropToGap ? target.parentId : target.id;
    const parent = parentId ? byId.get(parentId) : null;
    if (parent === undefined || !isTargetAllowed(moving, parent)) return;
    const siblings = items.filter((item) => item.parentId === parentId && item.id !== moving.id);
    // Ant Design 5 Tree includes the target's sibling index in gap dropPosition.
    // https://ant.design/components/tree/ (consulted 2026-12-03)
    const afterTarget = info.dropPosition > Number(info.node.pos.split('-').at(-1));
    const order = info.dropToGap
      ? siblings.findIndex(({ id }) => id === target.id) + Number(afterTarget)
      : siblings.length;
    setNotice(undefined);
    move.mutate({ id: moving.id, input: { parentId, order: Math.max(0, order) } });
  };

  const title =
    editing?.mode === 'create'
      ? '新建部门'
      : editing?.mode === 'update'
        ? '编辑部门'
        : editing?.mode === 'move'
          ? '移动部门'
          : '删除部门';
  const initial =
    editing?.mode === 'create'
      ? { enabled: true }
      : editing?.mode === 'move'
        ? { parentId: editing.item.parentId, position: editing.item.order + 1 }
        : editing?.mode === 'update'
          ? {
              code: editing.item.code,
              name: editing.item.name,
              enabled: editing.item.enabled,
              leaderId: editing.item.leaderId,
            }
          : {};
  const parentChoices =
    editing?.mode === 'move'
      ? items
          .filter((item) => isTargetAllowed(editing.item, item))
          .map((item) => ({ label: '　'.repeat(item.level) + item.name, value: item.id }))
      : [];

  return (
    <PageContainer
      title="组织架构"
      extra={
        canWrite && companyWide ? (
          <Button
            type="primary"
            disabled={saving || !departments.isSuccess}
            onClick={() => open({ mode: 'create', parent: null })}
          >
            新建根部门
          </Button>
        ) : undefined
      }
    >
      {notice && <Alert type="success" showIcon message={notice} style={{ marginBottom: 12 }} />}
      {departments.isError && (
        <Alert
          type="error"
          showIcon
          message={errorMessage(departments.error)}
          action={<Button onClick={() => void departments.refetch()}>重试</Button>}
        />
      )}
      {departments.isPending && <Skeleton active />}
      {departments.isSuccess && (
        <Row gutter={[16, 16]}>
          <Col xs={24} md={11}>
            <Card title="部门树">
              {error && !editing && (
                <Alert
                  type="error"
                  showIcon
                  message={errorMessage(error)}
                  style={{ marginBottom: 12 }}
                />
              )}
              {items.length === 0 ? (
                <Empty description="暂无部门" />
              ) : (
                <Tree
                  blockNode
                  expandedKeys={parentIds.filter((id) => !collapsed.has(id))}
                  treeData={buildTree(items)}
                  selectedKeys={active ? [active.id] : []}
                  draggable={canWrite && !saving}
                  allowDrop={({ dragNode, dropNode, dropPosition }) => {
                    const moving = byId.get(String(dragNode.key));
                    const target = byId.get(String(dropNode.key));
                    if (!moving || !target || moving.id === target.id) return false;
                    const parent =
                      dropPosition === 0
                        ? target
                        : target.parentId
                          ? byId.get(target.parentId)
                          : null;
                    return parent !== undefined && isTargetAllowed(moving, parent);
                  }}
                  onDrop={onDrop}
                  onExpand={(keys) =>
                    setCollapsed(new Set(parentIds.filter((id) => !keys.includes(id))))
                  }
                  onDragEnter={({ expandedKeys }) =>
                    setCollapsed(
                      (previous) =>
                        new Set([...previous].filter((id) => !expandedKeys.includes(id))),
                    )
                  }
                  onSelect={(_, { node }) => setSelectedId(String(node.key))}
                />
              )}
            </Card>
          </Col>
          <Col xs={24} md={13}>
            <Card title={active?.name ?? '部门详情'}>
              {active ? (
                <>
                  <Descriptions
                    column={1}
                    size="small"
                    items={[
                      { key: 'code', label: '编码', children: active.code },
                      {
                        key: 'parent',
                        label: '上级部门',
                        children: active.parentId ? byId.get(active.parentId)?.name : '根部门',
                      },
                      { key: 'leader', label: '负责人', children: active.leaderName ?? '—' },
                      {
                        key: 'status',
                        label: '状态',
                        children: (
                          <Tag color={active.enabled ? 'green' : 'default'}>
                            {active.enabled ? '启用' : '停用'}
                          </Tag>
                        ),
                      },
                    ]}
                  />
                  <Space wrap style={{ marginTop: 16 }}>
                    {canWrite && (
                      <Button
                        disabled={saving}
                        onClick={() => open({ mode: 'create', parent: active })}
                      >
                        新建子部门
                      </Button>
                    )}
                    {canWrite && (
                      <Button
                        disabled={saving}
                        onClick={() => open({ mode: 'update', item: active })}
                      >
                        编辑部门
                      </Button>
                    )}
                    {canMove(active) && (
                      <Button
                        disabled={saving}
                        onClick={() => open({ mode: 'move', item: active })}
                      >
                        移动部门
                      </Button>
                    )}
                    {canDelete && (
                      <Button
                        danger
                        disabled={saving}
                        onClick={() => open({ mode: 'delete', item: active })}
                      >
                        删除部门
                      </Button>
                    )}
                  </Space>
                </>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无部门详情" />
              )}
            </Card>
          </Col>
        </Row>
      )}
      <Modal
        open={!!editing}
        title={title}
        destroyOnHidden
        okText={editing?.mode === 'delete' ? '删除' : '保存'}
        cancelText="取消"
        confirmLoading={saving}
        okButtonProps={{ danger: editing?.mode === 'delete' }}
        onCancel={() => {
          if (!saving) setEditing(undefined);
        }}
        onOk={() => {
          if (editing?.mode === 'delete') remove.mutate(editing.item.id);
          else form.submit();
        }}
      >
        {error && editing && (
          <Alert type="error" showIcon message={errorMessage(error)} style={{ marginBottom: 12 }} />
        )}
        {editing?.mode === 'delete' ? (
          <p>确认删除「{editing.item.name}」？</p>
        ) : (
          editing && (
            <Form<Fields>
              key={editing.mode}
              form={form}
              initialValues={initial}
              preserve={false}
              layout="vertical"
              disabled={saving}
              onFinish={(values) => {
                setNotice(undefined);
                if (editing.mode === 'move')
                  move.mutate({
                    id: editing.item.id,
                    input: { parentId: values.parentId ?? null, order: (values.position ?? 1) - 1 },
                  });
                else save.mutate(values);
              }}
            >
              {editing.mode === 'move' ? (
                <>
                  <Form.Item name="parentId" label="目标上级">
                    <Select
                      options={parentChoices}
                      allowClear={companyWide}
                      placeholder={companyWide ? '留空移动到根层级' : '选择可见的上级部门'}
                    />
                  </Form.Item>
                  <Form.Item
                    name="position"
                    label="同级位置（从 1 开始）"
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={1} precision={0} />
                  </Form.Item>
                </>
              ) : (
                <>
                  {editing.mode === 'create' && <p>上级部门 {editing.parent?.name ?? '根部门'}</p>}
                  <Form.Item name="code" label="部门编码" rules={[{ required: true }]}>
                    <Input maxLength={64} />
                  </Form.Item>
                  <Form.Item name="name" label="部门名称" rules={[{ required: true }]}>
                    <Input maxLength={128} />
                  </Form.Item>
                  {canReadUsers && (
                    <Form.Item name="leaderId" label="负责人">
                      <Select
                        allowClear
                        showSearch
                        filterOption={false}
                        onSearch={setLeaderSearch}
                        loading={users.isFetching}
                        options={[...leaderOptions].map(([value, label]) => ({ value, label }))}
                        notFoundContent={users.isError ? '负责人列表加载失败' : '没有匹配的用户'}
                      />
                    </Form.Item>
                  )}
                  <Form.Item name="enabled" label="启用部门" valuePropName="checked">
                    <Switch />
                  </Form.Item>
                </>
              )}
            </Form>
          )
        )}
      </Modal>
    </PageContainer>
  );
}
