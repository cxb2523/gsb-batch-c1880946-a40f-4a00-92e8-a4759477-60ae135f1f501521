import type { EditorAsset, MediaClip, Timeline } from '@video/contracts';
import { useEffect, useRef, useState } from 'react';

import { EditorPlayer } from './player-engine.js';

type Crop = NonNullable<MediaClip['crop']>;

export function EditorPreview({
  timeline,
  assets,
  time,
  playing,
  onTime,
  onPlay,
  selectedCrop,
  onCrop,
}: {
  timeline: Timeline;
  assets: Map<string, EditorAsset>;
  time: number;
  playing: boolean;
  onTime: (time: number) => void;
  onPlay: (value: boolean) => void;
  selectedCrop?: Crop;
  onCrop?: (crop: Crop) => void;
}) {
  const screen = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [safe, setSafe] = useState(false);
  const [grid, setGrid] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [warning, setWarning] = useState('');
  const [fit, setFit] = useState('fit');
  const [crop, setCrop] = useState<Crop>();
  const drag = useRef<{ corner: string; initial: Crop }>();
  const engine = useRef<EditorPlayer>();
  const repaint = useRef<() => void>(() => undefined);
  const props = useRef({ timeline, assets, time, playing, volume, onTime, onPlay });
  useEffect(() => {
    props.current = { timeline, assets, time, playing, volume, onTime, onPlay };
  }, [timeline, assets, time, playing, volume, onTime, onPlay]);

  useEffect(() => {
    const player = new EditorPlayer(() => repaint.current(), setWarning);
    engine.current = player;
    return () => {
      engine.current = undefined;
      player.close();
    };
  }, []);

  useEffect(() => {
    let animation = 0;
    let last = 0;
    let frameTime = props.current.time;
    let previous = performance.now();
    let drawnFrame = -1;
    let needsPaint = false;
    function paint() {
      const canvas = screen.current;
      if (canvas) {
        try {
          engine.current?.render(
            canvas,
            props.current.timeline,
            props.current.assets,
            frameTime,
            props.current.playing,
            props.current.volume,
          );
        } catch (failure) {
          setWarning(failure instanceof Error ? failure.message : '预览暂不可用');
        }
      }
    }
    repaint.current = () => {
      if (props.current.playing) {
        needsPaint = true;
        return;
      }
      if (animation) return;
      animation = requestAnimationFrame(() => {
        animation = 0;
        frameTime = props.current.time;
        paint();
      });
    };
    if (playing) {
      engine.current?.startAudio();
      const tick = (now: number) => {
        const { durationMs: duration, fps } = props.current.timeline;
        frameTime = Math.min(duration, frameTime + Math.min(100, now - previous));
        previous = now;
        const frame = Math.floor((frameTime * fps) / 1000);
        if (frame !== drawnFrame || needsPaint || frameTime >= duration) {
          drawnFrame = frame;
          needsPaint = false;
          paint();
        }
        if (now - last >= 67 || frameTime >= duration) {
          props.current.onTime(frameTime);
          last = now;
        }
        if (frameTime < duration) animation = requestAnimationFrame(tick);
        else props.current.onPlay(false);
      };
      animation = requestAnimationFrame(tick);
    } else repaint.current();
    return () => {
      cancelAnimationFrame(animation);
      repaint.current = () => undefined;
    };
  }, [playing]);

  useEffect(() => {
    if (!playing) repaint.current();
  }, [timeline, assets, time, volume, playing]);

  const scale = Math.min(1, 1280 / timeline.width, 720 / timeline.height);
  const visibleCrop = crop ?? selectedCrop;
  return (
    <section className="nle-monitor nle-panel" aria-label="预览播放器">
      <div className="nle-panel-title">
        <strong>画面预览</strong>
        <span>
          {timeline.width}×{timeline.height} · {timeline.fps} fps
        </span>
      </div>
      <div className={`nle-monitor-scroll nle-fit-${fit}`}>
        <div
          className="nle-screen"
          ref={frame}
          style={{
            aspectRatio: `${timeline.width} / ${timeline.height}`,
            width: fit === 'actual' ? timeline.width : undefined,
          }}
        >
          <canvas
            ref={screen}
            width={Math.max(2, Math.round(scale * timeline.width))}
            height={Math.max(2, Math.round(scale * timeline.height))}
            aria-label="时间线画面"
          />
          {!timeline.durationMs && <div className="nle-screen-hint">加入精选素材开始剪辑</div>}
          {safe && <div className="nle-safe" />}
          {grid && <div className="nle-guide-grid" />}
          {!playing && visibleCrop && onCrop && (
            <div
              className="nle-crop"
              style={{
                left: `${visibleCrop.x * 100}%`,
                top: `${visibleCrop.y * 100}%`,
                width: `${visibleCrop.w * 100}%`,
                height: `${visibleCrop.h * 100}%`,
              }}
            >
              {['tl', 'tr', 'bl', 'br'].map((corner) => (
                <button
                  key={corner}
                  type="button"
                  className={`nle-crop-${corner}`}
                  aria-label={`调整裁切角 ${corner}`}
                  onPointerDown={(event) => {
                    drag.current = { corner, initial: visibleCrop };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const active = drag.current;
                    const bounds = frame.current?.getBoundingClientRect();
                    if (!active || !bounds) return;
                    const [x, y] = [
                      (event.clientX - bounds.left) / bounds.width,
                      (event.clientY - bounds.top) / bounds.height,
                    ];
                    const initial = active.initial;
                    const left = active.corner.endsWith('l')
                      ? Math.max(0, Math.min(x, initial.x + initial.w - 0.02))
                      : initial.x;
                    const right = active.corner.endsWith('r')
                      ? Math.min(1, Math.max(x, initial.x + 0.02))
                      : initial.x + initial.w;
                    const top = active.corner.startsWith('t')
                      ? Math.max(0, Math.min(y, initial.y + initial.h - 0.02))
                      : initial.y;
                    const bottom = active.corner.startsWith('b')
                      ? Math.min(1, Math.max(y, initial.y + 0.02))
                      : initial.y + initial.h;
                    setCrop({ x: left, y: top, w: right - left, h: bottom - top });
                  }}
                  onPointerUp={() => {
                    if (crop && drag.current) onCrop(crop);
                    drag.current = undefined;
                    setCrop(undefined);
                  }}
                  onPointerCancel={() => {
                    drag.current = undefined;
                    setCrop(undefined);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="nle-monitor-controls">
        <button
          type="button"
          className="nle-play"
          onClick={() => {
            if (!playing) engine.current?.startAudio();
            onPlay(!playing);
          }}
          disabled={!timeline.durationMs}
        >
          {playing ? '暂停' : '播放'}
        </button>
        <label>
          监听{' '}
          <input
            type="range"
            aria-label="监听音量"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
          />
        </label>
        <button type="button" onClick={() => setVolume(volume ? 0 : 0.8)} aria-pressed={!volume}>
          静音
        </button>
        <select value={fit} aria-label="预览缩放" onChange={(event) => setFit(event.target.value)}>
          <option value="fit">适应窗口</option>
          <option value="width">适应宽度</option>
          <option value="actual">100%</option>
        </select>
        <button type="button" onClick={() => setSafe(!safe)} aria-pressed={safe}>
          安全区
        </button>
        <button type="button" onClick={() => setGrid(!grid)} aria-pressed={grid}>
          网格
        </button>
        <button
          type="button"
          onClick={() =>
            void frame.current
              ?.requestFullscreen()
              .catch(() => setWarning('当前浏览器无法打开全屏'))
          }
        >
          全屏
        </button>
      </div>
      {warning && (
        <p role="status" className="nle-alert">
          {warning}
        </p>
      )}
    </section>
  );
}
