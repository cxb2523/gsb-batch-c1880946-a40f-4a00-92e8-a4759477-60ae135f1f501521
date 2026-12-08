import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import type { AIProvider } from '@prisma/client';
import { z } from 'zod';

import { ComfyEngine } from './comfy.js';
import { MockComfyEngine, MockVendorAdapter, mockNodes } from './mock.js';
import { type AIEngine, EngineError } from './types.js';

export { workflowImagePorts } from './comfy-graph.js';

const aiEnv = z.object({
  AI_MOCK_ENGINE_ENABLED: z.enum(['true', 'false']).default('false'),
  AI_COMFY_BASE_URL: z.string().default(''),
  AI_COMFY_ALLOWED_URLS: z.string().default(''),
  AI_COMFY_TARGETED_INTERRUPT: z.enum(['true', 'false']).default('false'),
  AI_ENGINE_ENCRYPTION_KEY: z.string().default(''),
  AI_COMFY_TOKEN: z.string().default(''),
  AI_COMFY_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  AI_JOB_TIMEOUT_MS: z.coerce.number().int().min(3000).default(3600000),
  MOCK_VENDOR_SCENARIO: z
    .enum(['ok', 'timeout', 'insufficient_quota', 'content_rejected', 'rate_limited'])
    .default('ok'),
});

type Provider = Pick<AIProvider, 'id' | 'engineId' | 'baseUrl' | 'kind' | 'credentials'>;
type ConfiguredProvider = Omit<Provider, 'id'> & {
  name: string;
  concurrency: number;
  refreshConnection: boolean;
};
export const mockEngineIds = ['mock-comfy', 'mock-vendor'] as const;
export const isMock = (engineId: string) => mockEngineIds.some((id) => id === engineId);
const mockEndpoint = 'http://mock.invalid';

export class AIEngineRegistry {
  readonly settings;
  private readonly engines = new Map<string, { signature: string; engine: AIEngine }>();

  constructor(
    env: NodeJS.ProcessEnv = process.env,
    private readonly ffmpeg = env.FFMPEG_PATH || 'ffmpeg',
  ) {
    this.settings = aiEnv.parse(env);
  }

  get mockEnabled() {
    return this.settings.AI_MOCK_ENGINE_ENABLED === 'true';
  }

  configuredProviders() {
    const providers: ConfiguredProvider[] = [];
    if (this.mockEnabled) {
      const connection = {
        baseUrl: mockEndpoint,
        concurrency: 1,
        credentials: null,
        refreshConnection: false,
      };
      providers.push(
        {
          ...connection,
          name: '开发替身 · Mock ComfyUI',
          engineId: 'mock-comfy',
          kind: 'LOCAL_COMFY',
        },
        {
          ...connection,
          name: '开发替身 · Mock Vendor',
          engineId: 'mock-vendor',
          kind: 'VENDOR_API',
        },
      );
    }
    const baseUrl = this.settings.AI_COMFY_BASE_URL;
    if (baseUrl) {
      this.validateEndpoint(baseUrl);
      providers.push({
        name: '本地 ComfyUI',
        engineId: 'local-comfy',
        kind: 'LOCAL_COMFY',
        baseUrl,
        concurrency: this.settings.AI_COMFY_CONCURRENCY,
        credentials: this.configuredCredential(),
        refreshConnection: true,
      });
    }
    return providers;
  }

  fallbackNodeTypes() {
    return this.mockEnabled ? mockNodes : null;
  }

  validateEndpoint(baseUrl: string) {
    const candidate = new URL(baseUrl);
    const allowed = [
      this.settings.AI_COMFY_BASE_URL,
      ...this.settings.AI_COMFY_ALLOWED_URLS.split(','),
    ]
      .map((url) => url.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    if (
      !['http:', 'https:'].includes(candidate.protocol) ||
      candidate.username ||
      candidate.password ||
      candidate.search ||
      candidate.hash ||
      !allowed.includes(baseUrl.replace(/\/+$/, ''))
    ) {
      throw new EngineError('引擎地址须在服务端配置的许可清单内');
    }
  }

  private key() {
    const key = this.settings.AI_ENGINE_ENCRYPTION_KEY;
    if (key.length < 32) throw new EngineError('引擎凭证加密密钥未配置');
    return createHash('sha256').update(key).digest();
  }

  configuredCredential() {
    if (!this.settings.AI_COMFY_TOKEN) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([
      cipher.update(this.settings.AI_COMFY_TOKEN, 'utf8'),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private decrypt(value: string) {
    const buffer = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(12, 28));
    return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8');
  }

  resolve(provider: Provider): AIEngine {
    const signature = JSON.stringify([
      provider.engineId,
      provider.kind,
      provider.baseUrl,
      provider.credentials,
    ]);
    const cached = this.engines.get(provider.id);
    if (cached?.signature === signature) return cached.engine;
    let engine: AIEngine;
    if (this.mockEnabled && provider.engineId === 'mock-comfy' && provider.kind === 'LOCAL_COMFY')
      engine = new MockComfyEngine(this.ffmpeg);
    else if (
      this.mockEnabled &&
      provider.engineId === 'mock-vendor' &&
      provider.kind === 'VENDOR_API'
    )
      engine = new MockVendorAdapter(this.ffmpeg, this.settings.MOCK_VENDOR_SCENARIO);
    else if (provider.kind === 'LOCAL_COMFY' && !isMock(provider.engineId)) {
      this.validateEndpoint(provider.baseUrl);
      engine = new ComfyEngine(
        provider.baseUrl,
        provider.credentials ? this.decrypt(provider.credentials) : undefined,
        this.settings.AI_COMFY_TARGETED_INTERRUPT === 'true',
      );
    } else throw new EngineError('真实厂商适配器即将支持，Mock 引擎需显式启用', [], 501);
    this.engines.set(provider.id, { signature, engine });
    return engine;
  }
}
