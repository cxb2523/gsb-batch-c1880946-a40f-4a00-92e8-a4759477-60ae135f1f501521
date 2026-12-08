import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';

import { createAppRouter, routeLoading } from './router/routes.js';

import 'antd/dist/reset.css';
import './styles/studio.css';

const router = createAppRouter();
const theme = {
  token: {
    colorPrimary: '#6245dd',
    colorText: '#212038',
    colorTextSecondary: '#66647a',
    colorBgLayout: '#f5f6fa',
    borderRadius: 9,
    fontFamily: "Inter, 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
  },
};

const root = document.getElementById('root');
if (!root) throw new Error('找不到应用挂载节点');

createRoot(root).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={theme}>
      <Suspense fallback={routeLoading}>
        <RouterProvider router={router} />
      </Suspense>
    </ConfigProvider>
  </StrictMode>,
);
