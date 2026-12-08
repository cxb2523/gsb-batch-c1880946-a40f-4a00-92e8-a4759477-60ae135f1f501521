import { App } from 'antd';
import { useCallback } from 'react';
import { useNavigate } from 'react-router';

/** 导航被拒时的用户提示。 */
export const navigationErrorMessage = '页面跳转失败，请重试。';

/**
 * React Router 7 的 `useNavigate` 在数据路由（`createBrowserRouter`）下返回
 * **Promise**，而不是 v6 的 `void`。
 *
 * 这个 Promise 在目标被拒时**会 reject**：v7 新增了导航目标校验
 * （`validateNavigationTarget`），站外地址会抛 `External navigation is not allowed`。
 * 直接 `void navigate(...)` 会把拒绝变成**未处理的 Promise 拒绝**——
 * 浏览器控制台里是一条无上下文的报错，测试里会污染全局。
 *
 * 这里统一包一层：把拒绝接住，转成用户看得懂的提示，并保证**不静默忽略**。
 * 返回的 Promise 不会 reject，调用方可以放心 `await`。
 */
export function useSafeNavigate() {
  const navigate = useNavigate();
  const { message } = App.useApp();
  return useCallback(
    async (to: string, options?: { replace?: boolean }) => {
      try {
        // v7 的校验有两条路径：数据路由下 reject，非数据路由下同步 throw。
        // await + try 两条都接住。
        await navigate(to, options);
        return true;
      } catch (failure) {
        console.error('导航失败', to, failure);
        message.error?.(navigationErrorMessage);
        return false;
      }
    },
    [navigate, message],
  );
}
