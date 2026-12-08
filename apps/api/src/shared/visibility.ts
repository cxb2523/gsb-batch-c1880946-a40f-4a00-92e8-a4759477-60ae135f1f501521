import type { Prisma } from '@prisma/client';

import type { Principal } from '../modules/auth/identity.js';

export const companyRoles = new Set(['admin', 'legal', 'publisher']);

export function visibleDepartments(actor: Principal): Prisma.DepartmentWhereInput {
  return {
    deletedAt: null,
    path: actor.companyWide ? undefined : { startsWith: actor.departmentPath },
  };
}

export function visibleUsers(actor: Principal): Prisma.UserWhereInput {
  return { deletedAt: null, department: visibleDepartments(actor) };
}

export function visibleProjects(actor: Principal): Prisma.ProjectWhereInput {
  return { deletedAt: null, department: visibleDepartments(actor) };
}

export function visibleAssets(actor: Principal): Prisma.AssetWhereInput {
  return {
    deletedAt: null,
    OR: actor.companyWide
      ? undefined
      : [
          { isPublic: true },
          { uploadedById: actor.user.id },
          { department: visibleDepartments(actor) },
        ],
  };
}

export const activeAdmins = {
  deletedAt: null,
  status: 'ACTIVE',
  department: { enabled: true, deletedAt: null },
  roles: { some: { role: { code: 'admin', isBuiltin: true, deletedAt: null } } },
} satisfies Prisma.UserWhereInput;
