import { useQuery } from '@tanstack/react-query';
import type { PermissionCode, ProjectDto } from '@video/contracts';
import { Skeleton } from 'antd';
import { Link } from 'react-router';

import { aiApi } from '../api/modules/ai.js';
import { getHealth } from '../api/modules/health.js';
import { listProjects } from '../api/modules/projects.js';
import { useSession } from '../auth/session.js';
import { StudioIcon, type StudioIconName } from '../components/StudioIcon.js';

import '../styles/workspace.css';

const entries: {
  path: string;
  title: string;
  description: string;
  icon: StudioIconName;
  tone: string;
  permission: PermissionCode;
}[] = [
  {
    path: '/projects',
    title: '项目',
    description: '跟进制作进度与剪辑版本',
    icon: 'folder',
    tone: 'violet',
    permission: 'project:read',
  },
  {
    path: '/assets',
    title: '素材库',
    description: '上传、查找与预览素材',
    icon: 'library',
    tone: 'blue',
    permission: 'asset:read',
  },
  {
    path: '/ai/workflows',
    title: 'AI 工作流',
    description: '编排节点与生成视频',
    icon: 'nodes',
    tone: 'rose',
    permission: 'ai_workflow:read',
  },
  {
    path: '/approvals',
    title: '待我审批',
    description: '查看审片与待办任务',
    icon: 'check',
    tone: 'green',
    permission: 'approval:read',
  },
  {
    path: '/masters',
    title: '母版库',
    description: '查看与下载成片母版',
    icon: 'layers',
    tone: 'blue',
    permission: 'master:read',
  },
  {
    path: '/publish',
    title: '发布中心',
    description: '管理发布计划与任务',
    icon: 'send',
    tone: 'violet',
    permission: 'publish:read',
  },
  {
    path: '/ai/queue',
    title: '算力监控',
    description: '跟进生成队列与运行状态',
    icon: 'pulse',
    tone: 'green',
    permission: 'ai_job:read',
  },
];

const statusNames: Record<ProjectDto['status'], string> = {
  PLANNING: '筹备中',
  PRODUCING: '制作中',
  REVIEWING: '审片中',
  APPROVED: '已审批',
  PUBLISHED: '已发布',
  ARCHIVED: '已归档',
};
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const recentFilters = { page: 1, pageSize: 4, sortBy: 'updatedAt', sortOrder: 'desc' } as const;

