import { useQuery } from '@tanstack/react-query';
import type { ProjectAssetItem, ProjectAssetPatch } from '@video/contracts';
import {
  Alert,
  Button,
  Empty,
  Input,
  Popconfirm,
  Rate,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { getProjectAssetPreview } from '../../api/modules/projects.js';

export function SortAssetDetails({
  projectId,
  item,
  bins,
  edit,
  pending,
  onSave,
  onRemove,
}: {
  projectId: string;
  item: ProjectAssetItem;
  bins: string[];
  edit: boolean;
  pending: boolean;
  onSave: (patch: ProjectAssetPatch) => void;
  onRemove: () => void;
}) {
  const [bin, setBin] = useState<string[]>(item.bin ? [item.bin] : []);
  const [note, setNote] = useState(item.note ?? '');
  const [rating, setRating] = useState(item.rating ?? 0);
  const preview = useQuery({
    queryKey: ['sort', projectId, 'preview', item.assetId],
    queryFn: ({ signal }) => getProjectAssetPreview(projectId, item.assetId, signal),
    staleTime: 240000,
  });
  const url = preview.data?.proxyUrl;
  const image = preview.data?.posterUrl ?? item.asset.thumbnailUrl;
  const label = item.asset.name;
  const trimmedBin = bin.at(-1)?.trim() || null;
  const changes =
    trimmedBin !== item.bin || (note || null) !== item.note || (rating || null) !== item.rating;

  return (
    <aside className="sort-sidebar" aria-label="所选素材详情">
      <Typography.Title level={4}>{label}</Typography.Title>
      {preview.isPending ? (
        <Spin aria-label="加载代理预览" />
      ) : preview.isError ? (
        <Alert
          type="error"
          message={errorMessage(preview.error)}
          action={<Button onClick={() => void preview.refetch()}>重试</Button>}
        />
      ) : item.asset.type === 'VIDEO' && url ? (
        <video key={url} controls src={url} poster={image ?? undefined} aria-label={label} />
      ) : item.asset.type === 'AUDIO' && url ? (
        <audio key={url} controls src={url} aria-label={label} />
      ) : image ? (
        <img src={image} alt={label} />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此素材没有可用代理预览" />
      )}
      {item.asset.tags.length > 0 && (
        <Space wrap>
          {item.asset.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </Space>
      )}
      <label>星级</label>
      <Rate value={rating} onChange={setRating} disabled={!edit || pending} />
      <label htmlFor="project-bin">分箱</label>
      <Select
        id="project-bin"
        mode="tags"
        maxCount={1}
        value={bin}
        allowClear
        disabled={!edit || pending}
        options={bins.map((name) => ({ value: name }))}
        placeholder="选择分箱或输入新名称后按回车"
        onChange={(values) => setBin(values.slice(-1))}
      />
      <label htmlFor="sort-note">备注</label>
      <Input.TextArea
        id="sort-note"
        maxLength={512}
        rows={3}
        value={note}
        readOnly={!edit}
        onChange={(event) => setNote(event.target.value)}
      />
      {edit && (
        <Space wrap>
          <Button
            type="primary"
            loading={pending}
            disabled={!changes || (trimmedBin?.length ?? 0) > 64}
            onClick={() =>
              onSave({
                assetId: item.assetId,
                rating: rating || null,
                note: note || null,
                bin: trimmedBin,
              })
            }
          >
            保存分拣详情
          </Button>
          <Popconfirm title="移出此项目的素材池？" okText="移出" onConfirm={onRemove}>
            <Button danger disabled={pending}>
              移出项目
            </Button>
          </Popconfirm>
        </Space>
      )}
    </aside>
  );
}
