import type { ColorGrade } from '@video/contracts';

const number = (value: number) => Number(value.toFixed(6));
const clamp = (value: number) => Math.max(-1, Math.min(1, value));
const bands = [
  ['shadows', 's'],
  ['midtones', 'm'],
  ['highlights', 'h'],
] as const;
const channels = ['r', 'g', 'b'] as const;

export type LutDomain = { min: readonly number[]; max: readonly number[] };

/** FFmpeg Filters Manual, https://ffmpeg.org/ffmpeg-filters.html (2026-12-04). */
export function gradeToFilters(grade: ColorGrade, domain?: LutDomain) {
  const filters: string[] = [];
  const brightness = number(clamp(grade.exposure * 0.1 + grade.brightness));
  const contrast = number(1 + grade.contrast * 0.5);
  const saturation = number(grade.saturation);
  if (brightness !== 0 || contrast !== 1 || saturation !== 1) {
    filters.push(`eq=brightness=${brightness}:contrast=${contrast}:saturation=${saturation}`);
  }

  const balance = bands.flatMap(([band, suffix]) => {
    const { hue, sat, light } = grade[band];
    const temperature = grade.temperature * 0.2;
    const tint = grade.tint * 0.2;
    const cast = [temperature - tint / 2, tint, -temperature - tint / 2];
    return channels.flatMap((channel, index) => {
      const angle = Math.PI * (hue - (2 * index) / 3);
      const offset = number(clamp((cast[index] ?? 0) + Math.cos(angle) * sat * 0.4 + light * 0.25));
      return offset ? [`${channel}${suffix}=${offset}`] : [];
    });
  });
  if (balance.length) filters.push(`colorbalance=${balance.join(':')}`);

  const intensity = number(grade.lutIntensity);
  const range = channels.flatMap((channel, index) => {
    const min = domain?.min[index] ?? 0;
    const max = domain?.max[index] ?? 1;
    return min === 0 && max === 1
      ? []
      : [`${channel}='clip((val/maxval-(${min}))/(${max - min}),0,1)*maxval'`];
  });
  const lut =
    grade.lutAssetId && intensity
      ? {
          filter: `${range.length ? 'lutrgb=' + range.join(':') + ',' : ''}lut3d=file=${grade.lutAssetId}.cube:interp=tetrahedral`,
          blend:
            intensity < 1 ? `blend=all_expr='A*${number(1 - intensity)}+B*${intensity}'` : null,
        }
      : null;
  return { filters, lut };
}
