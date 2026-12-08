import type { PermissionCode } from '@video/contracts';
import { Result, Spin } from 'antd';
import { type ReactNode, useEffect } from 'react';
import { Link, Navigate, useLocation } from 'react-router';

import { restoreSession, useSession } from './session.js';

export function RouteGuard({
  permission,
  children,
}: {
  permission?: PermissionCode;
  children: ReactNode;
}) {
  const session = useSession();
  const location = useLocation();
  useEffect(() => {
    if (session === undefined) void restoreSession();
  }, [session]);

  if (session === undefined) return <Spin aria-label="正在检查登录状态" />;
  if (!session) {
    const redirect = location.pathname + location.search + location.hash;
    return (
      <Navigate
        replace
        to={{ pathname: '/login', search: '?' + new URLSearchParams({ redirect }).toString() }}
      />
    );
  }
  if (permission && !session.user.permissions.includes(permission)) {
    return (
      <Result
        status="403"
        title="403"
        subTitle="你的账号没有访问此页面的权限"
        extra={<Link to="/">返回工作台</Link>}
      />
    );
  }
  return children;
}
