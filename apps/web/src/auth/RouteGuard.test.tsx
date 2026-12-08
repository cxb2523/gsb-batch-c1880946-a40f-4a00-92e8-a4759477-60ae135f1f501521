import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { PermissionCode, SessionDto } from '@video/contracts';
import { App } from 'antd';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';

const projectId = '926fa627-e718-47eb-9bc6-d7da2d1d3c38';
const refreshUrl = '*/api/v1/auth/refresh';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => server.close());

function sessionWith(permissions: PermissionCode[], roles: string[] = ['admin']): SessionDto {
  return {
    accessToken: 'test-access-token',
    user: {
      id: '3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1c',
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
      username: 'tester',
      email: 'tester@example.com',
      displayName: '测试用户',
      departmentId: '3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1d',
      status: 'ACTIVE',
      lastLoginAt: null,
      roles,
      permissions,
    },
  };
}

/**
 * 拿到一份**全新的**认证模块实例。
 *
 * `session.ts` 用模块级变量存会话，初始值是 `undefined`（=「尚未检查登录状态」），
 * `clearSession()` 之后是 `null`（=「已确认未登录」）。这两者在守卫里走的是**不同分支**，
 * 所以要测「尚未检查」必须拿到模块刚加载时的状态——用 `vi.resetModules()` +
 * 动态 import 重新加载模块图，RouteGuard 与 session 会共享同一份新实例。
 */
async function freshAuth() {
  vi.resetModules();
  const session = await import('./session.js');
  const guard = await import('./RouteGuard.js');
  return { session, RouteGuard: guard.RouteGuard };
}

function renderRoutes(routes: Parameters<typeof createMemoryRouter>[0], initialEntry: string) {
  const router = createMemoryRouter(routes, { initialEntries: [initialEntry] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <App>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </App>,
  );
  return router;
}

function guardedRoutes(RouteGuard: typeof import('./RouteGuard.js').RouteGuard) {
  return [
    {
      path: '/',
      element: (
        <RouteGuard>
          <Outlet />
        </RouteGuard>
      ),
      children: [
        {
          path: 'projects/:id',
          element: (
            <RouteGuard permission="project:read">
              <div>项目详情</div>
            </RouteGuard>
          ),
        },
      ],
    },
    { path: '/login', element: <div>登录页</div> },
  ];
}

/**
 * 权限路由守卫回归（React Router 6.30.6 → 7.18.7）。
 *
 * 判据是**行为**：未登录访问受保护路由要跳到 `/login?redirect=<原路径>`；
 * 已登录且有权限直接渲染；已登录但缺权限渲染 403 而不是跳转。
 */
it('未登录访问受保护路由时跳转到 /login 并带上 redirect 参数', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json(
        {
          success: false,
          error: { code: 'UNAUTHENTICATED', message: '未登录', requestId: 't' },
        },
        { status: 401 },
      ),
    ),
  );
  const { RouteGuard } = await freshAuth();

  const router = renderRoutes(guardedRoutes(RouteGuard), `/projects/${projectId}`);

  await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  const redirect = new URLSearchParams(router.state.location.search).get('redirect');
  expect(redirect).toBe(`/projects/${projectId}`);
  expect(screen.getByText('登录页')).toBeInTheDocument();
});

it('已登录且有权限时直接渲染受保护内容，不跳转', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json({
        success: true,
        data: sessionWith(['project:read']),
        meta: { requestId: 't' },
      }),
    ),
  );
  const { session, RouteGuard } = await freshAuth();
  await session.restoreSession();

  const router = renderRoutes(guardedRoutes(RouteGuard), `/projects/${projectId}`);

  expect(await screen.findByText('项目详情')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/projects/${projectId}`);
});

it('已登录但缺少权限时渲染 403，且不跳转', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json({
        success: true,
        data: sessionWith(['asset:read']),
        meta: { requestId: 't' },
      }),
    ),
  );
  const { session, RouteGuard } = await freshAuth();
  await session.restoreSession();

  const router = renderRoutes(guardedRoutes(RouteGuard), `/projects/${projectId}`);

  expect(await screen.findByText('403')).toBeInTheDocument();
  expect(screen.getByText('你的账号没有访问此页面的权限')).toBeInTheDocument();
  // 缺权限是「拒绝访问」，不是「未登录」——不能跳去登录页
  expect(router.state.location.pathname).toBe(`/projects/${projectId}`);
});

it('会话状态尚未确定时显示加载态，且不提前渲染受保护内容', async () => {
  let release: (() => void) | undefined;
  server.use(
    http.post(refreshUrl, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return HttpResponse.json({
        success: true,
        data: sessionWith(['project:read']),
        meta: { requestId: 't' },
      });
    }),
  );
  const { RouteGuard } = await freshAuth();

  renderRoutes(guardedRoutes(RouteGuard), `/projects/${projectId}`);

  expect(screen.getByLabelText('正在检查登录状态')).toBeInTheDocument();
  expect(screen.queryByText('项目详情')).not.toBeInTheDocument();
  release?.();
});
