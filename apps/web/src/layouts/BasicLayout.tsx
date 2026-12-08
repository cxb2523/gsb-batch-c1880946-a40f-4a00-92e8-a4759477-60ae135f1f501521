import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PermissionCode } from '@video/contracts';
import { App } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';

import { errorMessage } from '../api/errors.js';
import { signOut, useSession } from '../auth/session.js';
import { StudioBrand, StudioIcon, type StudioIconName } from '../components/StudioIcon.js';

import '../styles/studio-layout.css';

type MenuItem = {
  path: string;
  title: string;
  icon: StudioIconName;
  permission?: PermissionCode;
  aiOperator?: boolean;
};

const groups: { label: string; items: MenuItem[] }[] = [
  {
    label: '制作',
    items: [
      { path: '/', title: '工作台', icon: 'home' },
      { path: '/projects', title: '项目', icon: 'folder', permission: 'project:read' },
      { path: '/assets', title: '素材库', icon: 'library', permission: 'asset:read' },
      { path: '/approvals', title: '待我审批', icon: 'check', permission: 'approval:read' },
      { path: '/masters', title: '母版库', icon: 'layers', permission: 'master:read' },
      { path: '/publish', title: '发布中心', icon: 'send', permission: 'publish:read' },
    ],
  },
  {
    label: 'AI 制作',
    items: [
      { path: '/ai/workflows', title: 'AI 工作流', icon: 'nodes', permission: 'ai_workflow:read' },
      { path: '/ai/jobs', title: 'AI 生成任务', icon: 'jobs', permission: 'ai_job:read' },
      { path: '/ai/queue', title: 'AI 算力监控', icon: 'pulse', permission: 'ai_job:read' },
      {
        path: '/ai/providers',
        title: 'AI 引擎配置',
        icon: 'server',
        permission: 'ai_provider:read',
      },
      {
        path: '/ai/models',
        title: 'AI 模型登记',
        icon: 'box',
        permission: 'ai_model:read',
        aiOperator: true,
      },
    ],
  },
  {
    label: '管理',
    items: [
      {
        path: '/admin/approval-templates',
        title: '审批模板',
        icon: 'check',
        permission: 'approval:template_write',
      },
      {
        path: '/admin/departments',
        title: '组织架构',
        icon: 'tree',
        permission: 'department:read',
      },
      { path: '/admin/users', title: '用户管理', icon: 'users', permission: 'user:read' },
      { path: '/admin/roles', title: '角色权限', icon: 'shield', permission: 'role:read' },
    ],
  },
];

function SessionActions() {
  const user = useSession()?.user;
  const [pending, setPending] = useState(false);
  const { message } = App.useApp();
  const name = user?.displayName ?? user?.username ?? '用户';

  async function logout() {
    setPending(true);
    try {
      await signOut();
    } catch (error) {
      void message.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="studio-session">
      <span className="studio-avatar" aria-hidden="true">
        {name.slice(0, 1)}
      </span>
      <span className="studio-session-name" title={name}>
        {name}
      </span>
      <button
        type="button"
        className="studio-sign-out"
        aria-label="退出登录"
        title="退出登录"
        disabled={pending}
        onClick={() => void logout()}
      >
        <StudioIcon name="logout" size={17} />
      </button>
    </div>
  );
}

export function BasicLayout() {
  const { pathname } = useLocation();
  const session = useSession();
  const [queryClient] = useState(() => new QueryClient());
  const [menuOpen, setMenuOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const closeMenu = useRef<HTMLButtonElement>(null);
  const visibleGroups = groups.map(({ label, items }) => ({
    label,
    items: items.filter(
      ({ permission, aiOperator }) =>
        (!permission || session?.user.permissions.includes(permission)) &&
        (!aiOperator ||
          session?.user.roles.some((role) => role === 'admin' || role === 'publisher')),
    ),
  }));
  const matches = ({ path }: MenuItem) =>
    pathname === path || (path !== '/' && pathname.startsWith(path + '/'));
  const current = groups.find(({ items }) => items.some(matches));
  const currentTitle = current?.items.find(matches)?.title ?? '工作台';

  useEffect(() => {
    if (!menuOpen) return;
    closeMenu.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  return (
    <App>
      <QueryClientProvider client={queryClient}>
        <div className="studio-shell" data-menu-open={menuOpen}>
          <aside id="studio-sidebar" className="studio-sidebar">
            <div className="studio-brand-row">
              <Link to="/" className="studio-brand" onClick={() => setMenuOpen(false)}>
                <StudioBrand />
              </Link>
              <button
                ref={closeMenu}
                className="studio-close-menu"
                type="button"
                aria-label="关闭导航"
                onClick={() => {
                  setMenuOpen(false);
                  toggle.current?.focus();
                }}
              >
                <StudioIcon name="close" />
              </button>
            </div>
            <nav className="studio-navigation" aria-label="主导航">
              {visibleGroups
                .filter(({ items }) => items.length > 0)
                .map(({ label, items }) => (
                  <section className="studio-nav-group" key={label}>
                    <h2>{label}</h2>
                    {items.map(({ path, title, icon }) => (
                      <NavLink
                        key={path}
                        to={path}
                        end={path === '/'}
                        className={({ isActive }) =>
                          'studio-nav-link' + (isActive ? ' is-active' : '')
                        }
                        onClick={() => setMenuOpen(false)}
                      >
                        <StudioIcon name={icon} size={18} />
                        <span>{title}</span>
                      </NavLink>
                    ))}
                  </section>
                ))}
            </nav>
          </aside>
          {menuOpen && (
            <button
              className="studio-menu-backdrop"
              type="button"
              tabIndex={-1}
              aria-label="关闭导航遮罩"
              onClick={() => {
                setMenuOpen(false);
                toggle.current?.focus();
              }}
            />
          )}
          <div className="studio-main">
            <header className="studio-header">
              <div className="studio-page-location">
                <button
                  ref={toggle}
                  className="studio-open-menu"
                  type="button"
                  aria-label="打开导航"
                  aria-controls="studio-sidebar"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen(true)}
                >
                  <StudioIcon name="menu" />
                </button>
                {current && (
                  <>
                    <span>{current.label}</span>
                    <StudioIcon name="chevron" size={13} />
                  </>
                )}
                <strong>{currentTitle}</strong>
              </div>
              <SessionActions />
            </header>
            <main className="studio-content" id="studio-content">
              <Outlet />
            </main>
          </div>
        </div>
      </QueryClientProvider>
    </App>
  );
}
