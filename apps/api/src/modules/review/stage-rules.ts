import type { Stage } from '@video/contracts';

export const manualNextStage = {
  SORTING: 'ROUGH_CUT',
  ROUGH_CUT: 'COLORING',
  COLORING: 'INTERNAL_REVIEW',
  INTERNAL_REVIEW: 'APPROVING',
  APPROVING: null,
  APPROVED: null,
  PUBLISHED: null,
} as const satisfies Record<Stage, Stage | null>;

export function voteOutcome(
  type: 'ANY' | 'ALL',
  approvals: number,
  eligible: number,
  rejected: boolean,
) {
  if (rejected) return 'REJECTED';
  return approvals > 0 && (type === 'ANY' || approvals === eligible) ? 'APPROVED' : 'PENDING';
}
