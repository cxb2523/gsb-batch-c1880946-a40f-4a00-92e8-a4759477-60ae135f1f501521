import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ProjectAssetListQuery, type ProjectAssetPatch, idSchema } from '@video/contracts';
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  type InputRef,
  Result,
  Select,
  Space,
  Spin,
  Typography,
} from 'antd';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import {
  addToProject,
  batchSort,
  getProject,
  getSortProgress,
  listBins,
  listProjectAssets,
  removeFromProject,
} from '../../api/modules/projects.js';
import { useSession } from '../../auth/session.js';
import { SortAssetDetails } from './SortAssetDetails.js';
import { SortAssetPicker } from './SortAssetPicker.js';
import { SortGrid, libraryDragType, poolDragType, selectionLabels } from './SortGrid.js';

import './sorting.css';

type Selection = NonNullable<ProjectAssetListQuery['selection']>;
type Operation =
  | { type: 'add'; ids: string[] }
  | { type: 'sort'; items: ProjectAssetPatch[] }
  | { type: 'remove'; id: string };
const markers = Object.entries(selectionLabels).map(([value, label]) => ({ value, label }));
const pageSize = 60;

export function SortWorkbench() {
  const { id } = useParams();
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) return <Result status="404" title="项目不存在" />;
  return <ProjectSort key={parsed.data} id={parsed.data} />;
}

