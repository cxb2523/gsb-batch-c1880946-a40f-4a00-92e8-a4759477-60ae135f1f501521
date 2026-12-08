import {
  type DepartmentInput,
  type DepartmentUpdate,
  type MoveDepartment,
  departmentDtoSchema,
  departmentInputSchema,
  departmentListSchema,
  departmentUpdateSchema,
  idParamSchema,
  moveDepartmentSchema,
  successEnvelope,
} from '@video/contracts';

import { http } from '../client.js';

const base = '/admin/departments';
const result = successEnvelope(departmentDtoSchema);

export async function listDepartments() {
  const { data } = await http.get<unknown>(base);
  return successEnvelope(departmentListSchema).parse(data).data;
}

export async function createDepartment(input: DepartmentInput) {
  const { data } = await http.post<unknown>(base, departmentInputSchema.parse(input));
  return result.parse(data).data;
}

export async function updateDepartment(id: string, input: DepartmentUpdate) {
  const { data } = await http.patch<unknown>(base + '/' + id, departmentUpdateSchema.parse(input));
  return result.parse(data).data;
}

export async function moveDepartment(id: string, input: MoveDepartment) {
  const { data } = await http.put<unknown>(
    base + '/' + id + '/position',
    moveDepartmentSchema.parse(input),
  );
  return result.parse(data).data;
}

export async function deleteDepartment(id: string) {
  const { data } = await http.delete<unknown>(base + '/' + id);
  return successEnvelope(idParamSchema).parse(data).data;
}
