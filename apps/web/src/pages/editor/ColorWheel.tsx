import type { ColorGrade } from '@video/contracts';
import type { PointerEvent } from 'react';

export function ColorWheel({
  title,
  value,
  onChange,
  disabled,
}: {
  title: string;
  value: ColorGrade['shadows'];
  onChange: (value: ColorGrade['shadows']) => void;
  disabled: boolean;
}) {
  const angle = Math.PI * value.hue;
  const update = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / (rect.width / 2) - 1;
    const y = (event.clientY - rect.top) / (rect.height / 2) - 1;
    onChange({
      ...value,
      hue: Math.round((100 * Math.atan2(y, x)) / Math.PI) / 100,
      sat: Math.round(100 * Math.min(1, Math.hypot(x, y))) / 100,
    });
  };
  return (
    <fieldset className="grade-wheel" disabled={disabled}>
      <legend>{title}</legend>
      <div
        className="grade-wheel-disc"
        aria-hidden="true"
        onPointerDown={(event) => {
          if (disabled) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          update(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) update(event);
        }}
      >
        <span
          style={{
            left: `${50 + 46 * value.sat * Math.cos(angle)}%`,
            top: `${50 + 46 * value.sat * Math.sin(angle)}%`,
          }}
        />
      </div>
      {(
        [
          ['色相', 'hue'],
          ['色彩强度', 'sat'],
          ['明度', 'light'],
        ] as const
      ).map(([label, key]) => (
        <label key={key}>
          {label}
          <input
            aria-label={title + label}
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={value[key]}
            onChange={(event) => onChange({ ...value, [key]: event.target.valueAsNumber })}
          />
          <output>{value[key]}</output>
        </label>
      ))}
    </fieldset>
  );
}
