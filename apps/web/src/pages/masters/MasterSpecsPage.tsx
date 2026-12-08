import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type MasterSpecDto, type MasterSpecInput, masterSpecInputSchema } from '@video/contracts';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { Link } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { masterApi } from '../../api/modules/masters.js';
import { usePermission } from '../../auth/session.js';

const defaults: MasterSpecInput = {
  code: '',
  displayName: '',
  kind: 'MASTER',
  aspectRatio: '16:9',
  width: 1920,
  height: 1080,
  fps: 25,
  videoCodec: 'h264',
  videoBitrate: 16000,
  audioCodec: 'aac',
  audioBitrate: 320,
  audioChannels: 2,
  sampleRate: 48000,
  audioBitDepth: null,
  container: 'mp4',
  colorSpace: 'bt709',
  bitDepth: 8,
  audioLoudness: -23,
};
const choices = <T extends string | number>(values: readonly T[]) =>
  values.map((value) => ({ value, label: String(value) }));

function formInput(row: MasterSpecDto | null): MasterSpecInput {
  return row ? masterSpecInputSchema.strip().parse(row) : defaults;
}

export function MasterSpecsPage() {
  const canWrite = usePermission('master:spec_write');
  const [row, setRow] = useState<MasterSpecDto | null>();
  const [form] = Form.useForm<MasterSpecInput>();
  const cache = useQueryClient();
  const query = useQuery({ queryKey: ['master-specs'], queryFn: () => masterApi.specs() });
  const sync = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['master-specs'] }),
      cache.invalidateQueries({ queryKey: ['masters'] }),
    ]);
  };
  const save = useMutation({
    mutationFn: (input: MasterSpecInput) => {
      const parsed = masterSpecInputSchema.parse({
        ...input,
        kind: 'MASTER',
        audioBitDepth: input.audioCodec === 'pcm' ? (input.audioBitDepth ?? 16) : null,
      });
      return row ? masterApi.updateSpec(row.id, parsed) : masterApi.createSpec(parsed);
    },
    onSuccess: async () => {
      setRow(undefined);
      await sync();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => masterApi.removeSpec(id),
    onSuccess: sync,
  });
  function open(item: MasterSpecDto | null) {
    save.reset();
    form.setFieldsValue(formInput(item));
    setRow(item);
  }
  const codec = Form.useWatch('audioCodec', form);
  const error = query.error ?? remove.error;
  return (
    <section aria-label="母版规格">
      <Link to="/masters">返回母版库</Link>
      <Typography.Title level={2}>母版规格</Typography.Title>
      {error && <Alert type="error" showIcon message={errorMessage(error)} />}
      {canWrite && (
        <Button type="primary" onClick={() => open(null)}>
          新建自定义规格
        </Button>
      )}
      <Table<MasterSpecDto>
        rowKey="id"
        dataSource={query.data ?? []}
        loading={query.isPending}
        scroll={{ x: 730 }}
        pagination={false}
        columns={[
          {
            title: '规格名称',
            render: (_, item) => (
              <Space>
                {item.displayName}
                {item.builtin && <Tag>内置</Tag>}
              </Space>
            ),
          },
          { title: '编码', dataIndex: 'code' },
          {
            title: '画面',
            render: (_, item) =>
              item.width + '×' + item.height + ' · ' + item.fps + 'fps · ' + item.videoCodec,
          },
          { title: '颜色', render: (_, item) => item.colorSpace + ' / ' + item.bitDepth + ' bit' },
          {
            title: '音频',
            render: (_, item) =>
              item.audioLoudness +
              ' LUFS · ' +
              item.audioCodec +
              ' · ' +
              item.audioChannels +
              ' 声道',
          },
          {
            title: '操作',
            render: (_, item) =>
              canWrite && !item.builtin ? (
                <Space>
                  <Button onClick={() => open(item)}>编辑</Button>
                  <Popconfirm
                    title="移除此规格？已生成的母版会保留。"
                    onConfirm={() => remove.mutate(item.id)}
                  >
                    <Button danger>移除</Button>
                  </Popconfirm>
                </Space>
              ) : (
                '—'
              ),
          },
        ]}
      />
      {canWrite && (
        <Modal
          title={row ? '编辑母版规格' : '新建母版规格'}
          open={row !== undefined}
          forceRender
          confirmLoading={save.isPending}
          okText="保存规格"
          onOk={() => form.submit()}
          onCancel={() => setRow(undefined)}
        >
          {save.error && <Alert type="error" showIcon message={errorMessage(save.error)} />}
          <Form
            form={form}
            layout="vertical"
            initialValues={defaults}
            onFinish={(input) => save.mutate(input)}
          >
            <Form.Item label="规格名称" name="displayName" rules={[{ required: true }]}>
              <Input maxLength={64} />
            </Form.Item>
            <Form.Item
              label="规格编码"
              name="code"
              rules={[{ required: true, pattern: /^[A-Z][A-Z0-9_]*$/ }]}
            >
              <Input maxLength={64} />
            </Form.Item>
            <Space wrap align="start">
              <Form.Item label="画幅" name="aspectRatio" rules={[{ required: true }]}>
                <Select
                  options={choices(['16:9', '9:16', '1:1', '4:3', '2.39:1'])}
                  style={{ width: 100 }}
                />
              </Form.Item>
              <Form.Item label="宽度" name="width" rules={[{ required: true }]}>
                <InputNumber min={2} step={2} />
              </Form.Item>
              <Form.Item label="高度" name="height" rules={[{ required: true }]}>
                <InputNumber min={2} step={2} />
              </Form.Item>
              <Form.Item label="帧率" name="fps" rules={[{ required: true }]}>
                <Select options={choices([24, 25, 30, 50, 60])} style={{ width: 85 }} />
              </Form.Item>
            </Space>
            <Space wrap align="start">
              <Form.Item label="视频编码" name="videoCodec">
                <Select
                  options={choices(['h264', 'hevc', 'prores', 'av1'])}
                  style={{ width: 105 }}
                />
              </Form.Item>
              <Form.Item label="视频码率 (kbps)" name="videoBitrate" rules={[{ required: true }]}>
                <InputNumber min={1} />
              </Form.Item>
              <Form.Item label="封装" name="container">
                <Select options={choices(['mp4', 'mov', 'mkv'])} style={{ width: 85 }} />
              </Form.Item>
              <Form.Item label="色彩空间" name="colorSpace">
                <Select options={choices(['bt709', 'bt2020', 'srgb'])} style={{ width: 95 }} />
              </Form.Item>
              <Form.Item label="色深" name="bitDepth">
                <Select options={choices([8, 10])} style={{ width: 70 }} />
              </Form.Item>
            </Space>
            <Space wrap align="start">
              <Form.Item label="音频编码" name="audioCodec">
                <Select options={choices(['aac', 'pcm'])} style={{ width: 86 }} />
              </Form.Item>
              <Form.Item label="码率 (kbps)" name="audioBitrate" rules={[{ required: true }]}>
                <InputNumber min={1} />
              </Form.Item>
              <Form.Item label="采样率 (Hz)" name="sampleRate" rules={[{ required: true }]}>
                <InputNumber min={1} />
              </Form.Item>
              <Form.Item label="声道" name="audioChannels">
                <Select options={choices([1, 2, 6])} style={{ width: 68 }} />
              </Form.Item>
              {codec === 'pcm' && (
                <Form.Item label="PCM 位深" name="audioBitDepth">
                  <Select options={choices([16, 24, 32])} style={{ width: 85 }} />
                </Form.Item>
              )}
              <Form.Item label="目标响度 (LUFS)" name="audioLoudness" rules={[{ required: true }]}>
                <InputNumber min={-70} max={-5} />
              </Form.Item>
            </Space>
          </Form>
        </Modal>
      )}
    </section>
  );
}
