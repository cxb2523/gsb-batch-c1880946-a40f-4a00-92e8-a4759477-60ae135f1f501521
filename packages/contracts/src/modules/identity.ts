import { z } from 'zod';

import {
  boundedArray,
  entityDtoFields,
  idSchema,
  isoDateTimeSchema,
  nonNegativeIntSchema,
  paginationQuerySchema,
} from '../common/scalars.js';
import { userStatusSchema } from '../domain-enums.js';
import { permissionCodeSchema } from '../permissions.js';

const usernameSchema = z.string().trim().min(1).max(64);
const passwordSchema = z.string().min(12).max(128);
const emailSchema = z.string().trim().email().max(255);
const displayNameSchema = z.string().trim().min(1).max(64);
export const loginInputSchema = z
  .object({ username: usernameSchema, password: z.string().min(1).max(128) })
  .strict();
export type LoginInput = z.infer<typeof loginInputSchema>;

export const departmentInputSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(128),
    parentId: idSchema.nullable().optional(),
    leaderId: idSchema.nullable().optional(),
    order: nonNegativeIntSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export const moveDepartmentSchema = z
  .object({ parentId: idSchema.nullable(), order: nonNegativeIntSchema })
  .strict();
export const departmentUpdateSchema = departmentInputSchema
  .omit({ parentId: true, order: true })
  .partial()
  .strict();
export const departmentDtoSchema = departmentInputSchema.required().extend({
  ...entityDtoFields,
  path: z.string(),
  level: nonNegativeIntSchema,
  leaderName: displayNameSchema.nullable(),
});
export const departmentListSchema = z.array(departmentDtoSchema);
export const assignUserDepartmentSchema = z.object({ departmentId: idSchema }).strict();

export const userCreateSchema = z
  .object({
    username: usernameSchema,
    email: emailSchema.nullable().optional(),
    displayName: displayNameSchema,
    departmentId: idSchema,
    password: passwordSchema,
    roleIds: boundedArray(idSchema, 100, 1),
  })
  .strict();
export const userUpdateSchema = userCreateSchema
  .omit({ password: true, roleIds: true })
  .partial()
  .extend({
    status: userStatusSchema.optional(),
  })
  .strict();
export const assignUserRolesSchema = z
  .object({ roleIds: boundedArray(idSchema, 100, 1) })
  .strict();
export const resetPasswordSchema = z.object({ password: passwordSchema }).strict();
export const userDtoSchema = z.object({
  ...entityDtoFields,
  username: usernameSchema,
  email: emailSchema.nullable(),
  displayName: displayNameSchema,
  departmentId: idSchema,
  status: userStatusSchema,
  lastLoginAt: isoDateTimeSchema.nullable(),
});
export const userListQuerySchema = paginationQuerySchema
  .extend({
    status: userStatusSchema.optional(),
    departmentId: idSchema.optional(),
    sortBy: z.enum(['createdAt', 'updatedAt', 'username', 'displayName']).default('createdAt'),
  })
  .strict();

export const roleInputSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
    name: displayNameSchema,
    description: z.string().max(255).nullable().optional(),
    permissions: boundedArray(permissionCodeSchema, 200),
  })
  .strict();
export const roleDtoSchema = roleInputSchema.extend({ ...entityDtoFields, isBuiltin: z.boolean() });
export const permissionDtoSchema = z.object({
  id: idSchema,
  code: permissionCodeSchema,
  description: z.string().nullable(),
});
export const currentUserSchema = userDtoSchema.extend({
  roles: z.array(z.string().min(1).max(64)),
  permissions: z.array(permissionCodeSchema),
});
export const sessionDtoSchema = z.object({
  accessToken: z.string().min(1),
  user: currentUserSchema,
});
export const signedOutSchema = z.object({ signedOut: z.literal(true) });
export const roleListQuerySchema = paginationQuerySchema.strict();
export const rolePermissionsUpdateSchema = roleInputSchema.pick({ permissions: true });
export const userWithRolesSchema = userDtoSchema.extend({
  roleIds: z.array(idSchema),
  roles: z.array(z.string()),
});
export function pageOf<T extends z.ZodTypeAny>(item: T) {
  return z.object({ items: z.array(item), total: nonNegativeIntSchema });
}
export const usersPageSchema = pageOf(userWithRolesSchema);
export const rolesPageSchema = pageOf(roleDtoSchema);
export const permissionsListSchema = z.array(permissionDtoSchema);
export type DepartmentDto = z.infer<typeof departmentDtoSchema>;
export type DepartmentInput = z.infer<typeof departmentInputSchema>;
export type DepartmentUpdate = z.infer<typeof departmentUpdateSchema>;
export type MoveDepartment = z.infer<typeof moveDepartmentSchema>;
export type UserDto = z.infer<typeof userDtoSchema>;
export type RoleDto = z.infer<typeof roleDtoSchema>;
export type CurrentUser = z.infer<typeof currentUserSchema>;
export type SessionDto = z.infer<typeof sessionDtoSchema>;
export type UserListQuery = z.output<typeof userListQuerySchema>;
export type RoleListQuery = z.output<typeof roleListQuerySchema>;
export type UserWithRoles = z.infer<typeof userWithRolesSchema>;
