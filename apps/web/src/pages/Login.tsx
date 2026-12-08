import { type LoginInput, loginInputSchema } from '@video/contracts';
import { Alert, Button, Form, Input, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';

import { apiError, errorMessage } from '../api/errors.js';
import { restoreSession, signIn, useSession } from '../auth/session.js';
import { StudioBrand, StudioIcon } from '../components/StudioIcon.js';

import '../styles/studio-login.css';

function targetPath(value: string | null) {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  const url = new URL(value, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    url.pathname.toLowerCase().replace(/\/$/, '') === '/login'
  )
    return '/';
  return url.pathname + url.search + url.hash;
}

export function Login() {
  const session = useSession();
  const [params] = useSearchParams();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [form] = Form.useForm<LoginInput>();
  useEffect(() => {
    if (session === undefined) void restoreSession();
  }, [session]);
  if (session) return <Navigate to={targetPath(params.get('redirect'))} replace />;
  if (session === undefined) {
    return (
      <main className="studio-login-loading">
        <Spin aria-label="正在检查登录状态" />
      </main>
    );
  }

  async function submit(values: LoginInput) {
    const data = loginInputSchema.safeParse(values);
    if (!data.success) {
      setError(data.error.issues[0]?.message ?? '请检查账号和密码');
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      await signIn(data.data);
    } catch (failure) {
      const details = apiError(failure)?.details ?? [];
      for (const { field, message } of details) {
        if (field === 'username' || field === 'password')
          form.setFields([{ name: field, errors: [message] }]);
      }
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="studio-login">
      <div className="studio-login-visual">
        <div className="studio-scene" aria-hidden="true" />
        <div className="studio-light" aria-hidden="true" />
        <div className="studio-login-brand">
          <StudioBrand />
        </div>
        <div className="studio-login-story">
          <p>
            从素材入库
            <br />
            到成片交付。
          </p>
          <span>项目、在线剪辑、审批与发布都在同一个工作区。</span>
        </div>
      </div>
      <section className="studio-login-form" aria-labelledby="studio-login-title">
        <h1 id="studio-login-title">登录</h1>
        <p className="studio-login-intro">用团队账号进入制作工作台。</p>
        {error && <Alert type="error" showIcon message={error} className="studio-login-error" />}
        <Form<LoginInput>
          form={form}
          layout="vertical"
          disabled={pending}
          onFinish={(values) => void submit(values)}
        >
          <Form.Item
            name="username"
            label="账号"
            rules={[{ required: true, message: '请输入账号' }]}
          >
            <Input autoComplete="username" maxLength={64} placeholder="输入账号" />
          </Form.Item>
          <Form.Item
            name="password"
            label="密码"
            rules={[{ required: true, message: '请输入密码' }]}
          >
            <Input.Password
              autoComplete="current-password"
              maxLength={128}
              placeholder="输入密码"
            />
          </Form.Item>
          <Button
            className="studio-login-submit"
            htmlType="submit"
            type="primary"
            loading={pending}
            block
          >
            <span>登录</span>
            <StudioIcon name="arrow" size={19} />
          </Button>
        </Form>
      </section>
    </main>
  );
}
