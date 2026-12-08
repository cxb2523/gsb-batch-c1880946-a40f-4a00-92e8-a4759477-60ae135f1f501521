import { render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { expect, it, vi } from 'vitest';
import { RouterProvider, createMemoryRouter } from 'react-router';

import { useSafeNavigate } from './navigation.js';

/**
 * React Router 7 的 `useNavigate` 在数据路由下返回 **Promise**，
 * 目标被路由拒绝时**会 reject**（v7 的 `validateNavigationTarget`）。
 *
 * v6 时 `navigate` 返回 `void`，v7 直接 `void navigate(...)` 会留下
 * 未处理的 Promise 拒绝。这里锁住「拒绝被接住、且不静默吞掉」这个行为。
 */
function Probe({ onReady }: { onReady: (navigate: (to: string) => Promise<boolean>) => void }) {
  const navigate = useSafeNavigate();
  onReady(navigate);
  return <div>探针</div>;
}

it('导航目标被拒绝时返回 false、不抛未处理的 Promise 拒绝', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    let captured: ((to: string) => Promise<boolean>) | undefined;
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: <Probe onReady={(navigate) => (captured = navigate)} />,
        },
        { path: '/inside', element: <div>站内页面</div> },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <App>
        <RouterProvider router={router} />
      </App>,
    );
    expect(captured).toBeDefined();

    // 站外目标：v7 的路由校验会拒绝它
    const ok = await captured?.('https://evil.example.com/steal');
    expect(ok).toBe(false);

    // 站内目标：正常导航
    const okInside = await captured?.('/inside');
    expect(okInside).toBe(true);
    await waitFor(() => expect(router.state.location.pathname).toBe('/inside'));

    // 给未处理的拒绝留一个事件循环的机会
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

it('导航被拒时显示用户可见的错误提示', async () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    let captured: ((to: string) => Promise<boolean>) | undefined;
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: <Probe onReady={(navigate) => (captured = navigate)} />,
        },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <App>
        <RouterProvider router={router} />
      </App>,
    );

    const ok = await captured?.('https://evil.example.com/steal');
    expect(ok).toBe(false);
    // 提示走 antd 的 message，DOM 里会出现对应的提示节点
    await waitFor(() => expect(screen.getByText('页面跳转失败，请重试。')).toBeInTheDocument());
  } finally {
    errorSpy.mockRestore();
  }
});
