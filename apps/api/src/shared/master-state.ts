import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';
import {
  type MediaClip,
  type SubtitleClip,
  type Timeline,
  orderedClips,
  orderedTracks,
  timelineSchema,
} from '@video/contracts';

export function timelineHash(timeline: Timeline) {
  const parsed = timelineSchema.parse(timeline);
  const normalized = {
    ...parsed,
    tracks: orderedTracks(parsed.tracks).map((track) => ({
      ...track,
      clips: orderedClips<MediaClip | SubtitleClip>(track.clips),
    })),
  };
  const canonical = JSON.stringify(normalized, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

export const supersedeVersionMasters = (tx: Prisma.TransactionClient, versionId: string) =>
  tx.masterRender.updateMany({
    where: { versionId, status: 'READY', deletedAt: null },
    data: { status: 'SUPERSEDED' },
  });
