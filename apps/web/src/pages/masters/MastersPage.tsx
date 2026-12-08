import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type MasterRenderDto, idSchema, masterRenderStatusSchema } from '@video/contracts';
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Pagination,
  Popconfirm,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useDeferredValue, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { masterApi } from '../../api/modules/masters.js';
import { usePermission } from '../../auth/session.js';

const statusLabels: Record<MasterRenderDto['status'], string> = {
  PENDING: '待渲染',
  RENDERING: '渲染中',
  READY: '可用',
  FAILED: '失败',
  SUPERSEDED: '已过期',
};
const pageSize = 25;
const inProgress = ({ status }: MasterRenderDto) => status === 'PENDING' || status === 'RENDERING';

export function MastersPage() {
  const [params, setParams] = useSearchParams();
  const version = idSchema.safeParse(params.get('version')).data;
  const [keyword, search] = useState('');
  const searchKey = useDeferredValue(keyword);
  const [filterSpec, setSpec] = useState<string>();
  const [status, setStatus] = useState<MasterRenderDto['status']>();
  const [selected, select] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const create = usePermission('master:create');
  const remove = usePermission('master:delete');
  const cache = useQueryClient();
  const { message } = App.useApp();
  const versions = useQuery({
    queryKey: ['master-versions', searchKey],
    queryFn: () => masterApi.versions(searchKey),
  });
  const specs = useQuery({ queryKey: ['master-specs'], queryFn: () => masterApi.specs() });
  const list = useQuery({
    queryKey: ['masters', version, filterSpec, status, page],
    queryFn: () =>
      masterApi.list({ versionId: version, specId: filterSpec, status, page, pageSize }),
    refetchInterval: ({ state }) => (state.data?.items.some(inProgress) ? 1500 : false),
  });
  const invalidate = () => cache.invalidateQueries({ queryKey: ['masters'] });
  const render = useMutation({
    mutationFn: (data: { id: string; specs: string[] }) => masterApi.render(data.id, data.specs),
    onSuccess: async () => {
      setStatus(undefined);
      setSpec(undefined);
      setPage(1);
      await invalidate();
    },
  });
  const discard = useMutation({
    mutationFn: (id: string) => masterApi.remove(id),
    onSuccess: invalidate,
  });
  const download = useMutation({
    mutationFn: (id: string) => masterApi.download(id),
    onSuccess: ({ url }) => {
      const link = document.createElement('a');
      link.href = url;
      link.rel = 'noopener';
      link.click();
    },
    onError: (error) => {
      void message.error(errorMessage(error));
    },
  });
  const groups = new Map<string, MasterRenderDto[]>();
  for (const row of list.data?.items ?? []) {
    const rows = groups.get(row.versionId) ?? [];
    rows.push(row);
    groups.set(row.versionId, rows);
  }
  const versionOptions = (versions.data ?? []).map((row) => ({
    value: row.id,
    label: row.projectName + ' · V' + row.versionNo + ' ' + row.title,
  }));
  if (version && !versionOptions.some(({ value }) => value === version)) {
    const first = groups.get(version)?.[0];
    versionOptions.push({
      value: version,
      label: first ? 'V' + first.versionNo + ' ' + first.versionTitle : '当前剪辑版本',
    });
  }
  const options = (specs.data ?? []).map(({ id, displayName, width, height }) => ({
    value: id,
    label: displayName + ' · ' + width + '×' + height,
  }));
  const error = list.error ?? specs.error ?? versions.error ?? render.error ?? discard.error;
  return (
    <section aria-label="母版库">
      <Typography.Title level={2}>母版库</Typography.Title>
      {error && <Alert type="error" showIcon message={errorMessage(error)} />}
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        <Space wrap>
          <Select
            aria-label="筛选版本"
            placeholder="选择版本"
            style={{ width: 285 }}
            allowClear
            showSearch
            filterOption={false}
            onSearch={search}
            loading={versions.isFetching}
            value={version}
            options={versionOptions}
            onChange={(value: string | undefined) => {
              setPage(1);
              setParams(value ? { version: value } : {});
            }}
          />
          <Select
            aria-label="筛选规格"
            placeholder="全部规格"
            style={{ width: 220 }}
            allowClear
            value={filterSpec}
            options={options}
            onChange={(value: string | undefined) => {
              setPage(1);
              setSpec(value);
            }}
          />
          <Select
            aria-label="筛选状态"
            placeholder="全部状态"
            style={{ width: 150 }}
            allowClear
            value={status}
            options={masterRenderStatusSchema.options.map((value) => ({
              value,
              label: statusLabels[value],
            }))}
            onChange={(value: MasterRenderDto['status'] | undefined) => {
              setPage(1);
              setStatus(value);
            }}
          />
          <Link to="/masters/specs">查看母版规格</Link>
        </Space>
        {create && version && (
          <Space wrap>
            <Select
              mode="multiple"
              aria-label="渲染规格"
              value={selected}
              onChange={select}
              options={options}
              style={{ minWidth: 280 }}
              placeholder="选择要渲染的规格"
              maxCount={20}
            />
            <Button
              type="primary"
              loading={render.isPending}
              disabled={!selected.length}
              onClick={() => render.mutate({ id: version, specs: selected })}
            >
              批量渲染
            </Button>
          </Space>
        )}
        {list.isPending ? (
          <Spin />
        ) : !groups.size ? (
          <Empty description="暂无母版" />
        ) : (
          [...groups].map(([id, rows]) => {
            const versionRow = rows[0];
            if (!versionRow) return null;
            return (
              <Card key={id} title={`V${versionRow.versionNo} · ${versionRow.versionTitle}`}>
                <Table<MasterRenderDto>
                  rowKey="id"
                  dataSource={rows}
                  pagination={false}
                  scroll={{ x: 620 }}
                  columns={[
                    { title: '规格', render: (_, row) => row.specName },
                    {
                      title: '状态',
                      render: (_, row) => (
                        <Space direction="vertical" size={0}>
                          <Tag
                            color={
                              row.stale ? 'orange' : row.status === 'READY' ? 'green' : undefined
                            }
                          >
                            {statusLabels[row.status]}
                          </Tag>
                          {inProgress(row) && (
                            <Progress percent={row.progress} style={{ width: 125 }} />
                          )}
                          {row.errorMessage && (
                            <Typography.Text
                              type="danger"
                              ellipsis={{ tooltip: row.errorMessage }}
                              style={{ maxWidth: 270 }}
                            >
                              {row.errorMessage}
                            </Typography.Text>
                          )}
                        </Space>
                      ),
                    },
                    {
                      title: '大小',
                      render: (_, row) =>
                        row.sizeBytes ? (Number(row.sizeBytes) / 1048576).toFixed(2) + ' MiB' : '—',
                    },
                    {
                      title: '操作',
                      render: (_, row) => (
                        <Space wrap>
                          {(row.status === 'READY' || row.status === 'SUPERSEDED') && (
                            <Button
                              loading={download.isPending && download.variables === row.id}
                              onClick={() => download.mutate(row.id)}
                            >
                              下载
                            </Button>
                          )}
                          {remove && !inProgress(row) && (
                            <Popconfirm
                              title="从母版库移除这条记录？文件会保留。"
                              onConfirm={() => discard.mutate(row.id)}
                            >
                              <Button danger>移除</Button>
                            </Popconfirm>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </Card>
            );
          })
        )}
        <Pagination
          current={page}
          pageSize={pageSize}
          total={list.data?.total ?? 0}
          onChange={setPage}
          showSizeChanger={false}
        />
      </Space>
    </section>
  );
}
