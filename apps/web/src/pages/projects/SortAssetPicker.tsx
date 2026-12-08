import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Empty, Input, Pagination, Space, Spin, Typography } from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { listAssets } from '../../api/modules/assets.js';
import { libraryDragType } from './SortGrid.js';

export function SortAssetPicker({
  pending,
  onAdd,
  onClose,
}: {
  pending: boolean;
  onAdd: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(new Set<string>());
  const query = useQuery({
    queryKey: ['sort-picker', keyword, page],
    queryFn: () =>
      listAssets({ status: 'READY', keyword: keyword || undefined, page, pageSize: 12 }),
  });
  function choose(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id) && next.size < 100) next.add(id);
      return next;
    });
  }

  return (
    <aside className="sort-sidebar" aria-label="从素材库加入">
      <Space wrap>
        <Typography.Text strong>从素材库加入</Typography.Text>
        <Button onClick={onClose}>关闭</Button>
      </Space>
      <Input.Search
        aria-label="查找可加入的素材"
        placeholder="搜索素材名称"
        onSearch={(value) => {
          setKeyword(value.trim());
          setPage(1);
        }}
      />
      <Button
        type="primary"
        disabled={!selected.size}
        loading={pending}
        onClick={() => onAdd([...selected])}
      >
        加入所选素材（{selected.size}）
      </Button>
      {query.isPending ? (
        <Spin aria-label="加载素材库" />
      ) : query.isError ? (
        <Alert
          type="error"
          message={errorMessage(query.error)}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      ) : !query.data.items.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可加入的素材" />
      ) : (
        <>
          <p className="sort-picker-help">拖动素材到网格，或勾选后批量加入。</p>
          {query.data.items.map((item) => (
            <div
              key={item.id}
              className="sort-picker-row"
              draggable={!pending}
              onDragStart={(event) => {
                event.dataTransfer.setData(libraryDragType, item.id);
                event.dataTransfer.effectAllowed = 'copy';
              }}
            >
              <Checkbox
                checked={selected.has(item.id)}
                disabled={pending}
                onChange={() => choose(item.id)}
              >
                {item.name}
              </Checkbox>
            </div>
          ))}
          <Pagination
            current={page}
            pageSize={12}
            total={query.data.total}
            onChange={setPage}
            simple
          />
        </>
      )}
    </aside>
  );
}
