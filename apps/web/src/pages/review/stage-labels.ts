import type { Stage } from '@video/contracts';

export const stageLabels: Record<Stage, string> = {
  SORTING: '素材分拣',
  ROUGH_CUT: '粗剪',
  COLORING: '调色',
  INTERNAL_REVIEW: '内部审片',
  APPROVING: '正式审批',
  APPROVED: '已定版',
  PUBLISHED: '已发布',
};
