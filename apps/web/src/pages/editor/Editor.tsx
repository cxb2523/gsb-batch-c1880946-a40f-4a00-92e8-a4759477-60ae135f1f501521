import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type EditorAsset,
  type TimelineTrack,
  type VersionDto,
  clipEnd,
  clipStart,
  editorTrackLimits,
  idSchema,
  orderedTracks,
} from '@video/contracts';
import { Alert, App, Empty, Modal, Spin } from 'antd';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import {
  getEditorLock,
  getRender,
  getSnapshot,
  getVersion,
  heartbeat,
  listPicked,
  listSnapshots,
  releaseEditor,
  rollbackSnapshot,
  submitRender,
} from '../../api/modules/editor.js';
import { useSession } from '../../auth/session.js';
import { EditorInspector } from './EditorInspector.js';
import { EditorPreview } from './EditorPreview.js';
import { EditorTimeline, editorAssetDrag, timeLabel } from './EditorTimeline.js';
import {
  type WorkClip,
  addAsset,
  addCaption,
  addTrack,
  pasteClip,
  readSrt,
  removeClip,
  replaceClip,
  snapFrame,
  splitClip,
  trimClip,
  withTracks,
} from './timeline-actions.js';
import { useTimelineDraft } from './useTimelineDraft.js';

import './editor.css';

const stateText = {
  saved: '已保存',
  dirty: '本地草稿',
  saving: '正在保存',
  error: '保存失败',
  conflict: '有新版本',
};
const help = [
  ['空格', '播放 / 暂停'],
  [', / .', '上一帧 / 下一帧'],
  ['Home / End', '起点 / 终点'],
  ['↑ / ↓', '上一 / 下一片段'],
  ['S / I / O', '分割 / 修剪入点 / 修剪出点'],
  ['Delete / Backspace', '删除'],
  ['Ctrl/⌘ + Z', '撤销'],
  ['Ctrl/⌘ + Shift + Z', '重做'],
  ['Ctrl/⌘ + C / V', '复制 / 粘贴'],
  ['Ctrl/⌘ + Shift + S', '切换磁吸'],
  ['+ / − 或 Ctrl/⌘ + 滚轮', '缩放时间线'],
  ['Shift + 滚轮或空格 + 拖标尺', '横向滚动'],
  ['F / Esc / ?', '搜索 / 取消选择 / 快捷键帮助'],
];

export function Editor() {
  const params = useParams();
  const id = idSchema.safeParse(params.vid);
  const project = idSchema.safeParse(params.id);
  const user = useSession()?.user;
  const version = useQuery({
    queryKey: ['edit-version', id.data],
    queryFn: () => getVersion(id.data ?? ''),
    enabled: id.success && project.success,
    refetchOnWindowFocus: false,
  });
  if (!id.success || !project.success) return <Alert type="error" message="剪辑版本不存在" />;
  if (version.isPending) return <Spin aria-label="正在打开剪辑器" />;
  if (version.isError || version.data.projectId !== project.data || !user)
    return (
      <Alert
        type="error"
        message={version.isError ? errorMessage(version.error) : '剪辑版本不存在'}
      />
    );
  return (
    <Studio
      key={`${user.id}:${id.data}`}
      version={version.data}
      user={user.id}
      editable={
        user.permissions.includes('version:edit') &&
        version.data.status === 'IN_PROGRESS' &&
        !['INTERNAL_REVIEW', 'APPROVING'].includes(version.data.productionStage) &&
        !version.data.lockedAt
      }
      exportable={
        user.permissions.includes('version:export') &&
        !version.data.lockedAt &&
        version.data.status === 'IN_PROGRESS'
      }
    />
  );
}

