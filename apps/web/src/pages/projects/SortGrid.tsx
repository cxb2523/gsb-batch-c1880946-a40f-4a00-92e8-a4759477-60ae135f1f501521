import type { ProjectAssetItem } from '@video/contracts';
import { Button, Checkbox, Tag } from 'antd';
import { useEffect, useRef, useState } from 'react';

export const poolDragType = 'application/x-video-project-asset';
export const libraryDragType = 'application/x-video-library-asset';
export const selectionLabels = { UNMARKED: '未标记', PICKED: '精选', REJECTED: '淘汰' } as const;

const rowHeight = 156;
const gap = 10;
const overscan = 2;

export function SortGrid({
  items,
  active,
  checked,
  edit,
  onActivate,
  onCheck,
  onMore,
  hasMore,
  loadingMore,
}: {
  items: ProjectAssetItem[];
  active: number;
  checked: ReadonlySet<string>;
  edit: boolean;
  onActivate: (index: number) => void;
  onCheck: (id: string) => void;
  onMore: () => void;
  hasMore: boolean;
  loadingMore: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 480 });
  const [scrollTop, setScrollTop] = useState(0);
  const columns = Math.max(1, Math.floor((size.width + gap) / (160 + gap)));
  const rows = Math.ceil(items.length / columns);
  const firstRow = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const lastRow = Math.min(rows, Math.ceil((scrollTop + size.height) / rowHeight) + overscan);
  const start = firstRow * columns;
  const end = Math.min(items.length, lastRow * columns);
  const activeId = items[active]?.assetId;

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: node.clientWidth, height: node.clientHeight }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = viewport.current;
    if (!node || !activeId) return;
    const top = Math.floor(active / columns) * rowHeight;
    if (top < node.scrollTop) node.scrollTop = top;
    if (top + rowHeight > node.scrollTop + node.clientHeight)
      node.scrollTop = top + rowHeight - node.clientHeight;
  }, [active, activeId, columns]);

  useEffect(() => {
    if (hasMore && end >= items.length - 2 * columns) onMore();
  }, [columns, end, hasMore, items.length, onMore]);

  return (
    <>
      <div
        className="sort-grid"
        tabIndex={0}
        role="region"
        aria-label="分拣缩略图网格"
        ref={viewport}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <div
          role="list"
          aria-label="素材"
          style={{ height: rows * rowHeight, position: 'relative' }}
        >
          <div
            className="sort-grid-window"
            style={{
              top: firstRow * rowHeight,
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridAutoRows: rowHeight - gap,
            }}
          >
            {items.slice(start, end).map((item, offset) => (
              <div
                key={item.assetId}
                role="listitem"
                className="sort-card"
                data-active={item.assetId === activeId}
                draggable={edit}
                onDragStart={(event) => {
                  event.dataTransfer.setData(poolDragType, item.assetId);
                  event.dataTransfer.effectAllowed = 'move';
                }}
              >
                <button
                  type="button"
                  className="sort-card-button"
                  title={item.asset.name}
                  aria-pressed={item.assetId === activeId}
                  onClick={() => onActivate(start + offset)}
                >
                  <span className="sort-thumb">
                    {item.asset.thumbnailUrl ? (
                      <img src={item.asset.thumbnailUrl} alt="" loading="lazy" />
                    ) : (
                      item.asset.type
                    )}
                  </span>
                  <span className="sort-card-name">{item.asset.name}</span>
                </button>
                <div className="sort-card-status">
                  {edit && (
                    <Checkbox
                      checked={checked.has(item.assetId)}
                      aria-label={`选中 ${item.asset.name}`}
                      onChange={() => onCheck(item.assetId)}
                    />
                  )}
                  <Tag
                    color={
                      item.selection === 'PICKED'
                        ? 'green'
                        : item.selection === 'REJECTED'
                          ? 'red'
                          : undefined
                    }
                  >
                    {selectionLabels[item.selection]}
                  </Tag>
                  {item.rating && (
                    <span className="sort-rating" aria-label={`${item.rating} 星`}>
                      ★ {item.rating}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
        {!items.length && <p className="sort-empty">可将素材拖到这里</p>}
      </div>
      {hasMore && (
        <Button loading={loadingMore} onClick={onMore}>
          加载更多素材
        </Button>
      )}
    </>
  );
}
