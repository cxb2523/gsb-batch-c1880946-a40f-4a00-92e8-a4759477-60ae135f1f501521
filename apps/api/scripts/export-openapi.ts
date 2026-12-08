import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

import { createApp } from '../src/app.js';
import { isolatedStorageConfig } from '../test/storage-fixture.js';

const app = await createApp({
  ...isolatedStorageConfig(),
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://localhost/videosystem',
  JWT_SECRET: randomUUID(),
  JWT_REFRESH_SECRET: randomUUID(),
  CORS_ORIGIN: 'http://localhost:5173',
  TRUST_PROXY_HOPS: 0,
});
try {
  await app.ready();
  const destination = new URL('../../../docs/api/', import.meta.url);
  await mkdir(destination, { recursive: true });
  await writeFile(
    new URL('openapi.json', destination),
    `${JSON.stringify(app.swagger(), null, 2)}\n`,
  );
} finally {
  await app.close();
}
