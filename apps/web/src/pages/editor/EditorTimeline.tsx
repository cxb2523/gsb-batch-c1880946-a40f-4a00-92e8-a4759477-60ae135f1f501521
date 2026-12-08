import {
  type EditorAsset,
  type Timeline,
  type TimelineTrack,
  clipEnd,
  clipStart,
  orderedTracks,
} from '@video/contracts';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { NumberField } from './EditorInspector.js';
import { type WorkClip, computeSnap, reposition, snapFrame, trimClip } from './timeline-actions.js';

export const editorAssetDrag = 'application/x-videosystem-editor-asset';
const laneNames = { video: '视频', audio: '音频', subtitle: '字幕' };

type Drag = { clip: WorkClip; track: TimelineTrack; edge: 'move' | 'left' | 'right'; x: number };
type Trace = { clip: WorkClip; track: string; line?: number };

export function timeLabel(ms: number, fps: number) {
  const frame = Math.round((ms * fps) / 1000);
  const format = (n: number) => String(n).padStart(2, '0');
  return `${format(Math.floor(ms / 3600000))}:${format(Math.floor(ms / 60000) % 60)}:${format(Math.floor(ms / 1000) % 60)}:${format(frame % Math.round(fps))}`;
}

export function EditorTimeline({
  timeline,
  assets,
  time,
  selected,
  activeTrack,
  editable,
  scale,
  snap,
  onScale,
  onTogglePlayback,
  onTime,
  onSelect,
  onMove,
  onDrop,
  onTrack,
  onOrder,
  onRemoveTrack,
}: {
  timeline: Timeline;
  assets: Map<string, EditorAsset>;
  time: number;
  selected?: string;
  activeTrack?: string;
  editable: boolean;
  scale: number;
  snap: boolean;
  onScale: (factor: number) => void;
  onTogglePlayback: () => void;
  onTime: (value: number) => void;
  onSelect: (track: string, clip?: string) => void;
  onMove: (track: string, clip: WorkClip) => void;
  onDrop: (track: string, asset: string, time: number) => void;
  onTrack: (track: TimelineTrack) => void;
  onOrder: (track: TimelineTrack, direction: number) => void;
  onRemoveTrack: (track: TimelineTrack) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>();
  const pan = useRef<number>();
  const space = useRef<{ moved: boolean }>();
  const lastScale = useRef(scale);
  const tracing = useRef<Trace>();
  const [trace, setTrace] = useState<Trace>();
  const [scrollX, setScrollX] = useState(0);
  const [timelineWidth, setTimelineWidth] = useState(0);
  const tracks = orderedTracks(timeline.tracks);
  const laneSize = Math.max(timelineWidth - 174, (timeline.durationMs + 5000) * scale, 820);
  const tickStep = scale > 0.14 ? 500 : scale > 0.055 ? 1000 : scale > 0.024 ? 2000 : 5000;
  const firstTick = Math.max(0, Math.floor(scrollX / (tickStep * scale)) - 1);
  const tickCount = Math.min(80, Math.ceil((timelineWidth || 1200) / (tickStep * scale)) + 3);

  useLayoutEffect(() => {
    if (scroll.current && lastScale.current !== scale) {
      const visibleStart = scroll.current.scrollLeft;
      const anchor = Math.max(
        0,
        Math.min(scroll.current.clientWidth - 174, time * lastScale.current - visibleStart),
      );
      scroll.current.scrollLeft = Math.max(0, time * scale - anchor);
      lastScale.current = scale;
    }
  }, [scale, time]);

  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setTimelineWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        onScale(event.deltaY < 0 ? 1.2 : 1 / 1.2);
      } else if (event.shiftKey) {
        event.preventDefault();
        node.scrollLeft += event.deltaY;
      }
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [onScale]);

  function timeAt(clientX: number, target: HTMLElement) {
    return snapFrame((clientX - target.getBoundingClientRect().left) / scale, timeline.fps);
  }

  function start(
    event: PointerEvent<HTMLElement>,
    track: TimelineTrack,
    clip: WorkClip,
    edge: Drag['edge'],
  ) {
    event.stopPropagation();
    if (space.current || event.altKey || event.button === 1) {
      pan.current = event.clientX;
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    onSelect(track.id, clip.ref);
    if (!editable || track.locked || event.button !== 0) return;
    const mode = edge === 'move' && (event.ctrlKey || event.metaKey) ? 'left' : edge;
    drag.current = { clip, track, edge: mode, x: event.clientX };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLElement>) {
    if (pan.current !== undefined && scroll.current) {
      if (space.current) space.current.moved ||= Math.abs(pan.current - event.clientX) > 1;
      scroll.current.scrollLeft += pan.current - event.clientX;
      pan.current = event.clientX;
      return;
    }
    const active = drag.current;
    if (!active || Math.abs(event.clientX - active.x) < 2) return;
    const delta = (event.clientX - active.x) / scale;
    const laneId =
      active.edge === 'move'
        ? document
            .elementFromPoint(event.clientX, event.clientY)
            ?.closest<HTMLElement>('[data-editor-track]')?.dataset.editorTrack
        : undefined;
    const target =
      tracks.find(
        (track) => track.id === laneId && track.type === active.track.type && !track.locked,
      ) ?? active.track;
    const startMs = clipStart(active.clip);
    const endMs = clipEnd(active.clip);
    const left = active.edge === 'right' ? startMs : startMs + delta;
    const right = active.edge === 'left' ? endMs : endMs + delta;
    const anchor = active.edge === 'left' ? left : right;
    const guide = snap
      ? computeSnap(
          active.edge === 'move' ? left : anchor,
          active.edge === 'move' ? right : anchor,
          time,
          target,
          active.clip.ref,
          scale,
        )
      : undefined;
    const moving = snapFrame(
      (active.edge === 'move' ? left : anchor) + (guide?.delta ?? 0),
      timeline.fps,
    );
    const sourceLimit =
      'assetId' in active.clip
        ? (assets.get(active.clip.assetId)?.durationMs ?? 14400000)
        : 14400000;
    const clip =
      active.edge === 'move'
        ? reposition(active.clip, moving)
        : trimClip(active.clip, active.edge, moving, timeline.fps, sourceLimit);
    const next = { clip, track: target.id, line: guide?.position };
    tracing.current = next;
    setTrace(next);
  }

  function finish(commit: boolean) {
    pan.current = undefined;
    if (!drag.current) return;
    const latest = tracing.current;
    drag.current = undefined;
    tracing.current = undefined;
    setTrace(undefined);
    if (commit && latest) onMove(latest.track, latest.clip);
  }

  return (
    <section className="nle-panel nle-timeline" aria-label="多轨时间线">
      <div
        className="nle-timeline-scroll"
        ref={scroll}
        tabIndex={0}
        onScroll={(event) => setScrollX(event.currentTarget.scrollLeft)}
        onKeyDown={(event) => {
          if (
            event.key !== ' ' ||
            !(event.target instanceof HTMLElement) ||
            event.target.closest('button,input,summary,select')
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) space.current = { moved: false };
        }}
        onKeyUp={(event) => {
          if (event.key !== ' ' || !space.current) return;
          event.preventDefault();
          if (!space.current.moved) onTogglePlayback();
          space.current = undefined;
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) space.current = undefined;
        }}
        onPointerMove={move}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
      >
        <div className="nle-timeline-content" style={{ width: laneSize + 174 }}>
          <div className="nle-timeline-row nle-timeline-ruler">
            <div className="nle-track-head">
              <strong>{timeLabel(time, timeline.fps)}</strong>
              <small>{tracks.length} 轨</small>
            </div>
            <div
              className="nle-ruler"
              ref={ruler}
              aria-label="时间标尺"
              onPointerDown={(event) => {
                if (event.button === 1 || event.altKey || space.current)
                  pan.current = event.clientX;
                else onTime(timeAt(event.clientX, event.currentTarget));
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                if (pan.current === undefined) onTime(timeAt(event.clientX, event.currentTarget));
              }}
              onPointerUp={() => {
                pan.current = undefined;
              }}
              onPointerCancel={() => {
                pan.current = undefined;
              }}
            >
              {Array.from({ length: tickCount }, (_, index) => (firstTick + index) * tickStep)
                .filter((tick) => tick * scale <= laneSize)
                .map((tick) => (
                  <span
                    key={tick}
                    className="nle-tick"
                    style={{ left: tick * scale }}
                  >{`${(tick / 1000).toFixed(tickStep < 1000 ? 1 : 0)}s`}</span>
                ))}
              <span className="nle-cursor" style={{ left: time * scale }} />
            </div>
          </div>
          {tracks.map((track, index) => (
            <div className="nle-timeline-row" key={track.id} data-active={track.id === activeTrack}>
              <div className="nle-track-head" data-kind={track.type}>
                <button
                  type="button"
                  onClick={() => onSelect(track.id)}
                  aria-pressed={track.id === activeTrack}
                >
                  {laneNames[track.type]}{' '}
                  {tracks.slice(0, index + 1).filter((entry) => entry.type === track.type).length}
                </button>
                <details className="nle-track-settings">
                  <summary aria-label={`${laneNames[track.type]}轨设置`}>···</summary>
                  <div
                    className="nle-track-menu"
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <label>
                      <input
                        type="checkbox"
                        checked={track.locked}
                        disabled={!editable}
                        onChange={(event) => onTrack({ ...track, locked: event.target.checked })}
                      />{' '}
                      锁定
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={track.visible}
                        disabled={!editable || track.locked}
                        onChange={(event) => onTrack({ ...track, visible: event.target.checked })}
                      />{' '}
                      可见
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={track.muted}
                        disabled={!editable || track.locked}
                        onChange={(event) => onTrack({ ...track, muted: event.target.checked })}
                      />{' '}
                      静音
                    </label>
                    {track.type === 'video' && (
                      <label className="nle-field">
                        混合模式
                        <select
                          value={track.blendMode}
                          disabled={!editable || track.locked}
                          onChange={(event) => {
                            const mode = (
                              ['NORMAL', 'ADD', 'SCREEN', 'MULTIPLY', 'OVERLAY'] as const
                            ).find((entry) => entry === event.target.value);
                            if (mode) onTrack({ ...track, blendMode: mode });
                          }}
                        >
                          <option value="NORMAL">正常</option>
                          <option value="ADD">相加</option>
                          <option value="SCREEN">滤色</option>
                          <option value="MULTIPLY">正片叠底</option>
                          <option value="OVERLAY">叠加</option>
                        </select>
                      </label>
                    )}
                    {track.type === 'audio' && editable && !track.locked && (
                      <>
                        <NumberField
                          label="增益（dB）"
                          value={track.gain}
                          min={-60}
                          max={24}
                          onChange={(gain) => onTrack({ ...track, gain })}
                        />
                        <NumberField
                          label="声像"
                          value={track.pan}
                          min={-1}
                          max={1}
                          step={0.1}
                          onChange={(panValue) => onTrack({ ...track, pan: panValue })}
                        />
                      </>
                    )}
                    <div className="nle-inline">
                      <button
                        type="button"
                        disabled={!editable || track.locked || index === 0}
                        onClick={() => onOrder(track, -1)}
                      >
                        上移
                      </button>
                      <button
                        type="button"
                        disabled={!editable || track.locked || index === tracks.length - 1}
                        onClick={() => onOrder(track, 1)}
                      >
                        下移
                      </button>
                      <button
                        type="button"
                        disabled={!editable || track.locked}
                        onClick={() => onRemoveTrack(track)}
                      >
                        删除轨道
                      </button>
                    </div>
                  </div>
                </details>
              </div>
              <div
                className="nle-lane"
                data-editor-track={track.id}
                data-kind={track.type}
                onClick={(event) => {
                  if (event.target !== event.currentTarget) return;
                  onSelect(track.id);
                  onTime(timeAt(event.clientX, event.currentTarget));
                }}
                onDragOver={(event) => {
                  if (
                    editable &&
                    !track.locked &&
                    track.type !== 'subtitle' &&
                    event.dataTransfer.types.includes(editorAssetDrag)
                  )
                    event.preventDefault();
                }}
                onDrop={(event) => {
                  const asset = event.dataTransfer.getData(editorAssetDrag);
                  if (!asset || !editable || track.locked) return;
                  event.preventDefault();
                  const dropped = timeAt(event.clientX, event.currentTarget);
                  onDrop(track.id, asset, Math.abs(dropped - time) * scale < 12 ? time : dropped);
                }}
              >
                {track.clips.map((clip) => {
                  const asset = 'assetId' in clip ? assets.get(clip.assetId) : undefined;
                  const name = 'text' in clip ? clip.text : (asset?.name ?? '未加载素材');
                  const picture = track.type === 'audio' ? asset?.waveformUrl : asset?.thumbnailUrl;
                  const moving = trace?.clip.ref === clip.ref;
                  const display = moving && trace ? trace.clip : clip;
                  return (
                    <div
                      role="button"
                      tabIndex={0}
                      key={clip.ref}
                      className="nle-clip"
                      aria-label={name}
                      aria-pressed={selected === clip.ref}
                      data-kind={track.type}
                      data-moving={moving && trace?.track !== track.id}
                      style={{
                        left: clipStart(display) * scale,
                        width: Math.max(12, (clipEnd(display) - clipStart(display)) * scale),
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') onSelect(track.id, clip.ref);
                      }}
                      onPointerDown={(event) => start(event, track, clip, 'move')}
                    >
                      {picture && (
                        <div
                          className="nle-clip-image"
                          style={{ backgroundImage: `url(${JSON.stringify(picture)})` }}
                        />
                      )}
                      <span className="nle-clip-text">{name}</span>
                      {'assetId' in clip && clip.transitionDurationMs > 0 && (
                        <span
                          className="nle-transition"
                          style={{ width: clip.transitionDurationMs * scale }}
                        />
                      )}
                      {editable && !track.locked && (
                        <>
                          <span
                            className="nle-trim nle-trim-left"
                            title="修剪入点"
                            onPointerDown={(event) => start(event, track, clip, 'left')}
                          />
                          <span
                            className="nle-trim nle-trim-right"
                            title="修剪出点"
                            onPointerDown={(event) => start(event, track, clip, 'right')}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
                {trace?.track === track.id &&
                  !track.clips.some((entry) => entry.ref === trace.clip.ref) && (
                    <div
                      className="nle-clip nle-ghost"
                      style={{
                        left: clipStart(trace.clip) * scale,
                        width: (clipEnd(trace.clip) - clipStart(trace.clip)) * scale,
                      }}
                    >
                      移至此轨
                    </div>
                  )}
                <span className="nle-playhead" style={{ left: time * scale }} />
                {trace?.line !== undefined && (
                  <span className="nle-snap" style={{ left: trace.line * scale }} />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
