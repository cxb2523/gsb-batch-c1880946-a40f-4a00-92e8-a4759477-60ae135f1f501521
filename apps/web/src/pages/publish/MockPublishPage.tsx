import { useQuery } from '@tanstack/react-query';
import { idSchema } from '@video/contracts';
import { Alert, Spin, Tag, Typography } from 'antd';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { publishApi } from '../../api/modules/publish.js';
import { labels } from './labels.js';

export function MockPublishPage() {
  const id = idSchema.safeParse(useParams().id).data ?? '';
  const video = useQuery({
    queryKey: ['publish-mock', id],
    queryFn: () => publishApi.video(id),
    enabled: !!id,
  });
  if (!id || video.error)
    return (
      <Alert
        type="error"
        message={video.error ? errorMessage(video.error) : '模拟发布内容不存在'}
      />
    );
  if (!video.data) return <Spin />;
  return (
    <section aria-label="模拟发布播放页">
      <Link to="/publish">返回发布中心</Link>
      <Typography.Title level={2}>{video.data.title}</Typography.Title>
      <Tag>{labels[video.data.platform]} · Mock</Tag>
      <div style={{ marginTop: 12 }}>
        <video
          controls
          playsInline
          preload="metadata"
          src={video.data.videoUrl}
          style={{ width: 'min(100%, 800px)', maxHeight: '70vh' }}
        />
      </div>
    </section>
  );
}
