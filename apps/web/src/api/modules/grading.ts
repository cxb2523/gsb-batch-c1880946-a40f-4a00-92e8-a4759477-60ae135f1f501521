import {
  type SaveColorGrades,
  colorGradesDtoSchema,
  editorRenderResultSchema,
  gradePreviewDtoSchema,
  lutListDtoSchema,
  saveColorGradesSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

export async function getGrades(id: string) {
  const { data } = await http.get<unknown>(`/versions/${id}/grades`);
  return successEnvelope(colorGradesDtoSchema).parse(data).data;
}

export async function saveGrades(id: string, input: SaveColorGrades) {
  const { data } = await http.put<unknown>(
    `/versions/${id}/grades`,
    saveColorGradesSchema.parse(input),
  );
  return successEnvelope(colorGradesDtoSchema).parse(data).data;
}

export async function gradePreview(id: string) {
  const { data } = await http.get<unknown>(`/versions/${id}/grade-preview`);
  return successEnvelope(gradePreviewDtoSchema).parse(data).data;
}

export async function submitGradePreview(id: string, reference = false) {
  const { data } = await http.post<unknown>(
    `/versions/${id}/grade-preview${reference ? '/reference' : ''}`,
  );
  return successEnvelope(editorRenderResultSchema).parse(data).data;
}

export async function listLuts(keyword: string, signal: AbortSignal) {
  const { data } = await http.get<unknown>('/luts', { params: { keyword }, signal });
  return successEnvelope(lutListDtoSchema).parse(data).data;
}
