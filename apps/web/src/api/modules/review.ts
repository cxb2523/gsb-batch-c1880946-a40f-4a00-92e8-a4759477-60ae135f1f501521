import {
  type ApprovalTemplateInput,
  type CreateReviewComment,
  type ResolveReviewComment,
  type ReturnableStage,
  type Stage,
  aiLicenseWarningsSchema,
  approvalInstanceDtoSchema,
  approvalRolesSchema,
  approvalTemplateDtoSchema,
  approvalTemplateInputSchema,
  approveNodeSchema,
  createCommentSchema,
  editorRenderResultSchema,
  rejectNodeSchema,
  resolveCommentSchema,
  reviewCommentDtoSchema,
  reviewPlaybackSchema,
  stageChecksDtoSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

const version = (id: string) => `/versions/${id}`;

export async function stageChecks(id: string, ungraded: boolean) {
  const { data } = await http.get<unknown>(`${version(id)}/stage-checks`, {
    params: { ungraded: String(ungraded) },
  });
  return successEnvelope(stageChecksDtoSchema).parse(data).data;
}
export async function advance(id: string, toStage: Stage, useUngradedPreview: boolean) {
  await http.post(`${version(id)}/advance-stage`, { toStage, useUngradedPreview });
}
export async function renderReviewReference(id: string) {
  const { data } = await http.post<unknown>(`${version(id)}/review-preview`);
  return successEnvelope(editorRenderResultSchema).parse(data).data;
}
export async function getReviewPlayback(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/review/playback`);
  return successEnvelope(reviewPlaybackSchema).parse(data).data;
}
export async function reviewAILicenses(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/review/ai-license`);
  return successEnvelope(aiLicenseWarningsSchema).parse(data).data;
}
export async function getComments(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/comments`);
  return successEnvelope(reviewCommentDtoSchema.array()).parse(data).data;
}
export async function addComment(id: string, input: CreateReviewComment) {
  await http.post(`${version(id)}/comments`, createCommentSchema.parse(input));
}
export async function resolveComment(id: string, input: ResolveReviewComment) {
  await http.post(`/comments/${id}/resolve`, resolveCommentSchema.parse(input));
}
export async function listTemplates() {
  const { data } = await http.get<unknown>('/approval-templates');
  return successEnvelope(approvalTemplateDtoSchema.array()).parse(data).data;
}
export async function listApprovalRoles() {
  const { data } = await http.get<unknown>('/approval-templates/roles');
  return successEnvelope(approvalRolesSchema).parse(data).data;
}
export async function saveApprovalTemplate(id: string | null, input: ApprovalTemplateInput) {
  const payload = approvalTemplateInputSchema.parse(input);
  const { data } = id
    ? await http.put<unknown>(`/approval-templates/${id}`, payload)
    : await http.post<unknown>('/approval-templates', payload);
  return successEnvelope(approvalTemplateDtoSchema).parse(data).data;
}
export async function submitApproval(id: string, templateId: string) {
  const { data } = await http.post<unknown>(`${version(id)}/submit-approval`, { templateId });
  return successEnvelope(approvalInstanceDtoSchema).parse(data).data;
}
export async function approvalHistory(id: string) {
  const { data } = await http.get<unknown>(`${version(id)}/approvals`);
  return successEnvelope(approvalInstanceDtoSchema.array()).parse(data).data;
}
export async function approvalDetail(id: string) {
  const { data } = await http.get<unknown>(`/approval-instances/${id}`);
  return successEnvelope(approvalInstanceDtoSchema).parse(data).data;
}
export async function approvalTasks() {
  const { data } = await http.get<unknown>('/approval-tasks');
  return successEnvelope(approvalInstanceDtoSchema.array()).parse(data).data;
}
export async function vote(nodeId: string, comment: string, target?: ReturnableStage) {
  const { data } = await http.post<unknown>(
    `/approval-nodes/${nodeId}/${target ? 'reject' : 'approve'}`,
    target
      ? rejectNodeSchema.parse({ returnToStage: target, comment })
      : approveNodeSchema.parse({ comment }),
  );
  return successEnvelope(approvalInstanceDtoSchema).parse(data).data;
}
