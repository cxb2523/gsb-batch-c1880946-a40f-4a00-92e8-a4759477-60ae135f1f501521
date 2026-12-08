import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createVersionSchema, idSchema } from '@video/contracts';
import { Alert, App, Button, Empty, Form, Input, Modal, Space, Spin, Tag, Typography } from 'antd';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { addVersion, listVersions } from '../../api/modules/editor.js';
import { useSafeNavigate } from '../../auth/navigation.js';
import { useSession } from '../../auth/session.js';
import { StageActions } from '../review/StageActions.js';
import { stageLabels } from '../review/stage-labels.js';

export function ProjectVersions() {
  const project = idSchema.safeParse(useParams().id);
  const id = project.data ?? '';
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<{ title: string }>();
  const permissions = useSession()?.user.permissions;
  const canCreate = permissions?.includes('version:create');
  const canGrade = permissions?.includes('grade:write');
  const navigate = useSafeNavigate();
  const cache = useQueryClient();
  const { message } = App.useApp();
  const versions = useQuery({
    queryKey: ['versions', id],
    queryFn: () => listVersions(id),
    enabled: project.success,
  });
  const save = useMutation({
    mutationFn: (input: { title: string }) =>
      addVersion(id, createVersionSchema.parse(input).title),
    onSuccess: async (row) => {
      void cache.invalidateQueries({ queryKey: ['versions', id] });
      await navigate(`/projects/${id}/versions/${row.id}`);
    },
    onError: (error) => {
      void message.error(errorMessage(error));
    },
  });
  if (!project.success) return <Alert type="error" message="项目不存在" />;
  return (
    <section aria-label="项目版本">
      <Link to="/projects">返回项目</Link>
      <Typography.Title level={2}>项目版本</Typography.Title>
      {canCreate && (
        <Button
          type="primary"
          onClick={() => {
            setOpen(true);
            form.resetFields();
          }}
        >
          新建剪辑版本
        </Button>
      )}
      {versions.isPending ? (
        <Spin />
      ) : versions.isError ? (
        <Alert type="error" message={errorMessage(versions.error)} />
      ) : versions.data.length ? (
        <ul>
          {versions.data.map((row) => (
            <li key={row.id} style={{ marginBlock: 12 }}>
              <Space wrap>
                <Link to={`/projects/${id}/versions/${row.id}`}>
                  V{row.versionNo} · {row.title}
                </Link>
                <Tag>{stageLabels[row.productionStage]}</Tag>
                {permissions?.includes('master:read') && (
                  <Link to={'/masters?version=' + row.id}>母版</Link>
                )}
                {permissions?.includes('publish:create') &&
                  ['APPROVED', 'PUBLISHED'].includes(row.productionStage) && (
                    <Link to={'/publish?version=' + row.id}>创建发布计划</Link>
                  )}
                {canGrade && <Link to={`/projects/${id}/versions/${row.id}/color`}>调色</Link>}
                {permissions?.includes('comment:read') && row.productionStage !== 'SORTING' && (
                  <Link to={`/projects/${id}/versions/${row.id}/review`}>内部审片</Link>
                )}
                {permissions?.includes('approval:read') && (
                  <Link to={`/projects/${id}/versions/${row.id}/approval`}>审批历史</Link>
                )}
              </Space>
              {permissions?.includes('stage:advance') && (
                <StageActions id={row.id} projectId={id} stage={row.productionStage} />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty description="尚无剪辑版本" />
      )}
      <Modal
        title="新建剪辑版本"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        okText="创建"
      >
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Form.Item
            name="title"
            label="版本标题"
            rules={[{ required: true, whitespace: true, max: 255 }]}
          >
            <Input maxLength={255} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
