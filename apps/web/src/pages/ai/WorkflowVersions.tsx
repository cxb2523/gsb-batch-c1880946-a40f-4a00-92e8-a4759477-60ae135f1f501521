import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { idSchema } from '@video/contracts';
import { Alert, Button, List, Space, Tag, Typography } from 'antd';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { aiApi } from '../../api/modules/ai.js';
import { usePermission } from '../../auth/session.js';

export function WorkflowVersions() {
  const id = idSchema.safeParse(useParams().id).data ?? '';
  const [compare, setCompare] = useState<number>();
  const cache = useQueryClient();
  const edit = usePermission('ai_workflow:edit');
  const workflow = useQuery({
    queryKey: ['ai-workflow', id],
    queryFn: () => aiApi.workflow(id),
    enabled: !!id,
  });
  const history = useQuery({
    queryKey: ['ai-revisions', id],
    queryFn: () => aiApi.revisions(id),
    enabled: !!id,
  });
  const rollback = useMutation({
    mutationFn: (target: number) => {
      if (!workflow.data) throw new Error('工作流尚未加载');
      return aiApi.rollback(id, workflow.data.version, target);
    },
    onSuccess: (row) => {
      cache.setQueryData(['ai-workflow', id], row);
      void cache.invalidateQueries({ queryKey: ['ai-revisions', id] });
      void cache.invalidateQueries({ queryKey: ['ai-workflows'] });
    },
  });
  const error = workflow.error ?? history.error ?? rollback.error;
  if (!id) return <Alert type="error" message="工作流不存在" />;
  const chosen = history.data?.find((row) => row.version === compare);
  return (
    <section>
      <Link to={`/ai/workflows/${id}`}>返回工作流</Link>
      <Typography.Title level={2}>工作流版本历史</Typography.Title>
      {error && <Alert type="error" message={errorMessage(error)} />}
      <List
        loading={history.isPending}
        dataSource={history.data ?? []}
        renderItem={(row) => (
          <List.Item key={row.id}>
            <Space wrap>
              <Tag>v{row.version}</Tag>
              <span>{new Date(row.createdAt).toLocaleString()}</span>
              {row.note && <span>{row.note}</span>}
              <Button onClick={() => setCompare(row.version)}>比较当前版本</Button>
              {edit && workflow.data && workflow.data.version !== row.version && (
                <Button
                  loading={rollback.isPending}
                  onClick={() => {
                    if (window.confirm(`用 v${row.version} 的图创建新修订？`))
                      rollback.mutate(row.version);
                  }}
                >
                  回滚
                </Button>
              )}
            </Space>
          </List.Item>
        )}
      />
      {chosen && workflow.data && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <section>
            <h3>v{chosen.version}</h3>
            <pre style={{ whiteSpace: 'pre-wrap' }}>
              {JSON.stringify(chosen.graphJson, null, 2)}
            </pre>
          </section>
          <section>
            <h3>当前 v{workflow.data.version}</h3>
            <pre style={{ whiteSpace: 'pre-wrap' }}>
              {JSON.stringify(workflow.data.graphJson, null, 2)}
            </pre>
          </section>
        </div>
      )}
    </section>
  );
}
