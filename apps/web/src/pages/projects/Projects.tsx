import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { projectTypeSchema } from '@video/contracts';
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Pagination,
  Select,
  Space,
  Spin,
  Typography,
} from 'antd';
import { useState } from 'react';
import { Link } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { createProject, listProjects } from '../../api/modules/projects.js';
import { useSafeNavigate } from '../../auth/navigation.js';
import { useSession } from '../../auth/session.js';

const names = ['品牌片', '活动', '产品', '社媒', '培训', '其他'];
const types = projectTypeSchema.options.map((value, index) => ({ value, label: names[index] }));
type CreateFields = Pick<Parameters<typeof createProject>[0], 'name' | 'type'>;

export function Projects() {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useSafeNavigate();
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<CreateFields>();
  const canSort = session?.user.permissions.includes('bin:read');
  const canEdit = session?.user.permissions.includes('version:read');
  const query = useQuery({
    queryKey: ['projects', page, keyword],
    queryFn: () => listProjects({ page, pageSize: 20, keyword: keyword || undefined }),
  });
  const creation = useMutation({
    mutationFn: (values: CreateFields) => {
      if (!session) throw new Error('请先登录');
      return createProject({
        ...values,
        ownerId: session.user.id,
        departmentId: session.user.departmentId,
      });
    },
    onSuccess: async (project) => {
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (canSort) await navigate(`/projects/${project.id}/sort`);
    },
    onError: (failure) => {
      void message.error(errorMessage(failure));
    },
  });

  return (
    <section aria-label="项目">
      <Typography.Title level={2}>项目</Typography.Title>
      <Space wrap style={{ marginBottom: 16 }}>
        <Input.Search
          aria-label="搜索项目"
          placeholder="搜索项目名称或编号"
          allowClear
          onSearch={(value) => {
            setKeyword(value.trim());
            setPage(1);
          }}
        />
        {session?.user.permissions.includes('project:create') && (
          <Button
            type="primary"
            onClick={() => {
              form.resetFields();
              setOpen(true);
            }}
          >
            新建项目
          </Button>
        )}
      </Space>
      {query.isPending ? (
        <Spin aria-label="正在加载项目" />
      ) : query.isError ? (
        <Alert
          type="error"
          message={errorMessage(query.error)}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      ) : query.data.items.length ? (
        <>
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {query.data.items.map((project) => (
              <li key={project.id} style={{ padding: '12px 0', borderBottom: '1px solid #f0f0f0' }}>
                <Space wrap>
                  <Typography.Text strong>{project.name}</Typography.Text>
                  <Typography.Text type="secondary">{project.code}</Typography.Text>
                  {canSort && (
                    <Link to={`/projects/${project.id}/sort`} aria-label={`分拣 ${project.name}`}>
                      进入分拣
                    </Link>
                  )}
                  {canEdit && <Link to={`/projects/${project.id}/versions`}>剪辑版本</Link>}
                </Space>
              </li>
            ))}
          </ul>
          <Pagination
            current={page}
            pageSize={20}
            total={query.data.total}
            onChange={setPage}
            showSizeChanger={false}
          />
        </>
      ) : (
        <Empty description="暂无匹配的项目" />
      )}
      <Modal
        title="新建项目"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={creation.isPending}
        okText="创建"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'OTHER' }}
          onFinish={(fields) => creation.mutate(fields)}
        >
          <Form.Item
            name="name"
            label="项目名称"
            rules={[{ required: true, whitespace: true, max: 255 }]}
          >
            <Input maxLength={255} />
          </Form.Item>
          <Form.Item name="type" label="项目类型" rules={[{ required: true }]}>
            <Select options={types} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
