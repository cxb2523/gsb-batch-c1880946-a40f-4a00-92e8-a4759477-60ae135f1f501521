import { PageContainer } from '@ant-design/pro-components';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AssetDto, type AssetListQuery, rightsTypeSchema } from '@video/contracts';
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Table,
  type TableColumnsType,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import {
  deleteAssets,
  getAsset,
  getAssetStatus,
  listAssets,
  regenerateAsset,
  tagAssets,
  updateAsset,
} from '../../api/modules/assets.js';
import { usePermission } from '../../auth/session.js';
import { UploadPanel } from './UploadPanel.js';

const types = {
  VIDEO: '视频',
  AUDIO: '音频',
  IMAGE: '图片',
  SUBTITLE: '字幕',
  LUT: 'LUT',
  DOCUMENT: '文档',
} as const;
const statuses = {
  UPLOADING: '上传中',
  UPLOADED: '待校验',
  SCANNING: '校验中',
  PROCESSING: '处理中',
  READY: '就绪',
  FAILED: '失败',
  QUARANTINED: '已隔离',
} as const;
const licenseLabels = { OWNED: '自有', LICENSED: '已授权', PUBLIC: '公共版权', UNKNOWN: '未确认' };
const pending = (value: AssetDto['status']) =>
  ['UPLOADING', 'UPLOADED', 'SCANNING', 'PROCESSING'].includes(value);
const sizeText = (bytes: string) => `${(Number(bytes) / 1024 ** 2).toFixed(2)} MiB`;

function Status({ status }: { status: AssetDto['status'] }) {
  return (
    <Tag color={status === 'READY' ? 'green' : pending(status) ? 'blue' : 'red'}>
      {statuses[status]}
    </Tag>
  );
}