export function Workspace() {
  const permissions = useSession()?.user.permissions ?? [];
  const canReadAI = permissions.includes('ai_job:read');
  const canReadProjects = permissions.includes('project:read');
  const canReadVersions = permissions.includes('version:read');
  const canSort = permissions.includes('bin:read');
  const shortcuts = entries
    .filter(({ permission }) => permissions.includes(permission))
    .slice(0, 4);
  const queue = useQuery({
    queryKey: ['ai-queue'],
    queryFn: aiApi.queue,
    enabled: canReadAI,
    refetchInterval: 5000,
  });
  const health = useQuery({
    queryKey: ['system', 'health'],
    queryFn: ({ signal }) => getHealth(signal),
    retry: false,
  });
  const projects = useQuery({
    queryKey: ['projects', recentFilters],
    queryFn: () => listProjects(recentFilters),
    enabled: canReadProjects,
  });

  function projectPath(id: string) {
    if (canReadVersions) return '/projects/' + id + '/versions';
    if (canSort) return '/projects/' + id + '/sort';
    return '/projects';
  }

  return (
    <div className="workspace">
      <section className="workspace-hero" aria-labelledby="workspace-title">
        <div className="studio-scene" aria-hidden="true" />
        <div className="studio-light" aria-hidden="true" />
        <div className="workspace-hero-copy">
          <h1 id="workspace-title">制作工作台</h1>
          <p>跟进项目进度，整理素材，开始下一次制作。</p>
          {shortcuts[0] && (
            <Link className="workspace-hero-action" to={shortcuts[0].path}>
              打开{shortcuts[0].title}
              <StudioIcon name="arrow" size={18} />
            </Link>
          )}
        </div>
      </section>

      {shortcuts.length > 0 && (
        <section className="workspace-shortcuts" aria-labelledby="workspace-shortcuts">
          <h2 id="workspace-shortcuts">快捷入口</h2>
          <div className="workspace-shortcut-grid">
            {shortcuts.map(({ path, title, description, icon, tone }) => (
              <Link key={path} to={path} className="workspace-shortcut">
                <span className="workspace-icon" data-tone={tone}>
                  <StudioIcon name={icon} size={22} />
                </span>
                <StudioIcon name="arrow" size={17} />
                <strong>{title}</strong>
                <span>{description}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="workspace-board" data-projects={canReadProjects}>
        {canReadProjects && (
          <section className="workspace-panel">
            <header className="workspace-panel-heading">
              <h2>最近更新的项目</h2>
              <Link to="/projects">
                所有项目 <StudioIcon name="chevron" size={15} />
              </Link>
            </header>
            {projects.isPending ? (
              <Skeleton active paragraph={{ rows: 2 }} title={false} />
            ) : projects.isError ? (
              <p className="workspace-note">
                暂时无法读取项目{' '}
                <button onClick={() => void projects.refetch()} type="button">
                  重试
                </button>
              </p>
            ) : projects.data.items.length ? (
              <ul className="workspace-project-list">
                {projects.data.items.map((project) => (
                  <li key={project.id}>
                    <Link to={projectPath(project.id)} className="workspace-project">
                      <span className="workspace-icon" data-tone="violet">
                        <StudioIcon name="film" size={18} />
                      </span>
                      <span className="workspace-project-copy">
                        <strong>{project.name}</strong>
                        <small>{project.code}</small>
                      </span>
                      <span className="workspace-project-status" data-status={project.status}>
                        {statusNames[project.status]}
                      </span>
                      <time dateTime={project.updatedAt}>
                        {dateLabel.format(new Date(project.updatedAt))}
                      </time>
                      <StudioIcon name="chevron" size={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="workspace-note">暂无项目。可在项目页开始新的制作。</p>
            )}
          </section>
        )}

        <section className="workspace-panel">
          <header className="workspace-panel-heading">
            <h2>运行状态</h2>
          </header>
          <div className="workspace-health">
            <span className="workspace-icon" data-tone="green">
              <StudioIcon name="pulse" size={19} />
            </span>
            <span>API 连接</span>
            <span className="workspace-health-status" data-state={health.status} role="status">
              {health.isSuccess ? '已连接' : health.isError ? '连接失败' : '检查中'}
            </span>
            {health.isError && (
              <button
                disabled={health.isFetching}
                onClick={() => void health.refetch()}
                type="button"
              >
                重试
              </button>
            )}
          </div>
          {canReadAI && (
            <div className="workspace-queue">
              <header>
                <h3>AI 生成队列</h3>
                <Link to="/ai/queue" aria-label="查看算力监控">
                  <StudioIcon name="arrow" size={17} />
                </Link>
              </header>
              {queue.isPending ? (
                <Skeleton active paragraph={false} />
              ) : queue.isError ? (
                <p className="workspace-note">
                  暂时无法读取队列{' '}
                  <button onClick={() => void queue.refetch()} type="button">
                    重试
                  </button>
                </p>
              ) : (
                <>
                  <dl>
                    <div>
                      <dt>待调度</dt>
                      <dd>{queue.data.queued}</dd>
                    </div>
                    <div>
                      <dt>运行中</dt>
                      <dd>{queue.data.running}</dd>
                    </div>
                  </dl>
                  {queue.data.position && (
                    <p className="workspace-note">我的任务排在第 {queue.data.position} 位</p>
                  )}
                  {queue.data.warning && <p className="workspace-note">当前排队较多</p>}
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
