import type { Prisma } from '@prisma/client';
import { ErrorCode, type Timeline } from '@video/contracts';

import { AppError } from '../../shared/http.js';
import { visibleAssets, visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

/** Call in the same transaction as saving a timeline, after locking the project row. */
export async function assertPickedTimelineAssets(
  tx: Prisma.TransactionClient,
  actor: Principal,
  projectId: string,
  timeline: Timeline,
) {
  const ids = [
    ...new Set(
      timeline.tracks.flatMap((track) =>
        track.type === 'subtitle' ? [] : track.clips.map(({ assetId }) => assetId),
      ),
    ),
  ];
  if (!ids.length) return;
  const count = await tx.projectAsset.count({
    where: {
      projectId,
      assetId: { in: ids },
      selection: 'PICKED',
      project: visibleProjects(actor),
      asset: { ...visibleAssets(actor), status: 'READY' },
    },
  });
  if (count !== ids.length) {
    throw new AppError(
      409,
      ErrorCode.STAGE_REQUIREMENTS_NOT_MET,
      '剪辑片段只能引用本项目的可用精选素材',
    );
  }
}
