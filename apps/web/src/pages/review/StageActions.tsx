import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Stage } from '@video/contracts';
import { Alert, Button, Checkbox, Space } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { getRender } from '../../api/modules/editor.js';
import { advance, renderReviewReference, stageChecks } from '../../api/modules/review.js';
import { stageLabels } from './stage-labels.js';

export function StageActions({
  id,
  projectId,
  stage,
}: {
  id: string;
  projectId: string;
  stage: Stage;
}) {
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [ungraded, setUngraded] = useState(false);
  const [reference, setReference] = useState('');
  const checks = useQuery({
    queryKey: ['stage-checks', id, ungraded],
    queryFn: () => stageChecks(id, ungraded),
    enabled: expanded,
  });
  const render = useMutation({
    mutationFn: () => renderReviewReference(id),
    onSuccess: (job) => setReference(job.id),
  });
  const state = useQuery({
    queryKey: ['review-render', id, reference],
    queryFn: () => getRender(id, reference),
    enabled: !!reference,
    refetchInterval: ({ state }) =>
      state.data?.status === 'SUCCEEDED' || state.data?.status === 'FAILED' ? false : 1200,
  });
  const next = checks.data?.nextStage;
  const pending = state.data?.status === 'QUEUED' || state.data?.status === 'RUNNING';
  const transition = useMutation({
    mutationFn: (target: Stage) => advance(id, target, ungraded),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['versions', projectId] });
      void cache.invalidateQueries({ queryKey: ['stage-checks', id] });
      setExpanded(false);
    },
  });
  const error = checks.error ?? render.error ?? state.error ?? transition.error;
  if (stage === 'INTERNAL_REVIEW')
    return <Link to={`/projects/${projectId}/versions/${id}/review`}>审片与送审</Link>;
  if (stage === 'APPROVING' || stage === 'APPROVED' || stage === 'PUBLISHED') return null;
  return (
    <div>
      <Button size="small" onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起阶段操作' : '推进阶段'}
      </Button>
      {expanded && (
        <div style={{ display: 'grid', gap: 8, marginBlock: 8 }}>
          {stage === 'COLORING' && (
            <Space wrap>
              <Checkbox checked={ungraded} onChange={(event) => setUngraded(event.target.checked)}>
                明确使用未调色预览
              </Checkbox>
              {ungraded && (
                <Button
                  size="small"
                  loading={render.isPending || pending}
                  onClick={() => render.mutate()}
                >
                  生成审片代理
                </Button>
              )}
              {state.data && (
                <span>
                  {state.data.status === 'SUCCEEDED'
                    ? '代理已生成，刷新校验以继续'
                    : (state.data.errorMessage ?? `渲染 ${state.data.progress}%`)}
                </span>
              )}
            </Space>
          )}
          {error && <Alert type="error" message={errorMessage(error)} />}
          {checks.data?.blockers.map((reason) => (
            <div key={reason}>{reason}</div>
          ))}
          <Space>
            <Button size="small" loading={checks.isFetching} onClick={() => void checks.refetch()}>
              刷新校验
            </Button>
            {next && (
              <Button
                size="small"
                type="primary"
                disabled={!checks.data?.canAdvance}
                loading={transition.isPending}
                onClick={() => transition.mutate(next)}
              >
                进入{stageLabels[next]}
              </Button>
            )}
          </Space>
        </div>
      )}
    </div>
  );
}
