import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReviewCommentDto, idSchema } from '@video/contracts';
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { getVersion } from '../../api/modules/editor.js';
import {
  addComment,
  getComments,
  listTemplates,
  resolveComment,
  stageChecks,
  submitApproval,
} from '../../api/modules/review.js';
import { useSafeNavigate } from '../../auth/navigation.js';
import { useSession } from '../../auth/session.js';
import { ReviewPlayer } from './ReviewPlayer.js';

const commentStatus = { OPEN: '待处理', RESOLVED: '已解决', REJECTED: '已关闭' };
export function formatTimecode(ms: number) {
  const hours = Math.floor(ms / 3600000);
  const mins = Math.floor(ms / 60000) % 60;
  const secs = Math.floor(ms / 1000) % 60;
  return (
    [hours, mins, secs].map((n) => String(n).padStart(2, '0')).join(':') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}

export function ReviewPage() {
  const { id, vid } = useParams();
  const project = idSchema.safeParse(id).data;
  const version = idSchema.safeParse(vid).data;
  if (!project || !version) return <Alert type="error" message="版本不存在" />;
  return <ReviewScreen key={version} id={version} projectId={project} />;
}

function ReviewScreen({ id, projectId }: { id: string; projectId: string }) {
  const navigate = useSafeNavigate();
  const cache = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const permissions = useSession()?.user.permissions;
  const canSubmit = !!permissions?.includes('approval:submit');
  const canCheck = !!permissions?.includes('stage:advance');
  const canCreate = !!permissions?.includes('comment:create');
  const canClose = !!permissions?.includes('comment:resolve');
  const canReply = canClose || !!permissions?.includes('comment:reply');
  const [draft, setDraft] = useState<{ timecodeMs: number | null } | null>(null);
  const [active, setActive] = useState<ReviewCommentDto | null>(null);
  const [body, setBody] = useState('');
  const [reply, setReply] = useState('');
  const [template, setTemplate] = useState<string>();
  const version = useQuery({ queryKey: ['review-version', id], queryFn: () => getVersion(id) });
  const editable =
    version.data?.productionStage === 'INTERNAL_REVIEW' && version.data.status === 'IN_PROGRESS';
  const belongs = version.data?.projectId === projectId;
  const comments = useQuery({
    queryKey: ['review-comments', id],
    queryFn: () => getComments(id),
    enabled: belongs,
    refetchInterval: ({ state }) =>
      state.data?.some(({ frameStatus }) => frameStatus === 'QUEUED' || frameStatus === 'RUNNING')
        ? 1200
        : false,
  });
  const checks = useQuery({
    queryKey: ['stage-checks', id, false],
    queryFn: () => stageChecks(id, false),
    enabled: belongs && editable && canCheck,
  });
  const templates = useQuery({
    queryKey: ['approval-templates'],
    queryFn: listTemplates,
    enabled: belongs && editable && canSubmit,
  });
  const refreshComments = () => {
    void cache.invalidateQueries({ queryKey: ['review-comments', id] });
    void cache.invalidateQueries({ queryKey: ['stage-checks', id] });
  };
  const create = useMutation({
    mutationFn: () => addComment(id, { timecodeMs: draft?.timecodeMs ?? null, body }),
    onSuccess: () => {
      setDraft(null);
      setBody('');
      refreshComments();
    },
  });
  const resolve = useMutation({
    mutationFn: (action: 'RESOLVED' | 'REJECTED') => {
      if (!active) throw new Error('未选中批注');
      return resolveComment(active.id, { action, reply });
    },
    onSuccess: () => {
      setActive(null);
      setReply('');
      refreshComments();
    },
  });
  const submit = useMutation({
    mutationFn: (templateId: string) => submitApproval(id, templateId),
    onSuccess: async (instance) => {
      void cache.invalidateQueries({ queryKey: ['versions', projectId] });
      void cache.invalidateQueries({ queryKey: ['review-version', id] });
      await navigate(`/projects/${projectId}/versions/${id}/approval?instance=${instance.id}`);
    },
  });
  const error = version.error ?? comments.error ?? checks.error ?? templates.error ?? submit.error;
  if (version.data && !belongs) return <Alert type="error" message="版本不存在" />;

  function seek(ms: number) {
    const video = player.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.pause();
    video.currentTime = ms / 1000;
  }
  function startComment(timed: boolean) {
    const video = player.current;
    if (timed && (!video || !Number.isFinite(video.duration))) return;
    video?.pause();
    const duration = version.data?.timeline.durationMs ?? 1;
    const timecodeMs =
      timed && video
        ? Math.max(0, Math.min(duration - 1, Math.floor(video.currentTime * 1000)))
        : null;
    setDraft({ timecodeMs });
    setBody('');
    create.reset();
  }

  return (
    <section style={{ display: 'grid', gap: 12 }}>
      <Link to={`/projects/${projectId}/versions`}>返回项目版本</Link>
      <Typography.Title level={2}>内部审片</Typography.Title>
      {version.data && <Typography.Text strong>{version.data.title}</Typography.Text>}
      {error && <Alert type="error" message={errorMessage(error)} />}
      {belongs && <ReviewPlayer id={id} player={player} />}
      {editable && canCreate && (
        <Space wrap>
          <Button type="primary" onClick={() => startComment(true)}>
            添加当前时间码批注
          </Button>
          <Button onClick={() => startComment(false)}>添加整体意见</Button>
        </Space>
      )}
      <Typography.Title level={4}>审片批注</Typography.Title>
      <List
        loading={comments.isLoading}
        dataSource={comments.data ?? []}
        locale={{ emptyText: <Empty description="暂无批注" /> }}
        renderItem={(row) => (
          <List.Item key={row.id}>
            <div style={{ display: 'grid', gap: 6 }}>
              <Space wrap>
                {row.timecodeMs === null ? (
                  <Tag>整体意见</Tag>
                ) : (
                  <Button type="link" onClick={() => seek(row.timecodeMs ?? 0)}>
                    {formatTimecode(row.timecodeMs)}
                  </Button>
                )}
                <Tag>{commentStatus[row.status]}</Tag>
                {row.status === 'OPEN' && editable && canReply && (
                  <Button
                    size="small"
                    onClick={() => {
                      setActive(row);
                      setReply('');
                      resolve.reset();
                    }}
                  >
                    处理批注
                  </Button>
                )}
              </Space>
              <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{row.body}</Typography.Text>
              {row.clipRef && (
                <Typography.Text type="secondary">片段 {row.clipRef}</Typography.Text>
              )}
              {row.reply && <Typography.Paragraph>处理意见：{row.reply}</Typography.Paragraph>}
              {row.frameUrl && (
                <img
                  src={row.frameUrl}
                  alt="批注截帧"
                  loading="lazy"
                  style={{ width: 192, maxWidth: '100%' }}
                />
              )}
              {!row.frameUrl && row.frameStatus && (
                <Typography.Text type="secondary">
                  {row.frameStatus === 'FAILED' || row.frameStatus === 'CANCELED'
                    ? '截帧失败'
                    : '截帧处理中'}
                </Typography.Text>
              )}
            </div>
          </List.Item>
        )}
      />
      {editable && canSubmit && (
        <Form layout="vertical">
          <Form.Item label="审批模板">
            <Select
              aria-label="审批模板"
              value={template}
              onChange={setTemplate}
              options={templates.data
                ?.filter((item) => item.active)
                .map((item) => ({ value: item.id, label: item.name }))}
              placeholder="选择模板"
            />
          </Form.Item>
          {checks.data?.blockers.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
          <Button
            loading={submit.isPending}
            disabled={!template || (canCheck && !checks.data?.canAdvance)}
            type="primary"
            onClick={() => {
              if (template) submit.mutate(template);
            }}
          >
            提交审批
          </Button>
        </Form>
      )}
      <Modal
        title={draft?.timecodeMs == null ? '整体意见' : formatTimecode(draft.timecodeMs)}
        open={!!draft}
        onCancel={() => setDraft(null)}
        onOk={() => create.mutate()}
        okText="保存批注"
        okButtonProps={{ disabled: !body.trim() }}
        confirmLoading={create.isPending}
      >
        {create.error && <Alert type="error" message={errorMessage(create.error)} />}
        <Input.TextArea
          aria-label="批注内容"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={4}
          maxLength={4000}
        />
      </Modal>
      <Modal
        title="处理批注"
        open={!!active}
        onCancel={() => setActive(null)}
        footer={
          <Space>
            <Button onClick={() => setActive(null)}>取消</Button>
            {canClose && (
              <Button
                onClick={() => resolve.mutate('REJECTED')}
                disabled={!reply.trim()}
                loading={resolve.isPending}
              >
                关闭意见
              </Button>
            )}
            <Button
              type="primary"
              onClick={() => resolve.mutate('RESOLVED')}
              disabled={!reply.trim()}
              loading={resolve.isPending}
            >
              标为已解决
            </Button>
          </Space>
        }
      >
        {resolve.error && <Alert type="error" message={errorMessage(resolve.error)} />}
        <Input.TextArea
          aria-label="处理说明"
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          rows={4}
          maxLength={4000}
        />
      </Modal>
    </section>
  );
}
