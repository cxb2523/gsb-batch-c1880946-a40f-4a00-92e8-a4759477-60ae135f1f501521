import { PageContainer } from '@ant-design/pro-components';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PermissionCode, type UserWithRoles } from '@video/contracts';
import {
  Alert,
  Button,
  Input,
  Modal,
  Select,
  Space,
  Table,
  type TableColumnsType,
  Tag,
} from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { assignDepartment, assignRoles, listUsers, roleChoices } from '../../api/modules/admin.js';
import { listDepartments } from '../../api/modules/departments.js';
import { restoreSession, usePermission, useSession } from '../../auth/session.js';

const statuses = { ACTIVE: '正常', DISABLED: '已停用', LOCKED: '已锁定' } as const;

export function Users() {
  const canEdit = usePermission(PermissionCode['user:write']);
  const canReadRoles = usePermission(PermissionCode['role:read']);
  const canReadDepartments = usePermission(PermissionCode['department:read']);
  const canWriteDepartments = usePermission(PermissionCode['department:write']);
  const canAssignDepartment = canEdit && canReadDepartments && canWriteDepartments;
  const session = useSession();
  const [query, setQuery] = useState({ page: 1, pageSize: 20, keyword: '' });
  const [editing, setEditing] = useState<UserWithRoles>();
  const [selected, setSelected] = useState<string[]>([]);
  const [departmentEditing, setDepartmentEditing] = useState<UserWithRoles>();
  const [departmentId, setDepartmentId] = useState<string>();
  const cache = useQueryClient();
  const rows = useQuery({
    queryKey: ['admin', 'users', query],
    queryFn: () => listUsers(query.page, query.pageSize, query.keyword),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const choices = useQuery({
    queryKey: ['admin', 'role-options'],
    queryFn: roleChoices,
    enabled: !!editing && canEdit && canReadRoles,
    retry: false,
  });
  const change = useMutation({
    mutationFn: ({ id, roleIds }: { id: string; roleIds: string[] }) => assignRoles(id, roleIds),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['admin', 'users'] });
      setEditing(undefined);
    },
  });
  const departments = useQuery({
    queryKey: ['admin', 'departments'],
    queryFn: listDepartments,
    enabled: canReadDepartments,
    retry: false,
  });
  const departmentChange = useMutation({
    mutationFn: ({ id, target }: { id: string; target: string }) => assignDepartment(id, target),
    onSuccess: async (user) => {
      if (user.id === session?.user.id) await restoreSession();
      await cache.invalidateQueries({ queryKey: ['admin', 'users'] });
      setDepartmentEditing(undefined);
    },
  });

  const columns: TableColumnsType<UserWithRoles> = [
    { title: '账号', dataIndex: 'username', ellipsis: true },
    { title: '姓名', dataIndex: 'displayName', ellipsis: true },
    {
      title: '状态',
      render: (_, user) => (
        <Tag
          color={user.status === 'ACTIVE' ? 'green' : user.status === 'LOCKED' ? 'gold' : 'default'}
        >
          {statuses[user.status]}
        </Tag>
      ),
    },
    {
      title: '角色',
      render: (_, user) => (
        <Space size={[0, 4]} wrap>
          {user.roles.map((role) => (
            <Tag key={role}>{role}</Tag>
          ))}
        </Space>
      ),
    },
  ];
  if (canReadDepartments)
    columns.splice(2, 0, {
      title: '部门',
      ellipsis: true,
      render: (_, user) =>
        departments.data?.find((item) => item.id === user.departmentId)?.name ?? '—',
    });
  if ((canEdit && canReadRoles) || canAssignDepartment)
    columns.push({
      title: '操作',
      render: (_, user) => (
        <Space wrap>
          {canEdit && canReadRoles && (
            <Button
              type="link"
              onClick={() => {
                change.reset();
                setSelected(user.roleIds);
                setEditing(user);
              }}
            >
              分配角色
            </Button>
          )}
          {canAssignDepartment && (
            <Button
              type="link"
              onClick={() => {
                departmentChange.reset();
                setDepartmentId(user.departmentId);
                setDepartmentEditing(user);
              }}
            >
              分配部门
            </Button>
          )}
        </Space>
      ),
    });

  return (
    <PageContainer
      title="用户管理"
      extra={canEdit ? <Button disabled>新增用户 · 即将支持</Button> : undefined}
    >
      <Table<UserWithRoles>
        rowKey="id"
        columns={columns}
        dataSource={rows.data?.items ?? []}
        loading={rows.isFetching}
        scroll={{ x: 640 }}
        locale={{ emptyText: rows.isError ? '加载失败' : '没有符合条件的用户' }}
        title={() => (
          <Input.Search
            aria-label="搜索账号或姓名"
            placeholder="搜索账号或姓名"
            allowClear
            style={{ maxWidth: 320 }}
            onSearch={(keyword) => setQuery({ ...query, keyword, page: 1 })}
          />
        )}
        pagination={{
          current: query.page,
          pageSize: query.pageSize,
          total: rows.data?.total ?? 0,
          showSizeChanger: true,
          showTotal: (total) => `共 ${total} 人`,
          onChange: (page, pageSize) =>
            setQuery({ ...query, page: pageSize === query.pageSize ? page : 1, pageSize }),
        }}
      />
      {rows.isError && (
        <Alert
          type="error"
          showIcon
          message={errorMessage(rows.error)}
          action={<Button onClick={() => void rows.refetch()}>重试</Button>}
        />
      )}
      <Modal
        open={!!editing}
        title={editing ? '分配角色 · ' + editing.displayName : '分配角色'}
        okText="保存"
        cancelText="取消"
        confirmLoading={change.isPending}
        okButtonProps={{ disabled: !choices.isSuccess || selected.length === 0 }}
        onCancel={() => {
          if (!change.isPending) setEditing(undefined);
        }}
        onOk={() => {
          if (editing) change.mutate({ id: editing.id, roleIds: selected });
        }}
      >
        {choices.isError && (
          <Alert
            type="error"
            message={errorMessage(choices.error)}
            action={<Button onClick={() => void choices.refetch()}>重试</Button>}
          />
        )}
        {change.isError && (
          <Alert type="error" message={errorMessage(change.error)} style={{ marginBottom: 12 }} />
        )}
        <Select
          mode="multiple"
          aria-label="分配角色"
          value={selected}
          onChange={setSelected}
          loading={choices.isFetching}
          disabled={!choices.isSuccess || change.isPending}
          options={choices.data?.map((role) => ({ label: role.name, value: role.id }))}
          style={{ width: '100%' }}
          placeholder="选择至少一个角色"
          optionFilterProp="label"
        />
      </Modal>
      <Modal
        open={!!departmentEditing}
        title={departmentEditing ? '分配部门 · ' + departmentEditing.displayName : '分配部门'}
        okText="保存"
        cancelText="取消"
        confirmLoading={departmentChange.isPending}
        okButtonProps={{
          disabled:
            !departments.isSuccess ||
            departmentId === departmentEditing?.departmentId ||
            !departmentId,
        }}
        onCancel={() => {
          if (!departmentChange.isPending) setDepartmentEditing(undefined);
        }}
        onOk={() => {
          if (departmentEditing && departmentId)
            departmentChange.mutate({ id: departmentEditing.id, target: departmentId });
        }}
      >
        {departments.isError && (
          <Alert
            type="error"
            message={errorMessage(departments.error)}
            action={<Button onClick={() => void departments.refetch()}>重试</Button>}
          />
        )}
        {departmentChange.isError && (
          <Alert
            type="error"
            message={errorMessage(departmentChange.error)}
            style={{ marginBottom: 12 }}
          />
        )}
        <Select
          aria-label="分配部门"
          value={departmentId}
          onChange={setDepartmentId}
          loading={departments.isFetching}
          disabled={!departments.isSuccess || departmentChange.isPending}
          options={departments.data?.map((item) => ({
            label: item.name,
            value: item.id,
            disabled: !item.enabled,
          }))}
          style={{ width: '100%' }}
          placeholder="选择启用的部门"
          showSearch
          optionFilterProp="label"
        />
      </Modal>
    </PageContainer>
  );
}
