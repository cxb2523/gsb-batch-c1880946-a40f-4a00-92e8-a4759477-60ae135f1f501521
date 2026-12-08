import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type PlatformAccountDto,
  type PlatformPresetDto,
  type PublishPlanItem,
  publishAspectRatioSchema,
  publishPlanInputSchema,
} from '@video/contracts';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { type PointerEvent, useDeferredValue, useRef, useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { masterApi } from '../../api/modules/masters.js';
import { publishApi } from '../../api/modules/publish.js';
import { labels } from './labels.js';

type Crop = NonNullable<PublishPlanItem['crop']>;
type Point = { x: number; y: number };
function point(event: PointerEvent<HTMLDivElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  };
}

function CropPicker({
  width,
  height,
  src,
  value,
  onChange,
}: {
  width: number;
  height: number;
  src: string | null;
  value?: Crop;
  onChange: (value?: Crop) => void;
}) {
  const [draft, setDraft] = useState<Crop>();
  const start = useRef<Point | null>(null);
  function selection(event: PointerEvent<HTMLDivElement>) {
    if (!start.current) return undefined;
    const a = start.current;
    const b = point(event);
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(b.x - a.x),
      h: Math.abs(b.y - a.y),
    };
  }
  const box = draft ?? value;
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        拖动框选要保留的主体。未框选时使用版本预设或中心裁切。
      </Typography.Text>
      <div
        aria-label="主体裁切画布"
        style={{
          width: 'min(100%, 540px)',
          aspectRatio: width + '/' + height,
          background: '#172231',
          position: 'relative',
          touchAction: 'none',
          cursor: 'crosshair',
          overflow: 'hidden',
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = point(event);
        }}
        onPointerMove={(event) => setDraft(selection(event))}
        onPointerUp={(event) => {
          const selected = selection(event);
          if (selected && selected.w >= 0.01 && selected.h >= 0.01) onChange(selected);
          start.current = null;
          setDraft(undefined);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDraft(undefined);
        }}
      >
        {src && (
          <video
            src={src}
            muted
            playsInline
            preload="metadata"
            style={{
              position: 'absolute',
              width: '100%',
              height: '100%',
              objectFit: 'fill',
              pointerEvents: 'none',
            }}
          />
        )}
        {!src && (
          <Typography.Text style={{ color: 'white', padding: 12, position: 'absolute' }}>
            画幅示意 · 审片代理待生成
          </Typography.Text>
        )}
        {box && (
          <div
            style={{
              position: 'absolute',
              left: box.x * 100 + '%',
              top: box.y * 100 + '%',
              width: box.w * 100 + '%',
              height: box.h * 100 + '%',
              border: '2px solid #79bdff',
              boxShadow: '0 0 0 999px #00193666',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
      <Button size="small" disabled={!value} onClick={() => onChange(undefined)}>
        清除手工框选
      </Button>
    </Space>
  );
}

export function PublishPlan({
  initialVersion,
  close,
}: {
  initialVersion?: string;
  close: () => void;
}) {
  const cache = useQueryClient();
  const [version, setVersion] = useState(initialVersion);
  const [keyword, search] = useState('');
  const searchKey = useDeferredValue(keyword);
  const [master, setMaster] = useState<string>();
  const [items, setItems] = useState<PublishPlanItem[]>([]);
  const [validation, setValidation] = useState('');
  const versions = useQuery({
    queryKey: ['master-versions', searchKey],
    queryFn: () => masterApi.versions(searchKey),
  });
  const sources = useQuery({
    queryKey: ['publish-sources', version],
    queryFn: () => publishApi.sources(version ?? ''),
    enabled: !!version,
  });
  const accounts = useQuery({
    queryKey: ['platform-accounts', 1],
    queryFn: () => publishApi.accounts(),
  });
  const presets = useQuery({ queryKey: ['platforms'], queryFn: () => publishApi.platforms() });
  const accountIndex = new Map(accounts.data?.items.map((row) => [row.id, row]));
  const presetIndex = new Map(presets.data?.map((row) => [row.code, row]));
  const enabled = presets.data?.some((row) => row.enabled);
  const submit = useMutation({
    mutationFn: (data: Parameters<typeof publishApi.submit>[1]) =>
      publishApi.submit(version ?? '', data),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['publish-tasks'] });
      close();
    },
  });
  function choose(ids: string[]) {
    const currentTitle = versions.data?.find(({ id }) => id === version)?.title ?? '';
    setItems(
      ids.flatMap((accountId): PublishPlanItem[] => {
        const existing = items.find((item) => item.accountId === accountId);
        if (existing) return [existing];
        const account = accountIndex.get(accountId);
        const preset = account && presetIndex.get(account.platform);
        const ratio = publishAspectRatioSchema.safeParse(preset?.aspectRatios[0]).data;
        return account && preset && ratio
          ? [
              {
                accountId,
                platform: account.platform,
                aspectRatio: ratio,
                title: Array.from(currentTitle).slice(0, preset.titleMaxLen).join(''),
              },
            ]
          : [];
      }),
    );
  }

  function edit(accountId: string, change: Partial<PublishPlanItem>) {
    setItems((rows) =>
      rows.map((item) => (item.accountId === accountId ? { ...item, ...change } : item)),
    );
  }
  const selectedMaster = master ?? sources.data?.masters[0]?.id;
  const error = submit.error ?? sources.error ?? accounts.error ?? presets.error ?? versions.error;
  const options = (versions.data ?? []).map(({ id, projectName, versionNo, title }) => ({
    value: id,
    label: projectName + ' · V' + versionNo + ' ' + title,
  }));
  if (version && !options.some((row) => row.value === version))
    options.push({ value: version, label: '当前版本' });
  return (
    <Modal
      open
      title="新建模拟发布计划"
      width={850}
      onCancel={close}
      okText="提交发布计划"
      confirmLoading={submit.isPending}
      okButtonProps={{
        disabled: !enabled || !version || !selectedMaster || !items.length || !!sources.error,
      }}
      onOk={() => {
        const input = publishPlanInputSchema.safeParse({ masterRenderId: selectedMaster, items });
        if (!input.success) {
          setValidation(input.error.issues[0]?.message ?? '请检查发布计划');
          return;
        }
        setValidation('');
        submit.mutate(input.data);
      }}
    >
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {error && <Alert type="error" showIcon message={errorMessage(error)} />}
        {validation && <Alert type="warning" showIcon message={validation} />}
        {presets.data && !enabled && <Alert type="info" message="模拟发布尚未启用。" />}
        <Select
          aria-label="源版本"
          placeholder="选择已审批版本"
          value={version}
          options={options}
          allowClear
          showSearch
          filterOption={false}
          onSearch={search}
          onChange={(id: string | undefined) => {
            setVersion(id);
            setMaster(undefined);
            setItems([]);
          }}
        />
        {sources.data && (
          <Select
            aria-label="源母版"
            placeholder="请先在母版库渲染此版本"
            value={selectedMaster}
            onChange={setMaster}
            options={sources.data.masters.map((row) => ({ value: row.id, label: row.name }))}
          />
        )}
        <Select
          aria-label="发布账号"
          mode="multiple"
          placeholder="选择已授权的模拟账号"
          value={items.map(({ accountId }) => accountId)}
          onChange={choose}
          disabled={!enabled || !selectedMaster}
          options={(accounts.data?.items ?? [])
            .filter(({ status }) => status === 'ACTIVE')
            .map((row) => ({
              value: row.id,
              label: labels[row.platform] + ' · ' + row.displayName,
            }))}
        />
        {items.map((item) => {
          const preset = presetIndex.get(item.platform);
          const account = accountIndex.get(item.accountId);
          return (
            preset &&
            account &&
            sources.data && (
              <PlanItem
                key={item.accountId}
                item={item}
                preset={preset}
                account={account}
                canvas={sources.data}
                edit={(change) => edit(item.accountId, change)}
              />
            )
          );
        })}
      </Space>
    </Modal>
  );
}

