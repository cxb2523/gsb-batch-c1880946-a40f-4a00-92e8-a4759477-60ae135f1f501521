import {
  type PermissionCode,
  assignUserDepartmentSchema,
  assignUserRolesSchema,
  permissionsListSchema,
  roleDtoSchema,
  rolePermissionsUpdateSchema,
  rolesPageSchema,
  successEnvelope,
  userWithRolesSchema,
  usersPageSchema,
} from '@video/contracts';

import { http } from '../client.js';

export async function listUsers(page: number, pageSize: number, keyword: string) {
  const { data } = await http.get<unknown>('/admin/users', { params: { page, pageSize, keyword } });
  return successEnvelope(usersPageSchema).parse(data).data;
}
export async function listRoles(page: number, pageSize: number, keyword = '') {
  const { data } = await http.get<unknown>('/admin/roles', { params: { page, pageSize, keyword } });
  return successEnvelope(rolesPageSchema).parse(data).data;
}
export async function listPermissions() {
  const { data } = await http.get<unknown>('/admin/permissions');
  return successEnvelope(permissionsListSchema).parse(data).data;
}
export async function assignRoles(userId: string, roleIds: string[]) {
  const input = assignUserRolesSchema.parse({ roleIds });
  const { data } = await http.put<unknown>('/admin/users/' + userId + '/roles', input);
  return successEnvelope(userWithRolesSchema).parse(data).data;
}
export async function assignDepartment(userId: string, departmentId: string) {
  const input = assignUserDepartmentSchema.parse({ departmentId });
  const { data } = await http.put<unknown>('/admin/users/' + userId + '/department', input);
  return successEnvelope(userWithRolesSchema).parse(data).data;
}
export async function changePermissions(roleId: string, permissions: PermissionCode[]) {
  const input = rolePermissionsUpdateSchema.parse({ permissions });
  const { data } = await http.put<unknown>('/admin/roles/' + roleId + '/permissions', input);
  return successEnvelope(roleDtoSchema).parse(data).data;
}
export async function roleChoices() {
  const first = await listRoles(1, 100);
  const items = [...first.items];
  for (let page = 2; page <= Math.ceil(first.total / 100); page++) {
    items.push(...(await listRoles(page, 100)).items);
  }
  return items;
}
