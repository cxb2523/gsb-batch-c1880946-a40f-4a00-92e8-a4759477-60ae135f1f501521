import type { Prisma, VideoVersion } from '@prisma/client';
import { timelineSchema } from '@video/contracts';
import { z } from 'zod';

import { editorRenderKey, hlsMinDurationMs } from '../../shared/editor-render.js';

export const reviewSourceSchema = z.object({
  key: z.string(),
  mode: z.enum(['graded', 'ungraded']),
  jobId: z.string().uuid(),
  attempt: z.number().int().positive(),
  hls: z.boolean().default(false),
});
export type ReviewSource = z.infer<typeof reviewSourceSchema>;

export async function storedReviewSource(tx: Prisma.TransactionClient, id: string) {
  const audit = await tx.auditLog.findFirst({
    where: { targetId: id, targetType: 'VideoVersion', action: 'version.review.start' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { after: true },
  });
  return z.object({ source: reviewSourceSchema }).safeParse(audit?.after).data?.source ?? null;
}

export async function selectReviewSource(
  tx: Prisma.TransactionClient,
  version: VideoVersion,
  ungraded: boolean,
): Promise<ReviewSource | null> {
  if (!ungraded && (!version.gradedProxyKey || version.gradeDirty)) return null;
  const timeline = timelineSchema.parse(version.cutList);
  if (timeline.durationMs <= 0) return null;
  const job = await tx.mediaJob.findFirst({
    where: {
      targetType: 'VERSION',
      targetId: version.id,
      type: ungraded ? 'ROUGH_PREVIEW' : 'GRADED_PROXY',
      status: 'SUCCEEDED',
      AND: [
        { params: { path: ['timeline'], equals: timeline } },
        { params: { path: ['durationMs'], equals: timeline.durationMs } },
        { params: { path: ['startMs'], equals: 0 } },
        ...(timeline.durationMs >= hlsMinDurationMs
          ? [{ params: { path: ['hls'], equals: true } }]
          : []),
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  if (!job) return null;
  const key = editorRenderKey(job);
  if (!ungraded && key !== version.gradedProxyKey) return null;
  return {
    key,
    mode: ungraded ? 'ungraded' : 'graded',
    jobId: job.id,
    attempt: job.attempt,
    hls: timeline.durationMs >= hlsMinDurationMs,
  };
}
