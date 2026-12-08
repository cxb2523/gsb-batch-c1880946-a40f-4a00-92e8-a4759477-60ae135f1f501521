import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type AIWorkflowDto, aiWorkflowImportSchema } from '@video/contracts';
import { Alert, Button, Input, List, Select, Space, Tag, Typography } from 'antd';
import { useRef, useState } from 'react';
import { Link } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { aiApi } from '../../api/modules/ai.js';
import { useSafeNavigate } from '../../auth/navigation.js';
import { usePermission } from '../../auth/session.js';
import { emptyGraph, exportJson } from './ai-ui.js';

export function WorkflowLibrary() {
  const edit = usePermission('ai_workflow:edit');
  const remove = usePermission('ai_workflow:delete');
  const navigate = useSafeNavigate();
  const cache = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [keyword, setKeyword] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'LOCAL_COMFY' | 'VENDOR_API'>('LOCAL_COMFY');
  const list = useQuery({
    queryKey: ['ai-workflows', keyword],
    queryFn: () => aiApi.workflows(keyword),
  });
  const action = useMutation({
    mutationFn: (run: () => Promise<AIWorkflowDto | void>) => run(),
    onSuccess: async (row) => {
      void cache.invalidateQueries({ queryKey: ['ai-workflows'] });
      if (row) await navigate('/ai/workflows/' + row.id);
    },
  });
  return (
    <section>
      <Typography.Title level={2}>AI 工作流</Typography.Title>
      {(list.error || action.error) && (
        <Alert type="error" message={errorMessage(list.error ?? action.error)} />
      )}
      <Space wrap>
        <Input.Search
          aria-label="搜索工作流"
          placeholder="搜索工作流"
          onSearch={(value) => setKeyword(value.trim())}
          allowClear
        />
        {edit && (
          <>
            <Input
              aria-label="工作流名称"
              placeholder="工作流名称"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={128}
            />
            <Select
              aria-label="引擎类型"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'LOCAL_COMFY', label: '本地引擎' },
                { value: 'VENDOR_API', label: '厂商 Mock' },
              ]}
            />
            <Button
              type="primary"
              disabled={!name.trim()}
              loading={action.isPending}
              onClick={() =>
                action.mutate(() => {
                  const common = {
                    name: name.trim(),
                    outputKind: 'VIDEO' as const,
                    visibility: 'DEPARTMENT' as const,
                    tags: [],
                  };
                  return kind === 'LOCAL_COMFY'
                    ? aiApi.create({ ...common, kind, graphJson: emptyGraph() })
                    : aiApi.create({ ...common, kind, graphJson: {} });
                })
              }
            >
              新建工作流
            </Button>
            <Button onClick={() => file.current?.click()}>导入 blueprint</Button>
            <input
              hidden
              ref={file}
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!selected) return;
                action.mutate(async () => {
                  if (selected.size > 2 * 1024 * 1024) throw new Error('工作流文件超过 2 MiB');
                  const parsed = aiWorkflowImportSchema.parse({
                    name: selected.name.replace(/\.json$/i, '').slice(0, 128),
                    blueprint: JSON.parse(await selected.text()) as unknown,
                  });
                  return aiApi.import(parsed.blueprint, parsed.name);
                });
              }}
            />
          </>
        )}
      </Space>
      <List
        loading={list.isPending}
        dataSource={list.data?.items ?? []}
        renderItem={(row) => (
          <List.Item key={row.id}>
            <Space wrap>
              <Link to={`/ai/workflows/${row.id}`}>{row.name}</Link>
              <Tag>v{row.version}</Tag>
              <Tag>{row.kind === 'LOCAL_COMFY' ? '本地引擎' : '厂商 Mock'}</Tag>
              {row.tags.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
              <Button
                size="small"
                onClick={() =>
                  action.mutate(async () => {
                    exportJson(row.name + '.json', await aiApi.export(row.id));
                  })
                }
              >
                导出 JSON
              </Button>
              {edit && (
                <Button size="small" onClick={() => action.mutate(() => aiApi.duplicate(row.id))}>
                  复制
                </Button>
              )}
              {remove && !row.isBuiltin && (
                <Button
                  size="small"
                  danger
                  onClick={() => {
                    if (window.confirm(`删除工作流「${row.name}」？已生成的素材仍可使用。`))
                      action.mutate(async () => {
                        await aiApi.remove(row.id);
                      });
                  }}
                >
                  删除
                </Button>
              )}
            </Space>
          </List.Item>
        )}
      />
    </section>
  );
}
