import {
  type EditorAsset,
  type KeyframePath,
  type MediaClip,
  type TimelineEffect,
  type TimelineTrack,
  clipEnd,
  defaultTransform,
  effectSchema,
  evaluateKeyframes,
  keyframePathSchema,
  mediaDuration,
  phaseOneEffects,
  phaseOneTransitions,
  transitionTypeSchema,
} from '@video/contracts';
import { useState } from 'react';

import type { WorkClip } from './timeline-actions.js';

const effectNames = {
  blur: '模糊',
  brightness: '亮度',
  contrast: '对比度',
  saturation: '饱和度',
  grayscale: '灰度',
  invert: '反相',
};
const availableEffects = new Set<string>(phaseOneEffects);
const availableTransitions = new Set<string>(phaseOneTransitions);
const transitionNames = {
  CUT: '硬切',
  DISSOLVE: '交叉淡化',
  FADE_BLACK: '淡入淡出黑场',
  WIPE_LEFT: '向左擦除',
};
const effectTypes = effectSchema.options.map((option) => option.shape.type.value);
const pathNames: Record<KeyframePath, string> = {
  'transform.x': '横向位置',
  'transform.y': '纵向位置',
  'transform.scale': '缩放',
  'transform.rotation': '旋转',
  'transform.opacity': '透明度',
  opacity: '透明度（别名）',
  volume: '音量',
};

export function NumberField({
  label,
  value,
  step = 1,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="nle-field">
      <span>{label}</span>
      <input
        key={value}
        type="number"
        defaultValue={value}
        step={step}
        min={min}
        max={max}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next) && next !== value) onChange(next);
        }}
      />
    </label>
  );
}

function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="nle-field">
      <span>{label}</span>
      <input
        key={value}
        defaultValue={value}
        onBlur={(event) => {
          if (event.currentTarget.value !== value) onChange(event.currentTarget.value);
        }}
      />
    </label>
  );
}

function createEffect(type: string) {
  const params =
    type === 'blur'
      ? { radius: 3 }
      : type === 'saturation'
        ? { amount: 1.3 }
        : type === 'grayscale'
          ? { amount: 1 }
          : type === 'invert'
            ? {}
            : { amount: 0.15 };
  return effectSchema.parse({ type, params });
}

