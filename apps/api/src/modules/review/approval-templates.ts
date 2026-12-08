import type { ApprovalTemplate, Prisma, PrismaClient } from '@prisma/client';
import {
  type ApprovalTemplateInput,
  ErrorCode,
  approvalTemplateInputSchema,
} from '@video/contracts';

import { AppError, notFound, type requestAudit } from '../../shared/http.js';
import { companyRoles } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

type Audit = ReturnType<typeof requestAudit>;
const approvalPermission = {
  role: { deletedAt: null, permissions: { some: { permission: { code: 'approval:approve' } } } },
};

export function templateDto(row: ApprovalTemplate) {
  const { id, name, active, createdAt, updatedAt } = row;
  return {
    ...approvalTemplateInputSchema.required().parse({ name, active, nodes: row.nodes }),
    id,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

export async function approverNodes(
  tx: Prisma.TransactionClient,
  row: ApprovalTemplate,
  projectPath: string,
) {
  const { nodes } = templateDto(row);
  const roleIds = [...new Set(nodes.flatMap((node) => node.roleIds))];
  const users = await tx.user.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      department: { enabled: true, deletedAt: null },
      AND: [
        { roles: { some: { roleId: { in: roleIds }, role: { deletedAt: null } } } },
        { roles: { some: approvalPermission } },
      ],
    },
    select: {
      id: true,
      department: { select: { path: true } },
      roles: {
        where: { role: { deletedAt: null } },
        select: { roleId: true, role: { select: { code: true, isBuiltin: true } } },
      },
    },
    orderBy: { id: 'asc' },
  });
  const visible = users.filter(
    (user) =>
      projectPath.startsWith(user.department.path) ||
      user.roles.some(({ role }) => role.isBuiltin && companyRoles.has(role.code)),
  );
  return [...nodes]
    .sort((a, b) => a.order - b.order)
    .map(({ roleIds, ...node }) => ({
      ...node,
      assignees: visible
        .filter((user) => user.roles.some(({ roleId }) => roleIds.includes(roleId)))
        .map(({ id }) => ({ approverId: id })),
    }));
}

export class ApprovalTemplates {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
  ) {}

  async list() {
    const admin = this.actor.user.permissions.includes('approval:template_write');
    const rows = await this.db.approvalTemplate.findMany({
      where: { deletedAt: null, active: admin ? undefined : true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(templateDto);
  }

  roles() {
    return this.db.role.findMany({
      where: { deletedAt: null, permissions: approvalPermission.role.permissions },
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  save(id: string | null, input: ApprovalTemplateInput, audit: Audit) {
    return this.db.$transaction(async (tx) => {
      const orders = new Set(input.nodes.map((node) => node.order));
      if (orders.size !== input.nodes.length)
        throw new AppError(400, ErrorCode.VALIDATION_FAILED, '审批节点的顺序不能重复');
      const roleIds = [...new Set(input.nodes.flatMap((node) => node.roleIds))];
      if (
        (await tx.role.count({
          where: {
            id: { in: roleIds },
            deletedAt: null,
            permissions: approvalPermission.role.permissions,
          },
        })) !== roleIds.length
      )
        throw new AppError(400, ErrorCode.VALIDATION_FAILED, '审批角色不存在或缺少审批权限');
      const nodes = [...input.nodes]
        .sort((a, b) => a.order - b.order)
        .map((node, index) => ({
          ...node,
          order: index + 1,
          roleIds: [...new Set(node.roleIds)],
        }));
      const before = id
        ? await tx.approvalTemplate.findFirst({ where: { id, deletedAt: null } })
        : null;
      if (id && !before) throw notFound();
      const row = before
        ? await tx.approvalTemplate.update({ where: { id: before.id }, data: { ...input, nodes } })
        : await tx.approvalTemplate.create({
            data: { ...input, nodes, createdById: this.actor.user.id },
          });
      const after = templateDto(row);
      await tx.auditLog.create({
        data: {
          ...audit,
          actorId: this.actor.user.id,
          action: 'approval.template.save',
          targetType: 'ApprovalTemplate',
          targetId: row.id,
          before: before ? templateDto(before) : undefined,
          after,
        },
      });
      return after;
    });
  }
}
