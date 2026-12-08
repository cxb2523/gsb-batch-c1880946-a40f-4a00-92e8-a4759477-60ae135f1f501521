import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

import type { PlatformAccount, PlatformCode } from '@prisma/client';
import { ErrorCode } from '@video/contracts';

import {
  type PlatformAdapter,
  PlatformError,
  PlatformSubmissionRejected,
  type PublishContext,
  type PublishStatus,
} from './types.js';

export const mockScenarios = [
  'SUCCESS',
  'TOKEN_EXPIRED',
  'RATE_LIMITED',
  'INVALID_PARAM',
  'PROCESSING_DELAY',
] as const;
export type MockScenario = (typeof mockScenarios)[number];

export class MockAdapter implements PlatformAdapter {
  readonly mock = true;
  readonly supportsIdempotentPublish = true;

  constructor(
    readonly code: PlatformCode,
    readonly displayName: string,
    private readonly scenario: MockScenario,
    private readonly origin: string,
  ) {}

  ensureAuthorized(account: PlatformAccount) {
    if (this.scenario === 'TOKEN_EXPIRED' || account.status !== 'ACTIVE')
      throw new PlatformError(ErrorCode.PLATFORM_TOKEN_EXPIRED, '授权已过期，请重新授权账号');
    const now = new Date();
    if (account.tokenExpiresAt && account.tokenExpiresAt <= now)
      return Promise.resolve({
        ...account,
        tokenExpiresAt: new Date(now.valueOf() + 3600000),
        lastSyncAt: now,
      });
    return Promise.resolve(account);
  }

  async uploadMedia(context: PublishContext) {
    const digest = createHash('sha256').update(context.idempotencyKey);
    for (const path of [context.filePath, context.coverPath]) {
      if (!path) continue;
      for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>)
        digest.update(chunk);
    }
    await setTimeout(150);
    return { mediaId: digest.digest('hex') };
  }

  async publish(context: PublishContext, mediaId: string) {
    await setTimeout(120);
    if (this.scenario === 'INVALID_PARAM')
      throw new PlatformSubmissionRejected(
        ErrorCode.PLATFORM_PARAM_INVALID,
        'Mock 平台拒绝了发布参数',
      );
    if (this.scenario === 'RATE_LIMITED' && context.retryCount === 0)
      throw new PlatformSubmissionRejected(
        ErrorCode.PLATFORM_RATE_LIMITED,
        'Mock 平台限流，稍后重试',
        true,
      );
    const readyAt =
      context.requestedAt.valueOf() + (this.scenario === 'PROCESSING_DELAY' ? 12000 : 2200);
    const id = createHash('sha256')
      .update(context.idempotencyKey + ':' + mediaId)
      .digest('hex')
      .slice(0, 24);
    return {
      platformTaskId: 'mock-' + id + '-' + readyAt,
      publishUrl: new URL('/publish/mock/' + context.taskId, this.origin).href,
    };
  }

  queryPublishStatus(_account: PlatformAccount, id: string): Promise<PublishStatus> {
    const readyAt = Number(id.split('-').at(-1));
    if (!Number.isFinite(readyAt)) return Promise.resolve('failed');
    return Promise.resolve(Date.now() < readyAt ? 'processing' : 'published');
  }
}
