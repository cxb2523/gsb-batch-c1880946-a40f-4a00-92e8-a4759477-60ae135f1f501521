import type { PlatformAccountDto, PublishTaskDto } from '@video/contracts';

export const labels: Record<PlatformAccountDto['platform'], string> = {
  DOUYIN: '抖音',
  KUAISHOU: '快手',
  CHANNELS: '微信视频号',
  BILIBILI: '哔哩哔哩',
  XIAOHONGSHU: '小红书',
  YOUTUBE: 'YouTube',
};
export const accountLabels: Record<PlatformAccountDto['status'], string> = {
  ACTIVE: '已授权',
  INVALID: '待授权',
  EXPIRED: '已过期',
  DISABLED: '已停用',
};
export const taskLabels: Record<PublishTaskDto['status'], string> = {
  PENDING_EXPORT: '待导出',
  EXPORTING: '导出中',
  EXPORTED: '等待发布',
  PUBLISHING: '模拟发布中',
  PUBLISHED: '模拟发布成功',
  FAILED: '失败',
  CANCELED: '已取消',
};