function Studio({
  version,
  user,
  editable,
  exportable,
}: {
  version: VersionDto;
  user: string;
  editable: boolean;
  exportable: boolean;
}) {
  const { id, projectId } = version;
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const onSaved = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['edit-snapshots', id] });
  }, [id, queryClient]);
  const draft = useTimelineDraft({
    id,
    user,
    original: version.timeline,
    updatedAt: version.updatedAt,
    edit: editable,
    onSaved,
  });
  const { timeline } = draft;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [trackId, setTrack] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [scale, setScale] = useState(0.09);
  const [snap, setSnap] = useState(true);
  const [crop, setCrop] = useState(false);
  const [showHelp, setHelp] = useState(false);
  const [history, setHistory] = useState(false);
  const [comparison, setComparison] = useState<Awaited<ReturnType<typeof getSnapshot>>>();
  const [renderJob, setRenderJob] = useState<string>();
  const [showRender, setShowRender] = useState(false);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [bin, setBin] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const searchBox = useRef<HTMLInputElement>(null);
  const clipboard = useRef<{ track: TimelineTrack['type']; clip: WorkClip }>();
  const section = useRef<HTMLElement>(null);
  const [otherWriter, setOther] = useState('');

  useEffect(() => {
    let live = true;
    const refresh = (phase: 'lock' | 'heartbeat') => {
      void (editable ? heartbeat(id, phase) : getEditorLock(id))
        .then((lock) => {
          if (live)
            setOther(!lock || lock.userId === user ? '' : (lock.displayName ?? '另一位用户'));
        })
        .catch(() => {
          if (live) setOther('');
        });
    };
    refresh('lock');
    const timer = window.setInterval(() => refresh('heartbeat'), 30000);
    return () => {
      live = false;
      window.clearInterval(timer);
      if (editable) void releaseEditor(id).catch(() => undefined);
    };
  }, [editable, id, user]);

  const pool = useQuery({
    queryKey: ['edit-picked', id, page, search, tag, bin, typeFilter],
    queryFn: ({ signal }) =>
      listPicked(
        id,
        {
          page,
          pageSize: 24,
          keyword: search || undefined,
          tag: tag || undefined,
          bin: bin || undefined,
          type: typeFilter ? (typeFilter as EditorAsset['type']) : undefined,
        },
        signal,
      ),
    refetchInterval: 240000,
    staleTime: 200000,
  });
  const referenced = useMemo(
    () =>
      [
        ...new Set(
          timeline.tracks.flatMap((track) =>
            track.type === 'subtitle' ? [] : track.clips.map((clip) => clip.assetId),
          ),
        ),
      ].sort(),
    [timeline],
  );
  const assetsQueries = useQueries({
    queries: Array.from({ length: Math.ceil(referenced.length / 80) }, (_, index) => {
      const ids = referenced.slice(index * 80, (index + 1) * 80).join(',');
      return {
        queryKey: ['edit-assets', id, ids],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          listPicked(id, { pageSize: 80, ids }, signal),
        staleTime: 200000,
        refetchInterval: 240000,
      };
    }),
  });
  const assets = new Map<string, EditorAsset>(
    [...assetsQueries.flatMap((query) => query.data?.items ?? []), ...(pool.data?.items ?? [])].map(
      (asset) => [asset.id, asset],
    ),
  );
  const track =
    timeline.tracks.find((entry) => entry.id === trackId) ?? orderedTracks(timeline.tracks)[0];
  const current = timeline.tracks
    .flatMap((entry) => entry.clips.map((clip) => ({ clip, track: entry })))
    .find(({ clip }) => clip.ref === selected);
  const currentAsset =
    current && 'assetId' in current.clip ? assets.get(current.clip.assetId) : undefined;
  const render = useQuery({
    queryKey: ['edit-render', id, renderJob],
    enabled: Boolean(renderJob),
    queryFn: () => getRender(id, renderJob ?? ''),
    refetchInterval: ({ state }) =>
      state.data?.status === 'QUEUED' || state.data?.status === 'RUNNING' ? 1250 : false,
  });
  const snapshots = useQuery({
    queryKey: ['edit-snapshots', id],
    enabled: history,
    queryFn: () => listSnapshots(id),
  });
  const renderAction = useMutation({
    mutationFn: async (kind: 'preview' | 'export') => {
      if (!(await draft.flush())) throw new Error('请先处理保存错误或版本冲突');
      return submitRender(
        id,
        kind,
        Math.min(Math.floor(time), Math.max(0, timeline.durationMs - 1)),
      );
    },
    onSuccess: (job) => {
      queryClient.setQueryData(['edit-render', id, job.id], job);
      setRenderJob(job.id);
      setShowRender(true);
    },
    onError: (error) => {
      void message.error(errorMessage(error));
    },
  });

  function act(operation: () => void) {
    if (!editable) return;
    try {
      operation();
    } catch (error) {
      const reason =
        error instanceof Error && !error.message.startsWith('[')
          ? error.message
          : '修改超出当前属性的有效范围';
      void message.error(reason);
    }
  }
  function choose(nextTrack: string, ref?: string) {
    setTrack(nextTrack);
    setSelected(ref);
    setCrop(false);
  }
  function seek(value: number) {
    setPlaying(false);
    setTime(Math.min(timeline.durationMs, snapFrame(value, timeline.fps)));
  }
  function play(value: boolean) {
    if (!timeline.durationMs) return;
    if (value && time >= timeline.durationMs) setTime(0);
    setPlaying(value);
  }
  function editClip(target: string, clip: WorkClip) {
    act(() => {
      draft.update(replaceClip(timeline, target, clip, clip.ref));
      setTrack(target);
      setSelected(clip.ref);
    });
  }
  function insert(target: string, assetId: string, position: number) {
    act(() => {
      const asset = assets.get(assetId);
      const lane = timeline.tracks.find((entry) => entry.id === target);
      if (!asset || !lane) throw new Error('找不到素材或目标轨道');
      const added = addAsset(timeline, lane, asset, position);
      draft.update(added.next);
      choose(lane.id, added.ref);
    });
  }
  function remove() {
    if (current)
      act(() => {
        draft.update(removeClip(timeline, current.track, current.clip.ref));
        setSelected(undefined);
      });
  }
  function split() {
    const found =
      current && clipStart(current.clip) <= time && clipEnd(current.clip) > time
        ? current
        : track?.clips.find((clip) => clipStart(clip) <= time && clipEnd(clip) > time);
    if (!found) return;
    const item = 'clip' in found ? found : track ? { track, clip: found } : null;
    if (item)
      act(() => {
        const result = splitClip(timeline, item.track, item.clip, time);
        draft.update(result.next);
        choose(item.track.id, result.ref);
      });
  }
  function paste() {
    if (!clipboard.current || !track) return;
    const { clip, track: kind } = clipboard.current;
    if (kind !== track.type) {
      void message.warning('请选择匹配的目标轨道');
      return;
    }
    act(() => {
      const result = pasteClip(timeline, track, clip, time);
      draft.update(result.next);
      choose(track.id, result.ref);
    });
  }
  const zoom = useCallback((factor: number) => {
    setScale((previous) => Math.max(0.012, Math.min(0.45, previous * factor)));
  }, []);
  function reorder(entry: TimelineTrack, direction: number) {
    act(() => {
      const tracks = orderedTracks(timeline.tracks);
      const index = tracks.findIndex((lane) => lane.id === entry.id);
      const target = tracks[index + direction];
      if (!target) return;
      tracks[index] = target;
      tracks[index + direction] = entry;
      draft.update(
        withTracks(
          timeline,
          tracks.map((lane, order) => ({ ...lane, order })),
        ),
      );
    });
  }
  function newTrack(kind: TimelineTrack['type']) {
    act(() => {
      const next = addTrack(timeline, kind);
      draft.update(next);
      const last = next.tracks.at(-1);
      if (last) choose(last.id);
    });
  }
  function subtitleTrack(): TimelineTrack | undefined {
    return track?.type === 'subtitle'
      ? track
      : timeline.tracks.find((lane) => lane.type === 'subtitle' && !lane.locked);
  }
  function addSubtitle() {
    act(() => {
      const lane = subtitleTrack();
      if (!lane) throw new Error('请先添加一条字幕轨');
      const result = addCaption(timeline, lane, time);
      draft.update(result.next);
      choose(lane.id, result.ref);
    });
  }
  async function importSrt(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      void message.error('SRT 不能超过 2 MB');
      return;
    }
    const source = await file.text().catch(() => null);
    if (source === null) {
      void message.error('无法读取 SRT 文件');
      return;
    }
    act(() => {
      const lane = subtitleTrack();
      if (lane?.type !== 'subtitle' || lane.locked) throw new Error('请先选择未锁定的字幕轨');
      const clips = readSrt(source);
      draft.update(
        withTracks(
          timeline,
          timeline.tracks.map((entry) =>
            entry.id === lane.id ? { ...lane, clips: [...lane.clips, ...clips] } : entry,
          ),
        ),
      );
      choose(lane.id, clips[0]?.ref);
    });
  }
  async function restore(sid: string) {
    if (!(await draft.flush())) return;
    try {
      const item = await getSnapshot(id, sid);
      const result = await rollbackSnapshot(id, sid, draft.revision());
      draft.load(item.timeline, result.updatedAt);
      setComparison(undefined);
      seek(0);
      onSaved();
    } catch (failure) {
      void message.error(errorMessage(failure));
    }
  }

  function keys(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      (event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]'))
    )
      return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.shiftKey && key === 's') setSnap((value) => !value);
    else if (ctrl && key === 'z') {
      if (event.shiftKey) draft.redo();
      else draft.undo();
    } else if (ctrl && key === 'y') draft.redo();
    else if (ctrl && key === 'c' && current)
      clipboard.current = { clip: current.clip, track: current.track.type };
    else if (ctrl && key === 'v') paste();
    else if (ctrl) return;
    else if (key === ' ' && !(event.target instanceof HTMLButtonElement)) play(!playing);
    else if (key === ',' || key === '.')
      seek(
        ((Math.round((time * timeline.fps) / 1000) + (key === ',' ? -1 : 1)) * 1000) / timeline.fps,
      );
    else if (key === 'home') seek(0);
    else if (key === 'end') seek(timeline.durationMs);
    else if (key === 'arrowup' || key === 'arrowdown') {
      const cuts = timeline.tracks
        .flatMap((lane) => lane.clips.map(clipStart))
        .sort((a, b) => a - b);
      seek(
        key === 'arrowup'
          ? (cuts.filter((cut) => cut < time).at(-1) ?? 0)
          : (cuts.find((cut) => cut > time) ?? timeline.durationMs),
      );
    } else if (key === 's') split();
    else if (key === 'delete' || key === 'backspace') remove();
    else if (key === '+' || key === '=') zoom(1.2);
    else if (key === '-') zoom(1 / 1.2);
    else if ((key === 'i' || key === 'o') && current)
      editClip(
        current.track.id,
        trimClip(
          current.clip,
          key === 'i' ? 'left' : 'right',
          time,
          timeline.fps,
          currentAsset?.durationMs ?? 14400000,
        ),
      );
    else if (key === 'f') searchBox.current?.focus();
    else if (key === 'escape') {
      setSelected(undefined);
      setCrop(false);
    } else if (key === '?') setHelp(true);
    else return;
    event.preventDefault();
  }

  const cropValue =
    crop && editable && current?.track.type === 'video' && current.clip && 'assetId' in current.clip
      ? (current.clip.crop ?? { x: 0, y: 0, w: 1, h: 1 })
      : undefined;
  const options = ['VIDEO', 'AUDIO', 'IMAGE'] as const;
  return (
    <section ref={section} className="nle" tabIndex={-1} onKeyDown={keys} aria-label="在线剪辑器">
      <header className="nle-header">
        <div>
          <Link to={`/projects/${projectId}/versions`}>‹ 项目版本</Link>
          <h2>{version.title}</h2>
        </div>
        <div className="nle-header-actions">
          <span className="nle-save" data-state={draft.state} role="status">
            {editable ? stateText[draft.state] : '只读版本'}
          </span>
          <button type="button" onClick={() => setHistory(true)}>
            历史
          </button>
          <button type="button" onClick={() => setHelp(true)} aria-label="快捷键帮助">
            ?
          </button>
          <button
            type="button"
            disabled={!editable || !timeline.durationMs || renderAction.isPending}
            onClick={() => renderAction.mutate('preview')}
          >
            服务端预览
          </button>
          {exportable && (
            <button
              type="button"
              className="nle-primary"
              disabled={!timeline.durationMs || renderAction.isPending}
              onClick={() => renderAction.mutate('export')}
            >
              导出 MP4
            </button>
          )}
          {renderJob && (
            <button type="button" onClick={() => setShowRender(true)}>
              查看渲染任务
            </button>
          )}
        </div>
      </header>
      {otherWriter && (
        <div className="nle-alert" role="status">
          {otherWriter} 正在编辑。保存前会检查版本冲突。
        </div>
      )}
      {draft.storageError && (
        <div className="nle-alert" role="alert">
          浏览器无法留存本地草稿，请等待保存完成再离开。
        </div>
      )}
      {draft.problem && (
        <div className="nle-alert nle-inline" role="alert">
          {draft.problem}
          {draft.state === 'conflict' ? (
            <>
              <button
                type="button"
                onClick={() =>
                  void draft.resolve(false).catch((error) => message.error(errorMessage(error)))
                }
              >
                载入服务器版本
              </button>
              <button
                type="button"
                onClick={() =>
                  void draft.resolve(true).catch((error) => message.error(errorMessage(error)))
                }
              >
                保留并提交草稿
              </button>
            </>
          ) : (
            <button type="button" onClick={() => void draft.flush()}>
              重试保存
            </button>
          )}
        </div>
      )}
      <div className="nle-workspace">
        <section className="nle-panel nle-assets" aria-label="精选素材池">
          <div className="nle-panel-title">
            <strong>精选素材</strong>
            <span>{pool.data?.total ?? 0} 项</span>
          </div>
          <input
            ref={searchBox}
            type="search"
            aria-label="搜索精选素材"
            placeholder="搜索素材（F）"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <div className="nle-asset-filters">
            <select
              aria-label="筛选素材类型"
              value={typeFilter}
              onChange={(event) => {
                setTypeFilter(event.target.value);
                setPage(1);
              }}
            >
              <option value="">全部类型</option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option === 'VIDEO' ? '视频' : option === 'AUDIO' ? '音频' : '图片'}
                </option>
              ))}
            </select>
            <input
              aria-label="筛选素材标签"
              placeholder="标签"
              value={tag}
              onChange={(event) => {
                setTag(event.target.value);
                setPage(1);
              }}
            />
            <input
              aria-label="筛选素材分箱"
              placeholder="分箱"
              value={bin}
              onChange={(event) => {
                setBin(event.target.value);
                setPage(1);
              }}
            />
          </div>
          {pool.isPending ? (
            <Spin aria-label="正在读取精选素材" />
          ) : pool.isError ? (
            <div className="nle-alert">
              {errorMessage(pool.error)}{' '}
              <button type="button" onClick={() => void pool.refetch()}>
                重试
              </button>
            </div>
          ) : pool.data.items.length ? (
            <div className="nle-assets-grid">
              {pool.data.items.map((asset) => (
                <article
                  key={asset.id}
                  draggable={editable}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(editorAssetDrag, asset.id);
                    event.dataTransfer.effectAllowed = 'copy';
                  }}
                >
                  {asset.thumbnailUrl ? (
                    <img src={asset.thumbnailUrl} alt="" loading="lazy" />
                  ) : (
                    <span className="nle-asset-placeholder">
                      {asset.type === 'AUDIO' ? '♪' : '▣'}
                    </span>
                  )}
                  <strong title={asset.name}>{asset.name}</strong>
                  <small>
                    {asset.durationMs ? `${(asset.durationMs / 1000).toFixed(1)}s` : '静帧'}
                    {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ''}
                  </small>
                  {editable && (
                    <button
                      type="button"
                      aria-label={`加入时间线 ${asset.name}`}
                      onClick={() => {
                        const target =
                          track &&
                          !track.locked &&
                          (track.type === 'video'
                            ? asset.type !== 'AUDIO'
                            : track.type === 'audio' && asset.audioChannels)
                            ? track
                            : timeline.tracks.find(
                                (lane) =>
                                  !lane.locked &&
                                  lane.type === (asset.type === 'AUDIO' ? 'audio' : 'video'),
                              );
                        if (target) insert(target.id, asset.id, time);
                        else void message.warning('请先添加兼容的轨道');
                      }}
                    >
                      加入
                    </button>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <p className="nle-empty">
              {search || tag || bin || typeFilter ? '没有匹配的精选素材' : '素材分拣后会出现在这里'}
            </p>
          )}
          {(pool.data?.total ?? 0) > 24 && (
            <div className="nle-inline">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              <span>{page}</span>
              <button
                type="button"
                disabled={page * 24 >= (pool.data?.total ?? 0)}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
        </section>
        <EditorPreview
          timeline={timeline}
          assets={assets}
          time={Math.min(time, timeline.durationMs)}
          playing={playing}
          onTime={setTime}
          onPlay={play}
          selectedCrop={cropValue}
          onCrop={(value) => {
            if (current && 'assetId' in current.clip)
              editClip(current.track.id, { ...current.clip, crop: value });
          }}
        />
        <EditorInspector
          key={current?.clip.ref ?? 'empty'}
          clip={current?.clip}
          track={current?.track}
          tracks={timeline.tracks}
          asset={currentAsset}
          name={currentAsset?.name}
          time={time}
          editable={editable}
          cropOn={crop}
          onCrop={() => setCrop(!crop)}
          onChange={(clip, target) => {
            if (current) editClip(target ?? current.track.id, clip);
          }}
        />
      </div>
      <div className="nle-transport" aria-label="时间线工具">
        <div className="nle-inline" aria-label="剪辑工具">
          <button type="button" disabled={!draft.canUndo} onClick={draft.undo}>
            撤销
          </button>
          <button type="button" disabled={!draft.canRedo} onClick={draft.redo}>
            重做
          </button>
          <button type="button" disabled={!editable} onClick={split}>
            分割
          </button>
          <button type="button" disabled={!editable || !current} onClick={remove}>
            删除片段
          </button>
          <button type="button" aria-pressed={snap} onClick={() => setSnap(!snap)}>
            磁吸
          </button>
        </div>
        <div className="nle-inline">
          {editable && (
            <>
              {(['video', 'audio', 'subtitle'] as const).map((kind) => (
                <button
                  type="button"
                  key={kind}
                  disabled={
                    timeline.tracks.filter((lane) => lane.type === kind).length >=
                    editorTrackLimits[kind]
                  }
                  onClick={() => newTrack(kind)}
                >
                  {kind === 'video' ? '+ 视频轨' : kind === 'audio' ? '+ 音频轨' : '+ 字幕轨'}
                </button>
              ))}
              <button type="button" onClick={addSubtitle}>
                加字幕
              </button>
              <label className="nle-file">
                导入 SRT
                <input
                  type="file"
                  accept=".srt"
                  aria-label="导入 SRT"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void importSrt(file);
                    event.target.value = '';
                  }}
                />
              </label>
            </>
          )}
          <button type="button" aria-label="缩小时间线" onClick={() => zoom(1 / 1.2)}>
            −
          </button>
          <button type="button" aria-label="放大时间线" onClick={() => zoom(1.2)}>
            +
          </button>
          <span className="nle-time">
            {timeLabel(time, timeline.fps)} / {timeLabel(timeline.durationMs, timeline.fps)}
          </span>
        </div>
      </div>
      <EditorTimeline
        timeline={timeline}
        assets={assets}
        time={time}
        selected={selected}
        activeTrack={track?.id}
        editable={editable}
        scale={scale}
        snap={snap}
        onScale={zoom}
        onTogglePlayback={() => play(!playing)}
        onTime={seek}
        onSelect={choose}
        onMove={editClip}
        onDrop={insert}
        onTrack={(target) =>
          act(() =>
            draft.update(
              withTracks(
                timeline,
                timeline.tracks.map((entry) => (entry.id === target.id ? target : entry)),
              ),
            ),
          )
        }
        onOrder={reorder}
        onRemoveTrack={(lane) =>
          act(() => {
            if (lane.clips.length) throw new Error('请先移走轨道上的片段');
            draft.update(
              withTracks(
                timeline,
                timeline.tracks.filter((entry) => entry.id !== lane.id),
              ),
            );
          })
        }
      />
      <Modal title="快捷键" open={showHelp} onCancel={() => setHelp(false)} footer={null}>
        <dl className="nle-help">
          {help.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Modal>
      <Modal
        title="版本历史"
        open={history}
        onCancel={() => {
          setHistory(false);
          setComparison(undefined);
        }}
        footer={null}
      >
        {snapshots.isPending ? (
          <Spin />
        ) : snapshots.isError ? (
          <Alert type="error" message={errorMessage(snapshots.error)} />
        ) : !snapshots.data.length ? (
          <Empty description="尚无快照" />
        ) : (
          <ul className="nle-history">
            {snapshots.data.map((item) => (
              <li key={item.id}>
                <span>
                  {new Date(item.createdAt).toLocaleString()}
                  {item.label ? ` · ${item.label}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void getSnapshot(id, item.id)
                      .then(setComparison)
                      .catch((error) => message.error(errorMessage(error)))
                  }
                >
                  查看
                </button>
              </li>
            ))}
          </ul>
        )}
        {comparison && (
          <div className="nle-history-detail">
            <strong>
              {comparison.timeline.tracks.length} 条轨道 · {comparison.timeline.durationMs} ms
            </strong>
            <pre>{JSON.stringify(comparison.timeline, null, 2)}</pre>
            {editable && (
              <button type="button" onClick={() => void restore(comparison.id)}>
                回滚至此快照
              </button>
            )}
          </div>
        )}
      </Modal>
      <Modal
        title={render.data?.kind === 'export' ? '导出 MP4' : '服务端预览'}
        open={showRender}
        onCancel={() => setShowRender(false)}
        footer={null}
      >
        {render.isError ? (
          <Alert type="error" message={errorMessage(render.error)} />
        ) : render.data?.errorMessage ? (
          <Alert type="error" message={render.data.errorMessage} />
        ) : render.data?.url ? (
          render.data.kind === 'export' ? (
            <a href={render.data.url}>下载 MP4</a>
          ) : (
            <video src={render.data.url} controls style={{ width: '100%' }} />
          )
        ) : (
          <p role="status">
            {render.data?.status ?? '准备中'} {render.data?.progress ?? 0}%
          </p>
        )}
      </Modal>
    </section>
  );
}
