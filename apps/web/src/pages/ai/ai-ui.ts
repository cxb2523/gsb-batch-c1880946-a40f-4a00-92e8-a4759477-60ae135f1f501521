import type { AIGenerationJobDto, WorkflowGraph } from '@video/contracts';

export const emptyGraph = (): WorkflowGraph => ({ version: 1, nodes: [], links: [], outputs: [] });
export const newGraphId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
export const states: Record<AIGenerationJobDto['state'], string> = {
  QUEUED: '待调度',
  SUBMITTED: '引擎排队或回填',
  RUNNING: '生成中',
  SUCCEEDED: '已完成',
  FAILED: '失败',
  CANCELED: '已取消',
};
export const activeAI = (state: string) => ['QUEUED', 'SUBMITTED', 'RUNNING'].includes(state);
export function exportJson(filename: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 3000);
}