export function EditorInspector({
  clip,
  track,
  tracks,
  name,
  time,
  asset,
  editable,
  onChange,
  onCrop,
  cropOn,
}: {
  clip?: WorkClip;
  track?: TimelineTrack;
  tracks: TimelineTrack[];
  name?: string;
  time: number;
  asset?: EditorAsset;
  editable: boolean;
  cropOn: boolean;
  onChange: (clip: WorkClip, trackId?: string) => void;
  onCrop: () => void;
}) {
  return (
    <section className="nle-panel nle-inspector" aria-label="属性检查器">
      <div className="nle-panel-title">
        <strong>属性</strong>
        {clip && <span>{name ?? '字幕'}</span>}
      </div>
      {!clip || !track ? (
        <p className="nle-empty">选择时间线中的片段以查看属性</p>
      ) : (
        <fieldset disabled={!editable || track.locked}>
          {track.locked && <p>轨道已锁定</p>}
          <label className="nle-field">
            <span>所在轨道</span>
            <select value={track.id} onChange={(event) => onChange(clip, event.target.value)}>
              {tracks
                .filter((entry) => entry.type === track.type)
                .map((entry, index) => (
                  <option key={entry.id} value={entry.id} disabled={entry.locked}>
                    {index + 1} ·{' '}
                    {entry.type === 'video' ? '视频' : entry.type === 'audio' ? '音频' : '字幕'}
                  </option>
                ))}
            </select>
          </label>
          {'assetId' in clip ? (
            <MediaProperties
              clip={clip}
              track={track}
              asset={asset}
              cursor={time}
              onChange={onChange}
              onCrop={onCrop}
              cropOn={cropOn}
            />
          ) : (
            <>
              <NumberField
                label="开始（ms）"
                value={clip.startMs}
                min={0}
                onChange={(startMs) => onChange({ ...clip, startMs })}
              />
              <NumberField
                label="结束（ms）"
                value={clip.endMs}
                min={1}
                onChange={(endMs) => onChange({ ...clip, endMs })}
              />
              <label className="nle-form-block">
                字幕文本
                <textarea
                  key={clip.text}
                  maxLength={10000}
                  rows={3}
                  defaultValue={clip.text}
                  onBlur={(event) => onChange({ ...clip, text: event.currentTarget.value })}
                />
              </label>
              <TextField
                label="字体"
                value={clip.style.fontFamily ?? ''}
                onChange={(fontFamily) =>
                  onChange({
                    ...clip,
                    style: { ...clip.style, fontFamily: fontFamily || undefined },
                  })
                }
              />
              <NumberField
                label="字号"
                value={clip.style.fontSize ?? 48}
                min={1}
                max={240}
                onChange={(fontSize) => onChange({ ...clip, style: { ...clip.style, fontSize } })}
              />
              <label className="nle-field">
                文字颜色{' '}
                <input
                  type="color"
                  value={clip.style.color ?? '#ffffff'}
                  onChange={(event) =>
                    onChange({ ...clip, style: { ...clip.style, color: event.target.value } })
                  }
                />
              </label>
              <label className="nle-field">
                描边颜色{' '}
                <input
                  type="color"
                  value={clip.style.outlineColor ?? '#000000'}
                  onChange={(event) =>
                    onChange({
                      ...clip,
                      style: { ...clip.style, outlineColor: event.target.value },
                    })
                  }
                />
              </label>
              <NumberField
                label="描边宽度"
                value={clip.style.outlineWidth ?? 2}
                min={0}
                step={0.5}
                onChange={(outlineWidth) =>
                  onChange({ ...clip, style: { ...clip.style, outlineWidth } })
                }
              />
              <NumberField
                label="横向位置"
                value={clip.style.x ?? 0.5}
                min={0}
                max={1}
                step={0.01}
                onChange={(x) => onChange({ ...clip, style: { ...clip.style, x } })}
              />
              <NumberField
                label="纵向位置"
                value={clip.style.y ?? 0.9}
                min={0}
                max={1}
                step={0.01}
                onChange={(y) => onChange({ ...clip, style: { ...clip.style, y } })}
              />
              <label className="nle-field">
                对齐
                <select
                  value={clip.style.alignment ?? 'center'}
                  onChange={(event) => {
                    const alignment =
                      event.target.value === 'left'
                        ? 'left'
                        : event.target.value === 'right'
                          ? 'right'
                          : 'center';
                    onChange({ ...clip, style: { ...clip.style, alignment } });
                  }}
                >
                  <option value="left">左对齐</option>
                  <option value="center">居中</option>
                  <option value="right">右对齐</option>
                </select>
              </label>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}

function MediaProperties({
  clip,
  track,
  asset,
  cursor,
  onChange,
  onCrop,
  cropOn,
}: {
  clip: MediaClip;
  track: TimelineTrack;
  asset?: EditorAsset;
  cursor: number;
  cropOn: boolean;
  onChange: (clip: MediaClip) => void;
  onCrop: () => void;
}) {
  const [path, setPath] = useState<KeyframePath>(track.type === 'audio' ? 'volume' : 'transform.x');
  const transform = clip.transform ?? defaultTransform;
  const local = Math.max(
    0,
    Math.min(Math.floor(mediaDuration(clip)), Math.round(cursor - clip.timelineStartMs)),
  );
  const base =
    path === 'volume'
      ? clip.volume
      : path === 'opacity'
        ? transform.opacity
        : (transform[path.slice(10) as keyof typeof transform] ?? 0);
  const points = clip.keyframes[path] ?? [];
  const previous =
    track.type === 'subtitle'
      ? undefined
      : track.clips
          .filter((entry) => entry.ref !== clip.ref && entry.timelineStartMs < clip.timelineStartMs)
          .sort((a, b) => b.timelineStartMs - a.timelineStartMs)[0];
  const changeKeys = (next: typeof points) =>
    onChange({
      ...clip,
      keyframes: { ...clip.keyframes, [path]: next.sort((a, b) => a.tMs - b.tMs) },
    });
  const setTransition = (type: MediaClip['transition']['type'], duration: number) => {
    if (!previous) return;
    const transitionDurationMs = type === 'CUT' ? 0 : duration;
    onChange({
      ...clip,
      transition: { type },
      transitionDurationMs,
      timelineStartMs: Math.round(clipEnd(previous) - transitionDurationMs),
    });
  };
  const setEffect = (index: number, value?: TimelineEffect) =>
    onChange({
      ...clip,
      effects: clip.effects.flatMap((effect, i) => (i !== index ? [effect] : value ? [value] : [])),
    });

  return (
    <>
      <NumberField
        label="时间线开始（ms）"
        value={clip.timelineStartMs}
        min={0}
        onChange={(timelineStartMs) => onChange({ ...clip, timelineStartMs })}
      />
      <NumberField
        label="源入点（ms）"
        value={clip.sourceInMs}
        min={0}
        onChange={(sourceInMs) => onChange({ ...clip, sourceInMs })}
      />
      <NumberField
        label="源出点（ms）"
        value={clip.sourceOutMs}
        min={1}
        max={asset?.durationMs ?? undefined}
        onChange={(sourceOutMs) => onChange({ ...clip, sourceOutMs })}
      />
      <NumberField
        label="速度"
        value={clip.speed}
        min={0.125}
        max={8}
        step={0.125}
        onChange={(speed) => onChange({ ...clip, speed })}
      />
      <NumberField
        label="音量"
        value={clip.volume}
        min={0}
        max={8}
        step={0.1}
        onChange={(volume) => onChange({ ...clip, volume })}
      />
      {track.type === 'video' && (
        <>
          <details open>
            <summary>变换与裁切</summary>
            {Object.entries(transform).map(([key, value]) => (
              <NumberField
                key={key}
                label={pathNames[`transform.${key}` as KeyframePath]}
                value={value}
                step={key === 'scale' || key === 'opacity' ? 0.05 : 1}
                onChange={(next) => onChange({ ...clip, transform: { ...transform, [key]: next } })}
              />
            ))}
            <div className="nle-inline">
              <button type="button" onClick={onCrop} aria-pressed={cropOn}>
                拖拽裁切
              </button>
              <button
                type="button"
                disabled={!clip.crop}
                onClick={() => onChange({ ...clip, crop: undefined })}
              >
                重置裁切
              </button>
            </div>
            {clip.crop &&
              Object.entries(clip.crop).map(([key, value]) => (
                <NumberField
                  key={key}
                  label={{ x: '裁切左侧', y: '裁切顶部', w: '裁切宽度', h: '裁切高度' }[key] ?? key}
                  value={value}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(next) => {
                    if (clip.crop) onChange({ ...clip, crop: { ...clip.crop, [key]: next } });
                  }}
                />
              ))}
          </details>
          <details>
            <summary>转场与特效</summary>
            <label className="nle-form-block">
              入场转场
              <select
                value={clip.transition.type}
                disabled={!previous}
                onChange={(event) => {
                  const type = transitionTypeSchema.parse(event.target.value);
                  const max = previous
                    ? Math.floor(Math.min(mediaDuration(previous), mediaDuration(clip)) - 1)
                    : 0;
                  setTransition(type, Math.min(400, max));
                }}
              >
                {transitionTypeSchema.options.map((type) => (
                  <option key={type} value={type} disabled={!availableTransitions.has(type)}>
                    {type in transitionNames
                      ? transitionNames[type as keyof typeof transitionNames]
                      : `${type} · 即将支持`}
                  </option>
                ))}
              </select>
            </label>
            {clip.transition.type !== 'CUT' && (
              <NumberField
                label="转场时长（ms）"
                value={clip.transitionDurationMs}
                min={1}
                onChange={(duration) => setTransition(clip.transition.type, duration)}
              />
            )}
            <label className="nle-form-block">
              添加特效
              <select
                value=""
                onChange={(event) =>
                  onChange({
                    ...clip,
                    effects: [...clip.effects, createEffect(event.target.value)],
                  })
                }
              >
                <option value="">选择特效</option>
                {effectTypes.map((type) => (
                  <option key={type} value={type} disabled={!availableEffects.has(type)}>
                    {type in effectNames
                      ? effectNames[type as keyof typeof effectNames]
                      : `${type} · 即将支持`}
                  </option>
                ))}
              </select>
            </label>
            {clip.effects.map((effect, index) => (
              <div key={`${effect.type}:${index}`} className="nle-effect">
                <strong>
                  {effectNames[effect.type as keyof typeof effectNames] ?? effect.type}
                </strong>
                <button type="button" onClick={() => setEffect(index)}>
                  移除
                </button>
                {effect.type === 'blur' && (
                  <NumberField
                    label="模糊半径"
                    value={effect.params.radius}
                    min={0}
                    max={100}
                    step={0.1}
                    onChange={(radius) => setEffect(index, { type: 'blur', params: { radius } })}
                  />
                )}
                {'amount' in effect.params && (
                  <NumberField
                    label="强度"
                    value={effect.params.amount}
                    step={0.05}
                    onChange={(amount) => {
                      const result = effectSchema.safeParse({
                        ...effect,
                        params: { ...effect.params, amount },
                      });
                      if (result.success) setEffect(index, result.data);
                    }}
                  />
                )}
              </div>
            ))}
          </details>
        </>
      )}
      <details>
        <summary>关键帧</summary>
        <label className="nle-form-block">
          属性
          <select
            value={path}
            onChange={(event) => setPath(keyframePathSchema.parse(event.target.value))}
          >
            {(track.type === 'audio'
              ? ['volume']
              : keyframePathSchema.options.filter(
                  (name) => name !== 'opacity' || clip.keyframes.opacity?.length,
                )
            ).map((key) => (
              <option key={key} value={key}>
                {pathNames[key as KeyframePath]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() =>
            changeKeys([
              ...points.filter((point) => point.tMs !== local),
              { tMs: local, v: evaluateKeyframes(points, local, base), easing: 'linear' },
            ])
          }
        >
          在 {local} ms 添加关键帧
        </button>
        {points.map((point, index) => (
          <div key={point.tMs} className="nle-keyframe">
            <NumberField
              label="相对时间（ms）"
              value={point.tMs}
              min={0}
              onChange={(tMs) =>
                changeKeys(points.map((p, i) => (i === index ? { ...p, tMs } : p)))
              }
            />
            <NumberField
              label="值"
              value={point.v}
              step={0.05}
              onChange={(v) => changeKeys(points.map((p, i) => (i === index ? { ...p, v } : p)))}
            />
            <select
              aria-label="关键帧插值"
              value={point.easing ?? 'linear'}
              onChange={(event) => {
                const easing =
                  event.target.value === 'hold'
                    ? 'hold'
                    : event.target.value === 'ease'
                      ? 'ease'
                      : 'linear';
                changeKeys(points.map((p, i) => (i === index ? { ...p, easing } : p)));
              }}
            >
              <option value="linear">线性</option>
              <option value="ease">缓动</option>
              <option value="hold">保持</option>
            </select>
            <button type="button" onClick={() => changeKeys(points.filter((_, i) => i !== index))}>
              删除关键帧
            </button>
          </div>
        ))}
      </details>
      {track.type === 'audio' && (
        <button type="button" disabled>
          轨道音量包络 · 即将支持
        </button>
      )}
    </>
  );
}
