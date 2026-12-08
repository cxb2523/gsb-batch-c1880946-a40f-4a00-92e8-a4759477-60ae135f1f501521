import { matchRoutes } from 'react-router';
import { expect, it } from 'vitest';

import { routes } from './routes.js';

/**
 * 深链接回归（React Router 6.30.6 → 7.18.7）。
 *
 * 判据是**行为**：静态 SPA + Nginx 部署下，用户直接访问 / 刷新
 * `/projects/:id` 这类路径时，路由必须匹配到对应叶子路由，而不是落到 404。
 * 断言的是匹配结果与参数，不是「不抛错」。
 */
it('深链接 /projects/:id/versions 直接访问时匹配到版本列表路由', () => {
  const matches = matchRoutes(
    routes,
    '/projects/926fa627-e718-47eb-9bc6-d7da2d1d3c38/versions',
  );
  expect(matches).not.toBeNull();
  expect(matches?.at(-1)?.route.path).toBe('projects/:id/versions');
  expect(matches?.at(-1)?.params).toMatchObject({
    id: '926fa627-e718-47eb-9bc6-d7da2d1d3c38',
  });
});

it('深链接带多级参数时匹配到编辑器路由', () => {
  const matches = matchRoutes(
    routes,
    '/projects/926fa627-e718-47eb-9bc6-d7da2d1d3c38/versions/3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1c',
  );
  expect(matches?.at(-1)?.route.path).toBe('projects/:id/versions/:vid');
  expect(matches?.at(-1)?.params).toMatchObject({ vid: '3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1c' });
});

it('深链接带查询串时匹配不受影响，且查询串不吞进参数', () => {
  const matches = matchRoutes(
    routes,
    '/projects/926fa627-e718-47eb-9bc6-d7da2d1d3c38/versions/3f0b6c1e-2d4a-4b8f-9a3c-5e7d8f9a0b1c/approval?instance=abc',
  );
  expect(matches?.at(-1)?.route.path).toBe('projects/:id/versions/:vid/approval');
  expect(matches?.at(-1)?.params).toMatchObject({ id: '926fa627-e718-47eb-9bc6-d7da2d1d3c38' });
});

it('未登录页与根路由各自可被直接访问', () => {
  expect(matchRoutes(routes, '/login')?.at(-1)?.route.path).toBe('/login');
  // 根路由的 index 子路由没有 path（这是 index 路由的定义方式），
  // 断言「匹配到了根路由下的 index 路由」而不是断言 path 字符串。
  const root = matchRoutes(routes, '/');
  expect(root).not.toBeNull();
  expect(root?.at(-1)?.route.path).toBeUndefined();
  expect(root?.at(-1)?.route.index).toBe(true);
});

it('未知路径落到 404 叶子路由而不是空匹配', () => {
  const matches = matchRoutes(routes, '/definitely-not-a-page');
  expect(matches).not.toBeNull();
  expect(matches?.at(-1)?.route.path).toBe('*');
});

it('根路由下的每个受保护路径都能被匹配（防止新增路由时漏配）', () => {
  const expected = [
    '/assets',
    '/projects',
    '/projects/abc/sort',
    '/projects/abc/versions',
    '/projects/abc/versions/def',
    '/projects/abc/versions/def/color',
    '/projects/abc/versions/def/review',
    '/projects/abc/versions/def/approval',
    '/approvals',
    '/approvals/inst-1',
    '/admin/approval-templates',
    '/admin/users',
    '/admin/departments',
    '/admin/roles',
    '/masters',
    '/masters/specs',
    '/publish',
    '/publish/mock/1',
    '/platform-accounts',
    '/ai/workflows',
    '/ai/workflows/1',
    '/ai/workflows/1/versions',
    '/ai/jobs',
    '/ai/queue',
    '/ai/providers',
    '/ai/models',
  ];
  for (const path of expected) {
    const matches = matchRoutes(routes, path);
    expect(matches?.at(-1)?.route.path, `路径 ${path} 应匹配到叶子路由`).not.toBe('*');
  }
});
