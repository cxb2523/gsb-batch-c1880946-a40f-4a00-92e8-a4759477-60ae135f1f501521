import { PageContainer } from '@ant-design/pro-components';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PermissionCode, type RoleDto, permissionCodeSchema } from '@video/contracts';
import { Alert, Button, Input, Modal, Table, type TableColumnsType, Transfer } from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { changePermissions, listPermissions, listRoles } from '../../api/modules/admin.js';
import { usePermission, useSession } from '../../auth/session.js';

export function Roles() {
  const canWrite = usePermission(PermissionCode['role:write']);
  const session = useSession();
  const canEdit = canWrite && !!session?.user.roles.includes('admin');
  const [query, setQuery] = useState({ page: 1, pageSize: 20, keyword: '' });
  const [editing, setEditing] = useState<RoleDto>();
  const [selected, setSelected] = useState<PermissionCode[]>([]);
  const cache = useQueryClient();
  const roles = useQuery({
    queryKey: ['admin', 'roles', query],
    queryFn: () => listRoles(query.page, query.pageSize, query.keyword),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const catalog = useQuery({
    queryKey: ['admin', 'permissions'],
    queryFn: listPermissions,
    enabled: !!editing && canEdit,
    retry: false,
  });
  const save = useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: PermissionCode[] }) =>
      changePermissions(id, permissions),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['admin', 'roles'] });
      setEditing(undefined);
    },
  });

  const columns: TableColumnsType<RoleDto> = [
    { title: '名称', dataIndex: 'name', ellipsis: true },
    { title: '代码', dataIndex: 'code', ellipsis: true },
    { title: '权限数', render: (_, role) => role.permissions.length },
  ];
  if (canEdit)
    columns.push({
      title: '操作',
      render: (_, role) =>
        role.isBuiltin && role.code === 'admin' ? (
          '内置管理员权限'
        ) : (
          <Button
            type="link"
            onClick={() => {
              save.reset();
              setEditing(role);
              setSelected(role.permissions);
            }}
          >
            编辑权限
          </Button>
        ),
    });

  return (
    <PageContainer
      title="角色权限"
      extra={canEdit ? <Button disabled>新增角色 · 即将支持</Button> : undefined}
    >
      <Table<RoleDto>
        rowKey="id"
        columns={columns}
        dataSource={roles.data?.items ?? []}
        loading={roles.isFetching}
        scroll={{ x: 600 }}
        locale={{ emptyText: roles.isError ? '加载失败' : '没有符合条件的角色' }}
        title={() => (
          <Input.Search
            aria-label="搜索角色名称或代码"
            placeholder="搜索角色名称或代码"
            allowClear
            style={{ maxWidth: 320 }}
            onSearch={(keyword) => setQuery({ ...query, keyword, page: 1 })}
          />
        )}
        pagination={{
          current: query.page,
          pageSize: query.pageSize,
          total: roles.data?.total ?? 0,
          showSizeChanger: true,
          showTotal: (total) => `共 ${total} 个角色`,
          onChange: (page, pageSize) =>
            setQuery({ ...query, page: pageSize === query.pageSize ? page : 1, pageSize }),
        }}
      />
      {roles.isError && (
        <Alert
          type="error"
          showIcon
          message={errorMessage(roles.error)}
          action={<Button onClick={() => void roles.refetch()}>重试</Button>}
        />
      )}
      <Modal
        open={!!editing}
        title={editing ? '编辑权限 · ' + editing.name : '编辑权限'}
        width={740}
        okText="保存"
        cancelText="取消"
        confirmLoading={save.isPending}
        okButtonProps={{ disabled: !catalog.isSuccess }}
        onCancel={() => {
          if (!save.isPending) setEditing(undefined);
        }}
        onOk={() => {
          if (editing) save.mutate({ id: editing.id, permissions: selected });
        }}
      >
        {catalog.isFetching && <p role="status">正在加载权限…</p>}
        {catalog.isError && (
          <Alert
            type="error"
            message={errorMessage(catalog.error)}
            action={<Button onClick={() => void catalog.refetch()}>重试</Button>}
          />
        )}
        {save.isError && (
          <Alert type="error" message={errorMessage(save.error)} style={{ marginBottom: 12 }} />
        )}
        {catalog.data && (
          <Transfer
            dataSource={catalog.data.map(({ code }) => ({ key: code, title: code }))}
            titles={['可选权限', '已选权限']}
            render={(item) => item.title}
            showSearch
            disabled={save.isPending}
            targetKeys={selected}
            onChange={(keys) => setSelected(keys.map((key) => permissionCodeSchema.parse(key)))}
            listStyle={{ width: '48%', height: 300 }}
          />
        )}
      </Modal>
    </PageContainer>
  );
}
