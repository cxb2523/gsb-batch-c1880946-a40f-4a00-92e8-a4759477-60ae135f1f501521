import type { Prisma } from '@prisma/client';
import { type CurrentUser, permissionCodeSchema, userDtoSchema } from '@video/contracts';

export const userSelect = {
  id: true,
  username: true,
  email: true,
  displayName: true,
  status: true,
  departmentId: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  roles: {
    where: { role: { deletedAt: null } },
    select: {
      role: {
        select: {
          id: true,
          code: true,
          isBuiltin: true,
          permissions: {
            select: { permission: { select: { code: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

export type UserRow = Prisma.UserGetPayload<{ select: typeof userSelect }>;

export function userWithRoles(row: UserRow) {
  const { roles, lastLoginAt, createdAt, updatedAt, ...identity } = row;
  return {
    ...identity,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    lastLoginAt: lastLoginAt?.toISOString() ?? null,
    roles: roles.map(({ role }) => role.code).sort(),
    roleIds: roles.map(({ role }) => role.id).sort(),
  };
}

export function currentUser(row: UserRow): CurrentUser {
  const user = userWithRoles(row);
  const codes = [
    ...new Set(
      row.roles.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.code)),
    ),
  ];
  return {
    ...userDtoSchema.parse(user),
    roles: user.roles,
    permissions: codes.sort().flatMap((code) => {
      const parsed = permissionCodeSchema.safeParse(code);
      return parsed.success ? [parsed.data] : [];
    }),
  };
}

export type Principal = {
  user: CurrentUser;
  departmentPath: string;
  companyWide: boolean;
  admin: boolean;
};

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
  }
}
