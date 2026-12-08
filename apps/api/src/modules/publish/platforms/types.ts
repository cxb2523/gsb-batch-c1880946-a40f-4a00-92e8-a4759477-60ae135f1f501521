import type { PlatformAccount, PlatformCode } from '@prisma/client';
import { ErrorCode } from '@video/contracts';

export type PublishContext = {
  account: PlatformAccount;
  filePath: string;
  coverPath?: string;
  title: string;
  description: string;
  tags: string[];
  topicIds: string[];
  publishAt?: Date;
  taskId: string;
  idempotencyKey: string;
  requestedAt: Date;
  retryCount: number;
};

export type PublishResult = { platformTaskId: string; publishUrl?: string };
export type PublishStatus = 'processing' | 'published' | 'failed';

export interface PlatformAdapter {
  readonly code: PlatformCode;
  readonly displayName: string;
  readonly mock: boolean;
  /** The same publish key and payload can be replayed without creating a second post. */
  readonly supportsIdempotentPublish?: true;
  ensureAuthorized(account: PlatformAccount): Promise<PlatformAccount>;
  uploadMedia(context: PublishContext): Promise<{ mediaId: string }>;
  publish(context: PublishContext, mediaId: string): Promise<PublishResult>;
  queryPublishStatus(account: PlatformAccount, platformTaskId: string): Promise<PublishStatus>;
}

export class PlatformError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** A publish response that confirms the platform did not create a post. */
export class PlatformSubmissionRejected extends PlatformError {}
