import type { Readable } from 'node:stream';

import type { AINodeIssue, AINodeType, JsonValue, WorkflowGraph } from '@video/contracts';

export type EngineKind = 'LOCAL_COMFY' | 'VENDOR_API';
export type Models = { category: string; filename: string }[];
export type OutputRef = { filename: string; folder?: string; scope?: string; nodeId?: string };
export type EngineRequest = {
  attemptId: string;
  graph: WorkflowGraph | Record<string, JsonValue>;
  params: Record<string, JsonValue>;
};
export type EngineStatus = {
  state: 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  progress?: number;
  outputs?: OutputRef[];
  error?: string;
};
export interface AIEngine {
  readonly kind: EngineKind;
  readonly mock: boolean;
  probe(): Promise<{ nodes: AINodeType[]; devices: Record<string, JsonValue>[] }>;
  nodeTypes(): Promise<AINodeType[]>;
  models(): Promise<Models>;
  submit(request: EngineRequest): Promise<string>;
  poll(externalId: string): Promise<EngineStatus>;
  cancel(externalId: string): Promise<boolean>;
  fetchOutput(output: OutputRef): Promise<{ stream: Readable; size?: number }>;
  uploadImage?(filename: string, localPath: string): Promise<string>;
}

export const redactEngineText = (message: string) =>
  message
    .replace(/https?:\/\/[^\s"']+/gi, '[地址已隐藏]')
    .replace(/(Bearer\s+|(?:api[_-]?key|token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[已隐藏]')
    .replace(/(?:[a-z]:[\\/]|\/(?:home|opt|workspace|app|mnt)\/)[^\s"']+/gi, '[路径已隐藏]')
    .slice(0, 2000);

export class EngineError extends Error {
  constructor(
    message: string,
    readonly issues: AINodeIssue[] = [],
    readonly status?: number,
  ) {
    super(redactEngineText(message));
  }
}
