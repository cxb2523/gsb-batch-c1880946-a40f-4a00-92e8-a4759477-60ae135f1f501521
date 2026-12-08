import { productionStageSchema } from '@video/contracts';
import { expect, it } from 'vitest';

import { manualNextStage, voteOutcome } from '../src/modules/review/stage-rules.js';

it('allows only the explicit next stage and leaves approval/publication to their domains', () => {
  const allowed = [
    'SORTING:ROUGH_CUT',
    'ROUGH_CUT:COLORING',
    'COLORING:INTERNAL_REVIEW',
    'INTERNAL_REVIEW:APPROVING',
  ];
  for (const from of productionStageSchema.options) {
    for (const to of productionStageSchema.options) {
      expect(manualNextStage[from] === to).toBe(allowed.includes(`${from}:${to}`));
    }
  }
});

it.each([
  ['ANY', 0, 3, false, 'PENDING'],
  ['ANY', 1, 3, false, 'APPROVED'],
  ['ALL', 1, 3, false, 'PENDING'],
  ['ALL', 3, 3, false, 'APPROVED'],
  ['ALL', 0, 0, false, 'PENDING'],
  ['ANY', 1, 3, true, 'REJECTED'],
  ['ALL', 2, 3, true, 'REJECTED'],
] as const)(
  '%s with %i of %i votes and rejection %s yields %s',
  (type, approvals, eligible, rejected, result) => {
    expect(voteOutcome(type, approvals, eligible, rejected)).toBe(result);
  },
);
