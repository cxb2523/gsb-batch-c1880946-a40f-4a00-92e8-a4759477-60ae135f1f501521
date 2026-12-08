import { useQuery, useQueryClient } from '@tanstack/react-query';
import { assetFileAccept } from '@video/contracts';
import { Alert, Button, Drawer, Progress, Space, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { getAssetStatus } from '../../api/modules/assets.js';
import { uploadAsset } from './upload.js';

const labels = { checksum: '校验文件', upload: '直传对象存储', submit: '提交后台处理' };

export function UploadPanel({
  open,
  onClose,
  onInspect,
}: {
  open: boolean;
  onClose: () => void;
  onInspect: (id: string) => void;
}) {
  const cache = useQueryClient();
  const controller = useRef<AbortController>();
  const [file, setFile] = useState<File>();
  const [progress, setProgress] = useState<{ phase: keyof typeof labels; percent: number }>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<{ id: string; reused: boolean }>();
  const [running, setRunning] = useState(false);
  const status = useQuery({
    queryKey: ['assets', result?.id, 'status'],
    queryFn: () => {
      if (!result) throw new Error('缺少待处理素材');
      return getAssetStatus(result.id);
    },
    enabled: open && !!result && !result.reused,
    refetchInterval: (query) => {
      const state = query.state.data?.status;
      return state && ['READY', 'FAILED', 'QUARANTINED'].includes(state) ? false : 2000;
    },
    retry: false,
  });
  useEffect(() => () => controller.current?.abort(), []);

  async function start() {
    if (!file || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    setError(undefined);
    setResult(undefined);
    setProgress({ phase: 'checksum', percent: 0 });
    try {
      const uploaded = await uploadAsset(file, abort.signal, (phase, percent) =>
        setProgress({ phase, percent }),
      );
      setResult(uploaded);
      void cache.invalidateQueries({ queryKey: ['assets'] });
    } catch (failure) {
      const message = abort.signal.aborted
        ? '上传已暂停。继续时会复用存储端已有分片。'
        : failure instanceof Error && failure.name === 'Error'
          ? failure.message
          : errorMessage(failure);
      setError(message);
    } finally {
      controller.current = undefined;
      setRunning(false);
    }
  }

  return (
    <Drawer title="上传素材" width={460} open={open} onClose={onClose}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">
          每个文件最多 20 GiB。重新选择同一文件可继续上传。
        </Typography.Text>
        <input
          aria-label="选择素材文件"
          type="file"
          accept={assetFileAccept}
          disabled={running}
          onChange={(event) => {
            setFile(event.target.files?.[0]);
            setProgress(undefined);
            setError(undefined);
            setResult(undefined);
          }}
        />
        <Space>
          <Button
            type="primary"
            disabled={!file || running || !!result}
            onClick={() => void start()}
          >
            开始或继续上传
          </Button>
          {running && <Button onClick={() => controller.current?.abort()}>暂停上传</Button>}
        </Space>
        {progress && (
          <div aria-live="polite">
            {labels[progress.phase]}
            <Progress percent={progress.percent} status={running ? 'active' : 'normal'} />
          </div>
        )}
        {error && <Alert message={error} type={running ? 'warning' : 'info'} showIcon />}
        {result && (
          <>
            <Alert
              type="success"
              showIcon
              message={
                result.reused ? '秒传完成，已复用现有素材' : '分片已提交，后台正在合并和处理'
              }
            />
            {status.data && !result.reused && (
              <div aria-live="polite">
                {status.data.status === 'READY'
                  ? '素材已就绪'
                  : (status.data.errorMessage ?? '后台处理')}
                <Progress
                  percent={status.data.progress}
                  status={
                    ['QUARANTINED', 'FAILED'].includes(status.data.status) ? 'exception' : 'normal'
                  }
                />
              </div>
            )}
            <Button
              onClick={() => {
                onInspect(result.id);
                onClose();
              }}
            >
              查看素材
            </Button>
          </>
        )}
      </Space>
    </Drawer>
  );
}
