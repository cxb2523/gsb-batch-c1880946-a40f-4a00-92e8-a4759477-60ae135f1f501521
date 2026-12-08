import { neutralColorGrade } from '@video/contracts';
import { expect, it } from 'vitest';

import { gradeToFilters } from '../src/modules/grading/grade-to-ffmpeg.js';
import { normalizeCube } from '../src/worker/cube-lut.js';

const lutId = 'f09a497f-4c15-4d5d-b267-11ac7b333cd1';
const cube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';

it('maps neutral, basic adjustments and white balance to deterministic FFmpeg filters', () => {
  expect(gradeToFilters(neutralColorGrade)).toEqual({ filters: [], lut: null });
  expect(
    gradeToFilters({
      ...neutralColorGrade,
      exposure: 2,
      brightness: -0.1,
      contrast: 0.5,
      saturation: 0.75,
    }).filters,
  ).toEqual(['eq=brightness=0.1:contrast=1.25:saturation=0.75']);
  expect(gradeToFilters({ ...neutralColorGrade, temperature: 0.5, tint: 0.5 }).filters).toEqual([
    'colorbalance=rs=0.05:gs=0.1:bs=-0.15:rm=0.05:gm=0.1:bm=-0.15:rh=0.05:gh=0.1:bh=-0.15',
  ]);
});

it('maps each wheel to its tonal band and applies hue, chroma and luminance', () => {
  expect(
    gradeToFilters({
      ...neutralColorGrade,
      shadows: { hue: 0, sat: 0.5, light: 0 },
      midtones: { hue: 2 / 3, sat: 0.5, light: 0.4 },
      highlights: { hue: 0, sat: 0, light: -0.8 },
    }).filters,
  ).toEqual(['colorbalance=rs=0.2:gs=-0.1:bs=-0.1:gm=0.3:rh=-0.2:gh=-0.2:bh=-0.2']);
});

it('bypasses, blends or fully applies a LUT at zero, fractional or full intensity', () => {
  const grade = { ...neutralColorGrade, lutAssetId: lutId };
  const filter = `lut3d=file=${lutId}.cube:interp=tetrahedral`;
  expect(gradeToFilters({ ...grade, lutIntensity: 0 }).lut).toBeNull();
  expect(gradeToFilters({ ...grade, lutIntensity: 0.35 }).lut).toEqual({
    filter,
    blend: "blend=all_expr='A*0.65+B*0.35'",
  });
  expect(gradeToFilters(grade).lut).toEqual({ filter, blend: null });
  expect(gradeToFilters(grade, { min: [0.125, 0, 0], max: [0.625, 1, 1] }).lut?.filter).toBe(
    `lutrgb=r='clip((val/maxval-(0.125))/(0.5),0,1)*maxval',${filter}`,
  );
});

it('normalizes .cube whitespace, BOM and comments and rejects malformed or incomplete tables', () => {
  expect(
    normalizeCube(
      '\uFEFF  TITLE "Demo"\r\n# demo\r\nDOMAIN_MIN 0.125 0 0\n' + cube.replaceAll(' ', '\t'),
    ),
  ).toEqual({ source: cube, domain: { min: [0.125, 0, 0], max: [1, 1, 1] } });
  expect(() => normalizeCube(cube.replace('LUT_3D_SIZE', 'LUT_1D_SIZE'))).toThrow();
  expect(() => normalizeCube(cube.replace('1 0 0', '1e90 0 0'))).toThrow();
  expect(() => normalizeCube(cube + '0 0 0')).toThrow();
  expect(() => normalizeCube(cube.replace('1 1 1\n', ''))).toThrow();
});
