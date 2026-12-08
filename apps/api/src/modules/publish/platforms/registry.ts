import { type PlatformCode } from '@prisma/client';
import { ErrorCode, platformCodeSchema } from '@video/contracts';
import { z } from 'zod';

import { bilibiliAdapter } from './bilibili.adapter.js';
import { channelsAdapter } from './channels.adapter.js';
import { douyinAdapter } from './douyin.adapter.js';
import { kuaishouAdapter } from './kuaishou.adapter.js';
import { mockScenarios } from './mock.adapter.js';
import { PlatformTokens } from './tokens.js';
import { type PlatformAdapter, PlatformError } from './types.js';
import { xiaohongshuAdapter } from './xiaohongshu.adapter.js';
import { youtubeAdapter } from './youtube.adapter.js';

const settings = z.object({
  PUBLISH_MOCK_ENABLED: z.enum(['true', 'false']).default('false'),
  PUBLISH_MOCK_SCENARIO: z.enum(mockScenarios).default('SUCCESS'),
  PUBLISH_PUBLIC_ORIGIN: z.string().url().default('http://localhost:5173'),
  TOKEN_ENCRYPTION_KEY: z.union([z.literal(''), z.string().regex(/^[a-f\d]{64}$/i)]).default(''),
});
const factories = {
  DOUYIN: douyinAdapter,
  KUAISHOU: kuaishouAdapter,
  CHANNELS: channelsAdapter,
  BILIBILI: bilibiliAdapter,
  XIAOHONGSHU: xiaohongshuAdapter,
  YOUTUBE: youtubeAdapter,
};

export class PlatformRegistry {
  readonly enabled: boolean;
  readonly tokens: PlatformTokens | null;
  private readonly adapters = new Map<PlatformCode, PlatformAdapter>();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const options = settings.parse(env);
    this.enabled = options.PUBLISH_MOCK_ENABLED === 'true';
    this.tokens = options.TOKEN_ENCRYPTION_KEY
      ? new PlatformTokens(Buffer.from(options.TOKEN_ENCRYPTION_KEY, 'hex'))
      : null;
    if (!this.enabled) return;
    for (const code of platformCodeSchema.options) {
      const scenario = z
        .enum(mockScenarios)
        .parse(env['PUBLISH_MOCK_' + code + '_SCENARIO'] ?? options.PUBLISH_MOCK_SCENARIO);
      this.adapters.set(code, factories[code](scenario, options.PUBLISH_PUBLIC_ORIGIN));
    }
  }

  get(code: PlatformCode) {
    const adapter = this.adapters.get(code);
    if (!adapter)
      throw new PlatformError(
        ErrorCode.PLATFORM_NOT_IMPLEMENTED,
        '真实平台接入即将支持，模拟发布需显式启用',
      );
    return adapter;
  }
}
