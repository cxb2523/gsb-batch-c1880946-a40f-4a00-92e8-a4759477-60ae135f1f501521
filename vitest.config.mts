import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'api', environment: 'node', include: ['apps/api/{src,test}/**/*.test.ts'] } },
      './apps/web/vitest.config.mts',
    ],
  },
});
