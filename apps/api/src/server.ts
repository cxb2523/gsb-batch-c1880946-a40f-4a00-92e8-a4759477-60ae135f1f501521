import { createApp } from './app.js';
import { readEnv } from './config/env.js';

try {
  const config = readEnv();
  const app = await createApp(config);
  try {
    await app.listen({ host: config.HOST, port: config.PORT });
  } catch (error) {
    await app.close();
    throw error;
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close().catch((error: unknown) => {
        app.log.error({ err: error }, 'API shutdown failed');
        process.exitCode = 1;
      });
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'API 启动失败');
  process.exitCode = 1;
}