export function Assets() {
  const editable = usePermission('asset:write');
  const upload = usePermission('asset:upload');
  const removable = usePermission('asset:delete');
  const [query, setQuery] = useState<Partial<AssetListQuery>>({ page: 1, pageSize: 20 });
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [selected, setSelected] = useState<string[]>([]);
  const [inspect, setInspect] = useState<string>();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [tags, setTags] = useState<string[]>();
  const cache = useQueryClient();
  const { modal, message } = App.useApp();
  const assets = useQuery({
    queryKey: ['assets', 'list', query],
    queryFn: () => listAssets(query),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => pending(item.status)) ? 3000 : false,
    retry: false,
  });
  const detail = useQuery({
    queryKey: ['assets', inspect, 'detail'],
    queryFn: () => getAsset(inspect ?? ''),
    enabled: !!inspect,
    retry: false,
  });
  const status = useQuery({
    queryKey: ['assets', inspect, 'status'],
    queryFn: () => getAssetStatus(inspect ?? ''),
    enabled: !!inspect,
    refetchInterval: ({ state }) => (state.data && !pending(state.data.status) ? false : 2000),
    retry: false,
  });
  const active = detail.data;
  const currentStatus = status.data?.status ?? active?.status;
  const reloadDetail = detail.refetch;
  useEffect(() => {
    if (status.data && active && status.data.status !== active.status) void reloadDetail();
  }, [active, status.data, reloadDetail]);
  const refresh = () => cache.invalidateQueries({ queryKey: ['assets'] });
  const mutation = useMutation({
    mutationFn: async (operation: () => Promise<unknown>) => operation(),
    onSuccess: async () => {
      await refresh();
      void message.success('操作成功');
    },
    onError: (failure) => {
      void message.error(errorMessage(failure));
    },
  });

  function setFilter(filter: Partial<AssetListQuery>) {
    setSelected([]);
    setQuery({ ...query, ...filter, page: 1 });
  }
  function remove(ids: string[]) {
    modal.confirm({
      title: ids.length === 1 ? '删除选定素材？' : `删除选定的 ${ids.length} 个素材？`,
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        await mutation.mutateAsync(() => deleteAssets(ids));
        setSelected([]);
        if (inspect && ids.includes(inspect)) setInspect(undefined);
      },
    });
  }

  const columns: TableColumnsType<AssetDto> = [
    {
      title: '素材',
      dataIndex: 'name',
      ellipsis: true,
      render: (_, item) => (
        <Button type="link" onClick={() => setInspect(item.id)}>
          {item.name}
        </Button>
      ),
    },
    { title: '类型', render: (_, item) => types[item.type] },
    { title: '状态', render: (_, item) => <Status status={item.status} /> },
    { title: '大小', render: (_, item) => sizeText(item.sizeBytes) },
    { title: '可见性', render: (_, item) => (item.isPublic ? '公共' : '私有') },
    { title: '标签', render: (_, item) => item.tags.map((tag) => <Tag key={tag}>{tag}</Tag>) },
  ];
  const items = assets.data?.items ?? [];
  const pagination = {
    current: query.page ?? 1,
    pageSize: query.pageSize ?? 20,
    total: assets.data?.total ?? 0,
    showSizeChanger: true,
    onChange: (page: number, pageSize: number) => {
      setSelected([]);
      setQuery({ ...query, page, pageSize });
    },
  };

  return (
    <PageContainer
      title="素材库"
      extra={
        upload ? (
          <Button type="primary" onClick={() => setUploadOpen(true)}>
            上传素材
          </Button>
        ) : undefined
      }
    >
      <Card>
        <Space wrap style={{ marginBottom: 16 }}>
          <Input.Search
            aria-label="搜索素材名称"
            placeholder="搜索素材名称"
            allowClear
            onSearch={(keyword) => setFilter({ keyword })}
          />
          <Select
            aria-label="素材类型"
            placeholder="全部类型"
            style={{ minWidth: 120 }}
            allowClear
            options={Object.entries(types).map(([value, label]) => ({ value, label }))}
            onChange={(type: AssetListQuery['type']) => setFilter({ type })}
          />
          <Select
            aria-label="素材状态"
            placeholder="全部状态"
            style={{ minWidth: 120 }}
            allowClear
            options={Object.entries(statuses).map(([value, label]) => ({ value, label }))}
            onChange={(value: AssetListQuery['status']) => setFilter({ status: value })}
          />
          <Select
            aria-label="可见性"
            placeholder="全部可见性"
            allowClear
            style={{ minWidth: 135 }}
            options={[
              { value: 'true', label: '公共' },
              { value: 'false', label: '私有' },
            ]}
            onChange={(value: string | undefined) =>
              setFilter({ isPublic: value === undefined ? undefined : value === 'true' })
            }
          />
          <Input.Search
            aria-label="按标签筛选"
            placeholder="按标签筛选"
            allowClear
            onSearch={(tag) => setFilter({ tag: tag || undefined })}
            style={{ width: 140 }}
          />
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { label: '列表', value: 'list' },
              { label: '网格', value: 'grid' },
            ]}
          />
        </Space>
        {(editable || removable) && (
          <Space wrap style={{ marginBottom: 12, display: 'flex' }}>
            {editable && (
              <Button disabled={!selected.length} onClick={() => setTags([])}>
                批量打标签
              </Button>
            )}
            {removable && (
              <Button danger disabled={!selected.length} onClick={() => remove(selected)}>
                批量删除
              </Button>
            )}
          </Space>
        )}
        {assets.isError && (
          <Alert
            type="error"
            showIcon
            message={errorMessage(assets.error)}
            action={<Button onClick={() => void assets.refetch()}>重试</Button>}
          />
        )}
        {view === 'list' ? (
          <Table<AssetDto>
            rowKey="id"
            columns={columns}
            dataSource={items}
            loading={assets.isPending}
            rowSelection={
              editable || removable
                ? { selectedRowKeys: selected, onChange: (keys) => setSelected(keys.map(String)) }
                : undefined
            }
            scroll={{ x: 640 }}
            pagination={pagination}
            locale={{ emptyText: '没有符合条件的素材' }}
          />
        ) : (
          <>
            {!items.length && (
              <Empty description={assets.isPending ? '正在读取素材…' : '没有符合条件的素材'} />
            )}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
                gap: 12,
              }}
            >
              {items.map((item) => (
                <Card
                  key={item.id}
                  size="small"
                  cover={
                    item.thumbnailUrl ? (
                      <img
                        alt=""
                        style={{ height: 112, objectFit: 'cover' }}
                        src={item.thumbnailUrl}
                        loading="lazy"
                      />
                    ) : undefined
                  }
                >
                  <Space direction="vertical">
                    <Button type="link" onClick={() => setInspect(item.id)}>
                      {item.name}
                    </Button>
                    <Status status={item.status} />
                    {(editable || removable) && (
                      <Checkbox
                        checked={selected.includes(item.id)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, item.id]
                              : selected.filter((id) => id !== item.id),
                          )
                        }
                      >
                        选择素材
                      </Checkbox>
                    )}
                  </Space>
                </Card>
              ))}
            </div>
            <Space style={{ marginTop: 12 }}>
              <Button
                disabled={pagination.current <= 1}
                onClick={() => pagination.onChange(pagination.current - 1, pagination.pageSize)}
              >
                上一页
              </Button>
              <Typography.Text>共 {pagination.total} 个素材</Typography.Text>
              <Button
                disabled={pagination.current * pagination.pageSize >= pagination.total}
                onClick={() => pagination.onChange(pagination.current + 1, pagination.pageSize)}
              >
                下一页
              </Button>
            </Space>
          </>
        )}
      </Card>
      <UploadPanel
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onInspect={(id) => setInspect(id)}
      />
      <Drawer
        title={active?.name ?? '素材详情'}
        width={580}
        open={!!inspect}
        onClose={() => setInspect(undefined)}
      >
        {detail.isError && (
          <Alert
            type="error"
            message={errorMessage(detail.error)}
            action={<Button onClick={() => void detail.refetch()}>重试</Button>}
          />
        )}
        {detail.isPending && !detail.isError && <p role="status">正在读取素材…</p>}
        {active && currentStatus && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Status status={currentStatus} />
            <Typography.Text>
              {types[active.type]} · {sizeText(active.sizeBytes)}
            </Typography.Text>
            <Space wrap>
              <Typography.Text strong>版权状态</Typography.Text>
              {editable ? (
                <Select
                  aria-label="版权状态"
                  disabled={mutation.isPending}
                  value={active.rightsType}
                  options={rightsTypeSchema.options.map((value) => ({
                    value,
                    label: licenseLabels[value],
                  }))}
                  onChange={(rightsType) =>
                    mutation.mutate(() => updateAsset(active.id, { rightsType }))
                  }
                  style={{ minWidth: 130 }}
                />
              ) : (
                <Tag>{licenseLabels[active.rightsType]}</Tag>
              )}
            </Space>
            {active.rightsType === 'UNKNOWN' && (
              <Typography.Text type="secondary">确认版权后才可用于粗剪或送审。</Typography.Text>
            )}
            {pending(currentStatus) && <Progress percent={status.data?.progress ?? 0} />}
            {status.data?.errorMessage && (
              <Alert message={status.data.errorMessage} type="error" showIcon />
            )}
            {currentStatus === 'READY' && !active.originalUrl && (
              <Button onClick={() => void detail.refetch()}>加载预览</Button>
            )}
            {active.type === 'VIDEO' && active.proxyUrl && (
              <video
                controls
                preload="metadata"
                src={active.proxyUrl}
                poster={active.posterUrl ?? undefined}
                style={{ width: '100%' }}
              />
            )}
            {active.type === 'AUDIO' && active.proxyUrl && (
              <audio controls preload="metadata" src={active.proxyUrl} />
            )}
            {active.type === 'IMAGE' && active.proxyUrl && (
              <img alt={active.name} src={active.proxyUrl} style={{ width: '100%' }} />
            )}
            {active.type === 'LUT' && (
              <Typography.Text type="secondary">
                三维调色 LUT（.cube），在调色工作台使用。
              </Typography.Text>
            )}
            {active.waveformUrl && (
              <img alt="音频波形" src={active.waveformUrl} style={{ width: '100%' }} />
            )}
            {active.originalUrl && (
              <a href={active.originalUrl} rel="noreferrer">
                下载原文件
              </a>
            )}
            <Space wrap>
              {editable && (
                <Button
                  loading={mutation.isPending}
                  onClick={() =>
                    mutation.mutate(() => updateAsset(active.id, { isPublic: !active.isPublic }))
                  }
                >
                  {active.isPublic ? '设为私有' : '设为公共'}
                </Button>
              )}
              {editable && (
                <Button
                  loading={mutation.isPending}
                  disabled={!['READY', 'FAILED'].includes(currentStatus)}
                  onClick={() => mutation.mutate(() => regenerateAsset(active.id))}
                >
                  重新生成代理
                </Button>
              )}
            </Space>
          </Space>
        )}
      </Drawer>
      <Modal
        title="批量打标签"
        open={tags !== undefined}
        okText="应用标签"
        cancelText="取消"
        confirmLoading={mutation.isPending}
        okButtonProps={{ disabled: !tags?.length }}
        onCancel={() => setTags(undefined)}
        onOk={() => {
          if (!tags?.length) return;
          mutation.mutate(() => tagAssets(selected, tags), {
            onSuccess: () => {
              setTags(undefined);
              setSelected([]);
            },
          });
        }}
      >
        <Select
          mode="tags"
          aria-label="素材标签"
          value={tags}
          onChange={(value) => setTags(value.map((tag) => tag.trim()).filter(Boolean))}
          placeholder="输入标签后按 Enter"
          style={{ width: '100%' }}
        />
      </Modal>
    </PageContainer>
  );
}