function PlanItem({
  item,
  preset,
  account,
  canvas,
  edit,
}: {
  item: PublishPlanItem;
  preset: PlatformPresetDto;
  account: PlatformAccountDto;
  canvas: Awaited<ReturnType<typeof publishApi.sources>>;
  edit: (change: Partial<PublishPlanItem>) => void;
}) {
  const [cropOpen, toggle] = useState(false);
  const [tagText, setTags] = useState('');
  return (
    <Card
      size="small"
      title={labels[item.platform] + ' · ' + account.displayName}
      extra={<Tag>Mock</Tag>}
    >
      <Space direction="vertical" size="small" style={{ display: 'flex' }}>
        <Space wrap>
          <Select
            aria-label="发布画幅"
            value={item.aspectRatio}
            style={{ width: 110 }}
            options={preset.aspectRatios.map((value) => ({ value, label: value }))}
            onChange={(value: PublishPlanItem['aspectRatio']) => edit({ aspectRatio: value })}
          />
          <DatePicker
            showTime
            placeholder="立即或选择定时"
            aria-label="定时发布"
            onChange={(value) => edit({ publishAt: value?.toISOString() ?? null })}
          />
          <Button onClick={() => toggle(!cropOpen)}>
            {item.crop ? '调整主体裁切' : '手工框选主体'}
          </Button>
        </Space>
        <Input
          aria-label="发布标题"
          placeholder={'标题，最多 ' + preset.titleMaxLen + ' 字'}
          value={item.title}
          onChange={(event) => edit({ title: event.target.value })}
        />
        <Input.TextArea
          aria-label="发布描述"
          placeholder={'描述，最多 ' + preset.descMaxLen + ' 字'}
          value={item.description}
          onChange={(event) => edit({ description: event.target.value })}
          autoSize
        />
        <Input
          aria-label="话题标签"
          placeholder={'标签以逗号分隔，最多 ' + preset.tagMaxCount + ' 个'}
          value={tagText}
          onChange={(event) => {
            setTags(event.target.value);
            edit({
              tags: event.target.value
                .split(/[,，]/u)
                .map((tag) => tag.trim())
                .filter(Boolean),
            });
          }}
        />
        <Input
          aria-label="封面素材 ID"
          placeholder="可选 · 封面图片素材 ID"
          value={item.coverAssetId ?? ''}
          onChange={(event) => edit({ coverAssetId: event.target.value.trim() || null })}
        />
        {cropOpen && (
          <CropPicker
            width={canvas.width}
            height={canvas.height}
            src={canvas.previewUrl}
            value={item.crop ?? canvas.overrides[item.platform]?.crop}
            onChange={(crop) => edit({ crop })}
          />
        )}
      </Space>
    </Card>
  );
}