function ProjectSort({ id }: { id: string }) {
  const session = useSession();
  const permissions = session?.user.permissions;
  const canReadProject = permissions?.includes('project:read') ?? false;
  const { message } = App.useApp();
  const client = useQueryClient();
  const panel = useRef<HTMLElement>(null);
  const search = useRef<InputRef>(null);
  const [selection, setSelection] = useState<Selection | 'ALL'>('UNMARKED');
  const [keyword, setKeyword] = useState('');
  const [tag, setTag] = useState('');
  const [bin, setBin] = useState<string>();
  const [cursor, setCursor] = useState<{ id?: string; index: number }>({ index: 0 });
  const [checked, setChecked] = useState(new Set<string>());
  const [picker, setPicker] = useState(false);
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => getProject(id),
    enabled: canReadProject,
  });
  const edit = (permissions?.includes('bin:write') ?? false) && project.data?.status !== 'ARCHIVED';
  const canAdd = edit && permissions?.includes('asset:read');
  const filter = {
    selection: selection === 'ALL' ? undefined : selection,
    keyword: keyword || undefined,
    tag: tag || undefined,
    bin,
  };
  const pool = useInfiniteQuery({
    queryKey: ['sort', id, 'pool', filter],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      listProjectAssets(id, { ...filter, page: pageParam, pageSize, sortOrder: 'asc' }, signal),
    getNextPageParam: (page, pages) =>
      pages.length * pageSize < page.total ? pages.length + 1 : undefined,
    staleTime: 240000,
  });
  const progress = useQuery({
    queryKey: ['sort', id, 'progress'],
    queryFn: () => getSortProgress(id),
  });
  const bins = useQuery({ queryKey: ['sort', id, 'bins'], queryFn: () => listBins(id) });
  const items = pool.data?.pages.flatMap((page) => page.items) ?? [];
  const match = items.findIndex(({ assetId }) => assetId === cursor.id);
  const active = match >= 0 ? match : Math.max(0, Math.min(cursor.index, items.length - 1));
  const item = items[active];
  const progressData = progress.data;

  const mutation = useMutation({
    mutationFn: (action: Operation) => {
      if (action.type === 'add') return addToProject(id, action.ids);
      if (action.type === 'remove') return removeFromProject(id, action.id);
      return batchSort(id, action.items);
    },
    onSuccess: async (result, action) => {
      await client.invalidateQueries({ queryKey: ['sort', id] });
      if (action.type === 'add') {
        void message.success(
          result.affected ? `已加入 ${result.affected} 项素材` : '所选素材都已在项目中',
        );
        setPicker(false);
        panel.current?.focus({ preventScroll: true });
        if (selection !== 'UNMARKED' || bin || keyword || tag) resetView('UNMARKED');
      } else {
        const affected =
          action.type === 'remove' ? [action.id] : action.items.map((entry) => entry.assetId);
        setChecked(
          (previous) => new Set([...previous].filter((assetId) => !affected.includes(assetId))),
        );
        if (
          item &&
          affected.includes(item.assetId) &&
          (action.type === 'remove' ||
            (selection === 'UNMARKED' &&
              action.items.some(
                (entry) =>
                  entry.assetId === item.assetId &&
                  entry.selection &&
                  entry.selection !== selection,
              )))
        ) {
          const next = [...items.slice(active + 1), ...items.slice(0, active)].find(
            (entry) => !affected.includes(entry.assetId),
          );
          setCursor({ id: next?.assetId, index: active });
          panel.current?.focus({ preventScroll: true });
        }
      }
    },
    onError: (failure) => {
      void message.error(errorMessage(failure));
    },
  });

  const { fetchNextPage, hasNextPage, isFetching } = pool;
  const fetchMore = useCallback(() => {
    if (hasNextPage && !isFetching) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetching]);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  function resetCursor() {
    setCursor({ index: 0 });
    setChecked(new Set());
  }
  function resetView(next: Selection | 'ALL') {
    resetCursor();
    setSelection(next);
    setKeyword('');
    setTag('');
    setBin(undefined);
  }
  function activate(next: number) {
    if (next >= items.length && pool.hasNextPage) {
      void pool.fetchNextPage();
      setCursor({ index: next });
      return;
    }
    const index = Math.max(0, Math.min(next, items.length - 1));
    setCursor({ id: items[index]?.assetId, index });
  }
  function toggleChecked(idToToggle: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (!next.delete(idToToggle) && next.size < 500) next.add(idToToggle);
      return next;
    });
  }
  function apply(ids: string[], patch: Omit<ProjectAssetPatch, 'assetId'>) {
    if (!edit || mutation.isPending || !ids.length) return;
    mutation.mutate({ type: 'sort', items: ids.map((assetId) => ({ assetId, ...patch })) });
  }
  function add(ids: string[]) {
    if (!canAdd || mutation.isPending) return;
    mutation.mutate({ type: 'add', ids });
  }
  function nextUnmarked() {
    if (selection !== 'UNMARKED' || keyword || tag || bin) resetView('UNMARKED');
    else activate(active + 1 < items.length || pool.hasNextPage ? active + 1 : 0);
  }
  function hotkeys(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.repeat ||
      (event.target instanceof HTMLElement &&
        event.target.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="combobox"], [role="slider"], video, audio',
        ))
    )
      return;
    const key = event.key.toLowerCase();
    if (key === 'f') search.current?.focus();
    else if (key === 'arrowleft') activate(active - 1);
    else if (key === 'arrowright') activate(active + 1);
    else if (item && edit && key === 'a') apply([item.assetId], { selection: 'PICKED' });
    else if (item && edit && key === 'x') apply([item.assetId], { selection: 'REJECTED' });
    else if (item && edit && key === 's') apply([item.assetId], { rating: item.rating ? null : 1 });
    else return;
    event.preventDefault();
  }

  const error = pool.isError && !pool.data ? pool.error : (progress.error ?? bins.error);
  return (
    <section
      tabIndex={-1}
      ref={panel}
      className="sorting"
      aria-label="素材分拣工作台"
      onKeyDown={hotkeys}
    >
      {canReadProject && <Link to="/projects">返回项目</Link>}
      {permissions?.includes('version:read') && (
        <Link to={`/projects/${id}/versions`}>剪辑版本</Link>
      )}
      <Typography.Title level={2}>{project.data?.name ?? '素材分拣'}</Typography.Title>
      <div className="sort-header">
        <div aria-live="polite">
          {progressData ? (
            <>
              <strong>
                已标记 {progressData.marked} / 共 {progressData.total}
              </strong>
              <span>
                精选 {progressData.picked} · 淘汰 {progressData.rejected}
              </span>
            </>
          ) : progress.isFetching ? (
            '正在加载分拣进度…'
          ) : null}
        </div>
        <Button onClick={nextUnmarked}>下一个未标记</Button>
        {canAdd && (
          <Button type="primary" onClick={() => setPicker((open) => !open)}>
            加入素材
          </Button>
        )}
      </div>
      {project.data?.status === 'ARCHIVED' && <Alert type="info" message="归档项目只能查看" />}
      {error && (
        <Alert
          type="error"
          message={errorMessage(error)}
          action={
            <Button
              onClick={() => {
                void pool.refetch();
                void progress.refetch();
                void bins.refetch();
              }}
            >
              重试
            </Button>
          }
        />
      )}
      <div className="sort-controls">
        <Select
          aria-label="分拣状态"
          value={selection}
          options={[...markers, { value: 'ALL', label: '全部' }]}
          onChange={(value) => {
            setSelection(value);
            resetCursor();
          }}
          style={{ minWidth: 110 }}
        />
        <Input.Search
          key={`keyword:${keyword}`}
          ref={search}
          aria-label="搜索分拣素材"
          placeholder="搜索素材（F）"
          defaultValue={keyword}
          allowClear
          onSearch={(value) => {
            setKeyword(value.trim());
            resetCursor();
          }}
        />
        <Input.Search
          key={`tag:${tag}`}
          aria-label="按标签筛选"
          placeholder="输入标签"
          defaultValue={tag}
          allowClear
          onSearch={(value) => {
            setTag(value.trim());
            resetCursor();
          }}
        />
        <Select
          aria-label="按分箱筛选"
          placeholder="所有分箱"
          allowClear
          value={bin}
          options={(bins.data ?? []).map((entry) => ({
            value: entry.bin,
            label: `${entry.bin}（${entry.count}）`,
          }))}
          onChange={(value) => {
            setBin(value);
            resetCursor();
          }}
          style={{ minWidth: 138 }}
        />
      </div>
      {edit && (
        <div className="sort-actions">
          <Space wrap>
            <Button
              disabled={mutation.isPending || !item}
              onClick={() =>
                apply(checked.size ? [...checked] : item ? [item.assetId] : [], {
                  selection: 'PICKED',
                })
              }
            >
              精选（A）
            </Button>
            <Button
              disabled={mutation.isPending || !item}
              onClick={() =>
                apply(checked.size ? [...checked] : item ? [item.assetId] : [], {
                  selection: 'REJECTED',
                })
              }
            >
              淘汰（X）
            </Button>
            <Button
              disabled={mutation.isPending || !item}
              onClick={() =>
                apply(checked.size ? [...checked] : item ? [item.assetId] : [], {
                  rating: checked.size || !item?.rating ? 1 : null,
                })
              }
            >
              星标（S）
            </Button>
            {!!checked.size && (
              <Button type="link" onClick={() => setChecked(new Set())}>
                取消已选 {checked.size} 项
              </Button>
            )}
          </Space>
          {!!checked.size && (
            <Input.Search
              maxLength={64}
              aria-label="批量分箱名称"
              placeholder="输入分箱名"
              enterButton="分到"
              disabled={mutation.isPending}
              onSearch={(value) => {
                if (value.trim()) apply([...checked], { bin: value.trim() });
              }}
            />
          )}
        </div>
      )}
      {edit && !!bins.data?.length && (
        <div className="sort-bins" aria-label="拖拽分箱">
          {bins.data.map((entry) => (
            <Button
              key={entry.bin}
              onClick={() => {
                setBin(entry.bin);
                resetCursor();
              }}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes(poolDragType)) event.preventDefault();
              }}
              onDrop={(event) => {
                const idToFile = event.dataTransfer.getData(poolDragType);
                if (idToFile) {
                  event.preventDefault();
                  apply(checked.has(idToFile) ? [...checked] : [idToFile], { bin: entry.bin });
                }
              }}
            >
              {entry.bin} · {entry.count}
            </Button>
          ))}
        </div>
      )}
      <div className="sort-workspace">
        <div
          className="sort-pool"
          onDragOver={(event) => {
            if (canAdd && event.dataTransfer.types.includes(libraryDragType))
              event.preventDefault();
          }}
          onDrop={(event) => {
            const idToAdd = event.dataTransfer.getData(libraryDragType);
            if (canAdd && idToAdd) {
              event.preventDefault();
              add([idToAdd]);
            }
          }}
        >
          {pool.isPending ? (
            <Spin aria-label="加载分拣素材" />
          ) : pool.data && (items.length || picker) ? (
            <SortGrid
              key={JSON.stringify(filter)}
              items={items}
              active={active}
              checked={checked}
              edit={edit}
              onActivate={activate}
              onCheck={toggleChecked}
              hasMore={Boolean(pool.hasNextPage && !pool.isFetchNextPageError)}
              onMore={fetchMore}
              loadingMore={pool.isFetchingNextPage}
            />
          ) : (
            pool.data && (
              <Empty description={progressData?.total ? '当前筛选下没有素材' : '项目素材池为空'} />
            )
          )}
          {pool.isFetchNextPageError && (
            <Alert
              type="error"
              message="加载更多素材失败"
              action={<Button onClick={fetchMore}>重试</Button>}
            />
          )}
        </div>
        {picker && canAdd ? (
          <SortAssetPicker
            pending={mutation.isPending}
            onAdd={add}
            onClose={() => setPicker(false)}
          />
        ) : (
          item && (
            <SortAssetDetails
              key={`${item.assetId}:${item.updatedAt}`}
              projectId={id}
              item={item}
              bins={(bins.data ?? []).map((entry) => entry.bin)}
              edit={edit}
              pending={mutation.isPending}
              onSave={({ assetId, ...patch }) => apply([assetId], patch)}
              onRemove={() => {
                if (edit) mutation.mutate({ type: 'remove', id: item.assetId });
              }}
            />
          )
        )}
      </div>
    </section>
  );
}
