import { z } from 'zod';

import { storageEnvSchema } from '../shared/storage.js';

const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string({ required_error: '必填' })
        .url('应为 PostgreSQL 连接 URL')
        .refine((value) => /^postgres(?:ql)?:\/\//.test(value), '应使用 PostgreSQL 协议'),
    ),
    JWT_SECRET: z.string().min(32, '至少 32 个字符'),
    JWT_REFRESH_SECRET: z.string().min(32, '至少 32 个字符'),
    CORS_ORIGIN: z.string().url().default('http://localhost:5173'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .merge(storageEnvSchema);

export function readEnv(input: NodeJS.ProcessEnv = process.env) {
  const result = serverEnvSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`环境变量校验失败\n${details}`);
  }

  return result.data;
}
