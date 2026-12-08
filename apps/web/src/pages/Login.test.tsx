import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { PermissionCode, SessionDto } from '@video/contracts';
import { App } from 'antd';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { RouterProvider, createMemoryRouter } from 'react-router';

const refreshUrl = '*/api/v1/auth/refresh';
const loginUrl = '*/api/v1/auth/login';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function sessionWith(permissions: PermissionCode[] = ['project:read']): SessionDto {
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
      roles: ['admin'],
      permissions,
    },
  };
}

async function freshLogin() {
  vi.resetModules();
  const loginModule = await import('./Login.js');
  const session = await import('../auth/session.js');
  return { Login: loginModule.Login, session };
}

function renderLogin(Login: () => React.ReactElement, initialEntry: string) {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <Login /> },
      { path: '/', element: <div>工作台</div> },
      { path: '/projects/:id', element: <div>项目详情</div> },
    ],
    { initialEntries: [initialEntry] },
  );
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

/**
 * 登录跳转回归（React Router 6.30.6 → 7.18.7）。
 *
 * 判据是**行为**：登录后跳到首页；带 redirect 时跳回原路径；
 * redirect 是站外地址时必须退回首页（防开放重定向）。
 */
it('已登录访问 /login 时跳转到首页', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json({
        success: true,
        data: sessionWith(),
        meta: { requestId: 't' },
      }),
    ),
  );
  const { Login, session } = await freshLogin();
  await session.restoreSession();

  const router = renderLogin(Login, '/login');

  await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  expect(screen.getByText('工作台')).toBeInTheDocument();
});

it('带站内 redirect 时登录后跳回原路径', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json({
        success: true,
        data: sessionWith(),
        meta: { requestId: 't' },
      }),
    ),
  );
  const { Login, session } = await freshLogin();
  await session.restoreSession();

  const router = renderLogin(
    Login,
    '/login?redirect=%2Fprojects%2F926fa627-e718-47eb-9bc6-d7da2d1d3c38',
  );

  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      '/projects/926fa627-e718-47eb-9bc6-d7da2d1d3c38',
    ),
  );
});

it('redirect 是站外地址时退回首页，不跳转站外', async () => {
  server.use(
    http.post(refreshUrl, () =>
      HttpResponse.json({
        success: true,
        data: sessionWith(),
        meta: { requestId: 't' },
      }),
    ),
  );
  const { Login, session } = await freshLogin();
  await session.restoreSession();

  const router = renderLogin(Login, '/login?redirect=https%3A%2F%2Fevil.example.com%2Fsteal');

  await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  // 内存路由没有 origin 字段；断言「没有落到站外路径、没有带上站外查询串」即可
  expect(router.state.location.pathname.startsWith('http')).toBe(false);
  expect(router.state.location.search).toBe('');
});

it('未登录时停留在登录页并渲染表单', async () => {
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
  const { Login } = await freshLogin();

  const router = renderLogin(Login, '/login');

  await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  expect(await screen.findByRole('heading', { name: '登录' })).toBeInTheDocument();
  expect(screen.getByLabelText('账号')).toBeInTheDocument();
  expect(screen.getByLabelText('密码')).toBeInTheDocument();
});

it('登录接口路径正确', async () => {
  const seen: string[] = [];
  server.use(
    http.post(loginUrl, ({ request }) => {
      seen.push(request.url);
      return HttpResponse.json({
        success: true,
        data: sessionWith(),
        meta: { requestId: 't' },
      });
    }),
  );
  const { login } = await import('../api/modules/auth.js');
  await login({ username: 'tester', password: 'password-123' });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain('/api/v1/auth/login');
});
