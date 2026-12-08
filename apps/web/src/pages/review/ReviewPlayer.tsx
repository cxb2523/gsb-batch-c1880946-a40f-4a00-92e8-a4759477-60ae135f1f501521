import { useQuery } from '@tanstack/react-query';
import { Alert, Empty, Spin } from 'antd';
import { type RefObject, useEffect, useState } from 'react';

import { errorMessage } from '../../api/errors.js';
import { getReviewPlayback } from '../../api/modules/review.js';

export function ReviewPlayer({ id, player }: { id: string; player: RefObject<HTMLVideoElement> }) {
  const [fallback, setFallback] = useState(false);
  const query = useQuery({
    queryKey: ['review-playback', id],
    queryFn: () => getReviewPlayback(id),
    refetchOnWindowFocus: false,
  });
  const playback = query.data;
  const hlsPath = playback?.hlsPath
    ? `${import.meta.env.BASE_URL}${playback.hlsPath.slice(1)}`
    : undefined;

  useEffect(() => {
    const element = player.current;
    if (!element || !hlsPath || fallback) return;
    const native = element.canPlayType('application/vnd.apple.mpegurl');
    if (native === 'probably') {
      element.setAttribute('src', hlsPath);
      return;
    }
    let canceled = false;
    let destroy: (() => void) | undefined;
    // hls.js Getting Started and web worker options, https://github.com/video-dev/hls.js (2026-12-04).
    void Promise.all([import('hls.js/light'), import('hls.js/dist/hls.worker.js?url')])
      .then(([{ default: Hls }, { default: workerPath }]) => {
        if (canceled) return;
        if (!Hls.isSupported()) {
          if (native) element.setAttribute('src', hlsPath);
          else setFallback(true);
          return;
        }
        const hls = new Hls({ workerPath, enableWorker: true });
        destroy = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_event, detail) => {
          if (detail.fatal) {
            console.warn('审片 HLS 播放切换到 MP4', detail.details);
            setFallback(true);
          }
        });
        hls.loadSource(hlsPath);
        hls.attachMedia(element);
      })
      .catch(() => {
        if (!canceled) {
          console.warn('审片 HLS 播放组件加载失败');
          setFallback(true);
        }
      });
    return () => {
      canceled = true;
      destroy?.();
    };
  }, [fallback, hlsPath, player]);

  if (query.isPending) return <Spin />;
  if (query.isError) return <Alert type="error" message={errorMessage(query.error)} />;
  if (!playback?.mp4Url) return <Empty description="此版本暂无可用的审片代理" />;
  return (
    <div>
      <p>{playback.mode === 'graded' ? '带调色预览' : '未调色预览'}</p>
      {fallback && hlsPath && <Alert type="warning" message="HLS 播放不可用，已切换至 MP4 代理" />}
      <video
        aria-label="审片播放器"
        ref={player}
        src={fallback || !hlsPath ? playback.mp4Url : undefined}
        onError={() => {
          if (hlsPath && !fallback) setFallback(true);
        }}
        controls
        playsInline
        preload="metadata"
        style={{ width: '100%', maxHeight: '55vh', background: '#141c26' }}
      />
    </div>
  );
}
