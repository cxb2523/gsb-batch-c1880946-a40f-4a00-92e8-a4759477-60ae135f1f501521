import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

import { healthResponseSchema } from '@video/contracts';
import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { isolatedStorageConfig } from '../test/storage-fixture.js';
import { readEnv } from './config/env.js';

describe('application startup', () => {
  it('rejects a missing DATABASE_URL and identifies the variable', () => {
    expect(() =>
      readEnv({
        JWT_SECRET: 'x'.repeat(32),
        JWT_REFRESH_SECRET: 'y'.repeat(32),
        STORAGE_ENDPOINT: 'http://localhost:8333',
        STORAGE_BUCKET: 'test',
        STORAGE_ACCESS_KEY_ID: 'test-user',
        STORAGE_SECRET_ACCESS_KEY: 'test-secret',
      }),
    ).toThrow(/DATABASE_URL: 必填/);
  });

  it('serves contract-validated health and matches the OpenAPI snapshot', async () => {
    const app = await createApp({
      ...isolatedStorageConfig(),
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://localhost/app_test',
      JWT_SECRET: randomUUID(),
      JWT_REFRESH_SECRET: randomUUID(),
      CORS_ORIGIN: 'http://localhost:5173',
      TRUST_PROXY_HOPS: 0,
    });
    try {
      const health = await app.inject('/api/v1/health');
      const body = healthResponseSchema.parse(health.json());
      expect(health.statusCode).toBe(200);
      expect(health.headers['x-request-id']).toBe(body.meta.requestId);

      const docs = await app.inject('/docs/json');
      const snapshot = await readFile(
        new URL('../../../docs/api/openapi.json', import.meta.url),
        'utf8',
      );
      expect(docs.statusCode).toBe(200);
      expect(docs.json<unknown>()).toEqual(JSON.parse(snapshot));
    } finally {
      await app.close();
    }
  });
});
