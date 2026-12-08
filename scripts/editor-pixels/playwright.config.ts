import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { fileURLToPath } from 'node:url';

import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:4186';
const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL ?? 'chromium';

// A missing browser is a setup problem, not a crash: say what to run instead
// of leaving the reader with a bare "Executable doesn't exist" stack trace.
if (channel === 'chromium') {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? defaultCache();
  const bundled = join(cache, 'chromium-1255', 'chrome-win64', 'chrome.exe');
  const linux = join(cache, 'chromium-1255', 'chrome-linux', 'chrome');
  if (!existsSync(bundled) && !existsSync(linux)) {
    console.warn(
      [
        '',
        'Playwright 自带 Chromium 未安装。',
        '  安装：pnpm exec playwright install chromium',
        '  或用系统 Chrome：PLAYWRIGHT_CHROMIUM_CHANNEL=chrome pnpm test:pixels',
        '',
      ].join('\n'),
    );
  }
}

function defaultCache() {
  const local = process.env.LOCALAPPDATA;
  return local ? join(local, 'ms-playwright') : '';
}

export default defineConfig({
  testDir: '.',
  testMatch: 'editor-pixels.spec.ts',
  reporter: 'line',
  preserveOutput: 'failures-only',
  timeout: 120000,
  use: {
    baseURL: origin,
    browserName: 'chromium',
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL ?? 'chromium',
  },
  webServer: {
    command: 'pnpm --filter @video/web exec vite --host 127.0.0.1 --port 4186 --strictPort',
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    url: `${origin}/e2e/fixtures/editor-pixels.html`,
    reuseExistingServer: false,
  },
});
