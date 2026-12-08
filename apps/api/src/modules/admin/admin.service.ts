import { Prisma, type PrismaClient } from '@prisma/client';
import {
  ErrorCode,
  type PermissionCode,
  type RoleListQuery,
  type UserListQuery,
  permissionDtoSchema,
  roleDtoSchema,
} from '@video/contracts';

import { AppError, forbidden, notFound, type requestAudit } from '../../shared/http.js';
import {
  activeAdmins,
  companyRoles,
  visibleDepartments,
  visibleUsers,
} from '../../shared/visibility.js';
import { type Principal, userSelect, userWithRoles } from '../auth/identity.js';

const roleSelect = {
  id: true,
  code: true,
  name: true,
  description: true,
  isBuiltin: true,
  createdAt: true,
  updatedAt: true,
  permissions: { select: { permission: { select: { code: true } } } },
} satisfies Prisma.RoleSelect;
type RoleRow = Prisma.RoleGetPayload<{ select: typeof roleSelect }>;
type Audit = ReturnType<typeof requestAudit>;

function roleDto(role: RoleRow) {
  return roleDtoSchema.parse({
    ...role,
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
    permissions: role.permissions.map(({ permission }) => permission.code).sort(),
  });
}

export class AdminService {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
  ) {}

  async users(query: UserListQuery) {
    const { keyword, page, pageSize, sortBy, sortOrder, status, departmentId } = query;
    const where: Prisma.UserWhereInput = {
      ...visibleUsers(this.actor),
      departmentId,
      status,
      OR: keyword
        ? [
            { username: { contains: keyword, mode: 'insensitive' } },
            { displayName: { contains: keyword, mode: 'insensitive' } },
          ]
        : undefined,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.user.findMany({
          where,
          select: userSelect,
          orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.user.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(userWithRoles), total };
  }

  async roles(query: RoleListQuery) {
    const { keyword, page, pageSize, sortOrder } = query;
    const where: Prisma.RoleWhereInput = {
      deletedAt: null,
      OR: keyword
        ? [
            { code: { contains: keyword, mode: 'insensitive' } },
            { name: { contains: keyword, mode: 'insensitive' } },
          ]
        : undefined,
    };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.role.findMany({
          where,
          select: roleSelect,
          orderBy: [{ name: sortOrder }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.role.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: rows.map(roleDto), total };
  }

  async permissions() {
    const rows = await this.db.permission.findMany({
      select: { id: true, code: true, description: true },
      orderBy: { code: 'asc' },
    });
    return rows.flatMap((row) => {
      const parsed = permissionDtoSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async assignRoles(userId: string, ids: string[], audit: Audit) {
    const roleIds = [...new Set(ids)].sort();
    return this.db.$transaction(
      async (tx) => {
        const user = await tx.user.findFirst({
          where: { ...visibleUsers(this.actor), id: userId },
          select: userSelect,
        });
        if (!user) throw notFound();
        const roles = await tx.role.findMany({
          where: { id: { in: roleIds }, deletedAt: null },
          select: roleSelect,
        });
        if (roles.length !== roleIds.length) throw notFound();
        const before = userWithRoles(user).roleIds;
        const changing = [
          ...roles.filter((role) => !before.includes(role.id)),
          ...user.roles.map(({ role }) => role).filter((role) => !roleIds.includes(role.id)),
        ];
        if (!this.actor.admin) {
          const privileged = [...roles, ...user.roles.map(({ role }) => role)].some(
            (role) => role.isBuiltin && companyRoles.has(role.code),
          );
          const grantsOutsideAuthority = changing.some((role) =>
            role.permissions.some(
              ({ permission }) =>
                !this.actor.user.permissions.some((code) => code === permission.code),
            ),
          );
          if (privileged || grantsOutsideAuthority) throw forbidden();
        }
        if (
          user.status === 'ACTIVE' &&
          changing.some(
            (role) => role.isBuiltin && role.code === 'admin' && !roleIds.includes(role.id),
          )
        ) {
          const admins = await tx.user.count({
            where: {
              id: { not: userId },
              ...activeAdmins,
            },
          });
          if (!admins)
            throw new AppError(409, ErrorCode.CONFLICT, '必须保留至少一个可用的系统管理员');
        }
        await tx.userRole.deleteMany({ where: { userId, roleId: { notIn: roleIds } } });
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({ userId, roleId })),
          skipDuplicates: true,
        });
        await tx.auditLog.create({
          data: {
            ...audit,
            actorId: this.actor.user.id,
            action: 'USER_ROLES_UPDATED',
            targetType: 'User',
            targetId: userId,
            before: { roleIds: before },
            after: { roleIds },
          },
        });
        return userWithRoles(
          await tx.user.findUniqueOrThrow({ where: { id: userId }, select: userSelect }),
        );
      },
      { isolationLevel: 'Serializable' },
    );
  }

  assignDepartment(userId: string, departmentId: string, audit: Audit) {
    return this.db.$transaction(
      async (tx) => {
        const user = await tx.user.findFirst({
          where: { id: userId, ...visibleUsers(this.actor) },
          select: userSelect,
        });
        if (!user) throw notFound();
        if (
          !this.actor.admin &&
          user.roles.some(({ role }) => role.isBuiltin && companyRoles.has(role.code))
        )
          throw forbidden();
        const target = await tx.department.findFirst({
          where: { id: departmentId, ...visibleDepartments(this.actor) },
          select: { enabled: true },
        });
        if (!target) throw notFound();
        if (!target.enabled)
          throw new AppError(409, ErrorCode.CONFLICT, '不能把用户分配到已停用的部门');
        const moved = await tx.user.update({
          where: { id: userId },
          data: { departmentId },
          select: userSelect,
        });
        await tx.auditLog.create({
          data: {
            ...audit,
            actorId: this.actor.user.id,
            action: 'USER_DEPARTMENT_UPDATED',
            targetType: 'User',
            targetId: userId,
            before: { departmentId: user.departmentId },
            after: { departmentId },
          },
        });
        return userWithRoles(moved);
      },
      { isolationLevel: 'Serializable' },
    );
  }

  async updatePermissions(roleId: string, input: PermissionCode[], audit: Audit) {
    if (!this.actor.admin) throw forbidden();
    const permissions = [...new Set(input)].sort();
    return this.db.$transaction(
      async (tx) => {
        const role = await tx.role.findFirst({
          where: { id: roleId, deletedAt: null },
          select: roleSelect,
        });
        if (!role) throw notFound();
        if (role.isBuiltin && role.code === 'admin')
          throw new AppError(409, ErrorCode.CONFLICT, '系统管理员权限不可修改');
        const rows = await tx.permission.findMany({
          where: { code: { in: permissions } },
          select: { id: true },
        });
        if (rows.length !== permissions.length) throw notFound();
        await tx.rolePermission.deleteMany({ where: { roleId } });
        await tx.rolePermission.createMany({
          data: rows.map(({ id }) => ({ roleId, permissionId: id })),
        });
        await tx.auditLog.create({
          data: {
            ...audit,
            actorId: this.actor.user.id,
            action: 'ROLE_PERMISSIONS_UPDATED',
            targetType: 'Role',
            targetId: roleId,
            before: { permissions: roleDto(role).permissions },
            after: { permissions },
          },
        });
        return roleDto(
          await tx.role.findUniqueOrThrow({ where: { id: roleId }, select: roleSelect }),
        );
      },
      { isolationLevel: 'Serializable' },
    );
  }
}
