import type { Keyframe, TimelineEffect } from '@video/contracts';

const number = (value: number) => String(Number(value.toFixed(8)));

/** FFmpeg expression evaluation, https://ffmpeg.org/ffmpeg-utils.html (2026-12-04). */
export function frameExpression(
  points: readonly Keyframe[] | undefined,
  fallback: number,
  time: string,
) {
  if (!points?.length) return number(fallback);
  let result = number(points[points.length - 1]?.v ?? fallback);
  for (let index = points.length - 2; index >= 0; index--) {
    const start = points[index];
    const end = points[index + 1];
    if (!start || !end) continue;
    const fraction = `clip((${time}-${number(start.tMs / 1000)})/${number((end.tMs - start.tMs) / 1000)},0,1)`;
    const weight =
      start.easing === 'hold'
        ? '0'
        : start.easing === 'ease'
          ? `(${fraction})^2*(3-2*${fraction})`
          : fraction;
    result = `if(lt(${time},${number(end.tMs / 1000)}),${number(start.v)}+(${number(end.v - start.v)})*${weight},${result})`;
  }
  return result;
}

/** Match the Canvas filter operations in RGB before compositing. */
export function ffmpegEffect(effect: TimelineEffect) {
  const rgb = (expression: string) =>
    `lutrgb=r='${expression}':g='${expression}':b='${expression}'`;
  switch (effect.type) {
    case 'blur':
      return `gblur=sigma=${number(Math.min(effect.params.radius, 100))}`;
    case 'brightness':
      return rgb(`val*${number(1 + effect.params.amount)}`);
    case 'contrast':
      return rgb(`(val-127.5)*${number(1 + effect.params.amount)}+127.5`);
    case 'invert':
      return rgb('255-val');
    case 'saturation':
    case 'grayscale': {
      const saturation =
        effect.type === 'saturation' ? effect.params.amount : 1 - effect.params.amount;
      const channels = ['r', 'g', 'b'];
      const luma = [0.213, 0.715, 0.072];
      return (
        'colorchannelmixer=' +
        channels
          .flatMap((row, index) =>
            channels.map(
              (column, source) =>
                `${row}${column}=${number((luma[source] ?? 0) * (1 - saturation) + (index === source ? saturation : 0))}`,
            ),
          )
          .join(':')
      );
    }
    default:
      throw new Error(`EFFECT_NOT_IMPLEMENTED: ${effect.type} 即将支持`);
  }
}

export function tempoFilters(speed: number) {
  const values: number[] = [];
  let remainder = speed;
  while (remainder > 2) {
    values.push(2);
    remainder /= 2;
  }
  while (remainder < 0.5) {
    values.push(0.5);
    remainder /= 0.5;
  }
  if (remainder !== 1) values.push(remainder);
  return values.map((value) => `atempo=${number(value)}`);
}
