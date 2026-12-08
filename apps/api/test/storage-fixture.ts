import { randomUUID } from 'node:crypto';

import type { StorageConfig } from '../src/shared/storage.js';

export function isolatedStorageConfig(): StorageConfig {
  return {
    STORAGE_ENDPOINT: 'http://127.0.0.1:8333',
    STORAGE_BUCKET: 'schema-fixture',
    STORAGE_REGION: 'us-east-1',
    STORAGE_ACCESS_KEY_ID: randomUUID(),
    STORAGE_SECRET_ACCESS_KEY: randomUUID(),
    STORAGE_FORCE_PATH_STYLE: true,
  };
}
