import { evaluateKeyframes, keyframeSchema } from '@video/contracts';
import { expect, it } from 'vitest';

import vectors from '../../../../../packages/contracts/keyframe-test-vectors.json' with { type: 'json' };

it.each(vectors)('$name', ({ points, fallback, samples }) => {
  const curve = keyframeSchema.array().parse(points);
  for (const { timeMs, expected } of samples) {
    expect(evaluateKeyframes(curve, timeMs, fallback), `${timeMs} ms`).toBeCloseTo(expected, 8);
  }
});
