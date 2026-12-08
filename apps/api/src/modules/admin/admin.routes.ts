import {
  PermissionCode,
  assignUserDepartmentSchema,
  assignUserRolesSchema,
  departmentDtoSchema,
  departmentInputSchema,
  departmentListSchema,
  departmentUpdateSchema,
  errorEnvelopeSchema,
  idParamSchema,
  moveDepartmentSchema,
  permissionsListSchema,
  roleDtoSchema,
  roleListQuerySchema,
  rolePermissionsUpdateSchema,
  rolesPageSchema,
  successEnvelope,
  userListQuerySchema,
  userWithRolesSchema,
  usersPageSchema,
} from '@video/contracts';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import { bearerSecurity, envelope, requestAudit } from '../../shared/http.js';
import { authenticate, principalOf, requirePermission } from '../auth/auth.routes.js';
import type { AuthService } from '../auth/auth.service.js';
import { AdminService } from './admin.service.js';
import { DepartmentsService } from './departments.service.js';

const errors = {
  400: errorEnvelopeSchema,
  401: errorEnvelopeSchema,
  403: errorEnvelopeSchema,
  404: errorEnvelopeSchema,
  409: errorEnvelopeSchema,
};

export const adminRoutes: FastifyPluginAsyncZod<{ auth: AuthService; db: PrismaClient }> = (
  app,
  { auth, db },
) => {
  app.addHook('preHandler', authenticate(auth));
  app.get(
    '/departments',
    {
      preHandler: requirePermission(PermissionCode['department:read']),
      schema: {
        tags: ['admin'],
        summary: '读取可见部门树',
        security: bearerSecurity,
        response: { 200: successEnvelope(departmentListSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await new DepartmentsService(db, principalOf(request)).list()),
  );

  app.get(
    '/departments/:id',
    {
      preHandler: requirePermission(PermissionCode['department:read']),
      schema: {
        tags: ['admin'],
        summary: '读取部门详情',
        security: bearerSecurity,
        params: idParamSchema,
        response: { 200: successEnvelope(departmentDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new DepartmentsService(db, principalOf(request)).get(request.params.id),
      ),
  );

  app.post(
    '/departments',
    {
      preHandler: requirePermission(PermissionCode['department:write']),
      schema: {
        tags: ['admin'],
        summary: '新建部门',
        security: bearerSecurity,
        body: departmentInputSchema,
        response: { 201: successEnvelope(departmentDtoSchema), ...errors },
      },
    },
    async (request, reply) => {
      const result = await new DepartmentsService(db, principalOf(request)).create(
        request.body,
        requestAudit(request),
      );
      return reply.code(201).send(envelope(request, result));
    },
  );

  app.patch(
    '/departments/:id',
    {
      preHandler: requirePermission(PermissionCode['department:write']),
      schema: {
        tags: ['admin'],
        summary: '编辑部门',
        security: bearerSecurity,
        params: idParamSchema,
        body: departmentUpdateSchema,
        response: { 200: successEnvelope(departmentDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new DepartmentsService(db, principalOf(request)).update(
          request.params.id,
          request.body,
          requestAudit(request),
        ),
      ),
  );

  app.put(
    '/departments/:id/position',
    {
      preHandler: requirePermission(PermissionCode['department:write']),
      schema: {
        tags: ['admin'],
        summary: '移动或排序部门',
        security: bearerSecurity,
        params: idParamSchema,
        body: moveDepartmentSchema,
        response: { 200: successEnvelope(departmentDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new DepartmentsService(db, principalOf(request)).move(
          request.params.id,
          request.body,
          requestAudit(request),
        ),
      ),
  );

  app.delete(
    '/departments/:id',
    {
      preHandler: requirePermission(PermissionCode['department:delete']),
      schema: {
        tags: ['admin'],
        summary: '删除空部门',
        security: bearerSecurity,
        params: idParamSchema,
        response: { 200: successEnvelope(idParamSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new DepartmentsService(db, principalOf(request)).remove(
          request.params.id,
          requestAudit(request),
        ),
      ),
  );

  app.get(
    '/users',
    {
      preHandler: requirePermission(PermissionCode['user:read']),
      schema: {
        tags: ['admin'],
        summary: '查询可见用户',
        security: bearerSecurity,
        querystring: userListQuerySchema,
        response: { 200: successEnvelope(usersPageSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await new AdminService(db, principalOf(request)).users(request.query)),
  );

  app.put(
    '/users/:id/roles',
    {
      preHandler: requirePermission(PermissionCode['user:write']),
      schema: {
        tags: ['admin'],
        summary: '分配用户角色',
        security: bearerSecurity,
        params: idParamSchema,
        body: assignUserRolesSchema,
        response: { 200: successEnvelope(userWithRolesSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new AdminService(db, principalOf(request)).assignRoles(
          request.params.id,
          request.body.roleIds,
          requestAudit(request),
        ),
      ),
  );

  app.get(
    '/roles',
    {
      preHandler: requirePermission(PermissionCode['role:read']),
      schema: {
        tags: ['admin'],
        summary: '查询角色',
        security: bearerSecurity,
        querystring: roleListQuerySchema,
        response: { 200: successEnvelope(rolesPageSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await new AdminService(db, principalOf(request)).roles(request.query)),
  );

  app.put(
    '/users/:id/department',
    {
      preHandler: [
        requirePermission(PermissionCode['user:write']),
        requirePermission(PermissionCode['department:write']),
      ],
      schema: {
        tags: ['admin'],
        summary: '调整用户所属部门',
        security: bearerSecurity,
        params: idParamSchema,
        body: assignUserDepartmentSchema,
        response: { 200: successEnvelope(userWithRolesSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new AdminService(db, principalOf(request)).assignDepartment(
          request.params.id,
          request.body.departmentId,
          requestAudit(request),
        ),
      ),
  );

  app.get(
    '/permissions',
    {
      preHandler: requirePermission(PermissionCode['role:read']),
      schema: {
        tags: ['admin'],
        summary: '查询权限目录',
        security: bearerSecurity,
        response: { 200: successEnvelope(permissionsListSchema), ...errors },
      },
    },
    async (request) =>
      envelope(request, await new AdminService(db, principalOf(request)).permissions()),
  );

  app.put(
    '/roles/:id/permissions',
    {
      preHandler: requirePermission(PermissionCode['role:write']),
      schema: {
        tags: ['admin'],
        summary: '修改角色权限',
        security: bearerSecurity,
        params: idParamSchema,
        body: rolePermissionsUpdateSchema,
        response: { 200: successEnvelope(roleDtoSchema), ...errors },
      },
    },
    async (request) =>
      envelope(
        request,
        await new AdminService(db, principalOf(request)).updatePermissions(
          request.params.id,
          request.body.permissions,
          requestAudit(request),
        ),
      ),
  );
  return Promise.resolve();
};
