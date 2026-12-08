import { randomUUID } from 'node:crypto';

import { Prisma, type PrismaClient } from '@prisma/client';
import {
  type DepartmentDto,
  type DepartmentInput,
  type DepartmentUpdate,
  ErrorCode,
  type MoveDepartment,
} from '@video/contracts';

import { AppError, forbidden, notFound, type requestAudit } from '../../shared/http.js';
import { activeAdmins, visibleDepartments, visibleUsers } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

const departmentSelect = {
  id: true,
  code: true,
  name: true,
  parentId: true,
  path: true,
  level: true,
  order: true,
  leaderId: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
  leader: {
    select: {
      displayName: true,
      deletedAt: true,
      department: { select: { path: true, deletedAt: true } },
    },
  },
} satisfies Prisma.DepartmentSelect;
type DepartmentRow = Prisma.DepartmentGetPayload<{ select: typeof departmentSelect }>;
type Audit = ReturnType<typeof requestAudit>;
type Tx = Prisma.TransactionClient;
type Sibling = { id: string; order: number };

export class DepartmentsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
  ) {}

  async list() {
    const rows = await this.db.department.findMany({
      where: visibleDepartments(this.actor),
      select: departmentSelect,
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
    });
    return rows.map((department) => this.dto(department));
  }

  async get(id: string) {
    return this.dto(await this.find(this.db, id));
  }

  create(input: DepartmentInput, audit: Audit) {
    return this.transact(async (tx) => {
      const parent = await this.resolveParent(tx, input.parentId ?? null);
      await this.checkLeader(tx, input.leaderId);
      const siblings = await this.siblings(tx, parent?.id ?? null);
      const order = Math.min(input.order ?? siblings.length, siblings.length);
      const id = randomUUID();
      const row = await tx.department.create({
        data: {
          id,
          code: input.code,
          name: input.name,
          parentId: parent?.id ?? null,
          path: (parent?.path ?? '/') + id + '/',
          level: parent ? parent.level + 1 : 0,
          order,
          leaderId: input.leaderId,
          enabled: input.enabled,
        },
        select: departmentSelect,
      });
      siblings.splice(order, 0, row);
      await this.reorder(tx, siblings);
      await this.audit(tx, 'DEPARTMENT_CREATED', id, audit, undefined, row);
      return this.dto(row);
    });
  }

  update(id: string, input: DepartmentUpdate, audit: Audit) {
    return this.transact(async (tx) => {
      const before = await this.find(tx, id);
      await this.checkLeader(tx, input.leaderId);
      if (input.enabled === false && before.enabled) {
        const localAdmins = await tx.user.count({ where: { ...activeAdmins, departmentId: id } });
        if (
          localAdmins &&
          !(await tx.user.count({ where: { ...activeAdmins, departmentId: { not: id } } }))
        ) {
          throw new AppError(
            409,
            ErrorCode.CONFLICT,
            '停用该部门前必须在其他部门保留至少一位可用的系统管理员',
          );
        }
      }
      const updated = await tx.department.update({
        where: { id },
        data: input,
        select: departmentSelect,
      });
      await this.audit(tx, 'DEPARTMENT_UPDATED', id, audit, before, updated);
      return this.dto(updated);
    });
  }

  move(id: string, input: MoveDepartment, audit: Audit) {
    return this.transact(async (tx) => {
      const before = await this.find(tx, id);
      const parent = await this.resolveParent(tx, input.parentId);
      if (parent?.path.startsWith(before.path)) {
        throw new AppError(409, ErrorCode.DEPARTMENT_CYCLE, '不能将部门移动到自己或其下属部门下');
      }
      if (!this.actor.companyWide && id === this.actor.user.departmentId) throw forbidden();

      const parentId = parent?.id ?? null;
      const path = (parent?.path ?? '/') + id + '/';
      const level = parent ? parent.level + 1 : 0;
      const siblings = (await this.siblings(tx, parentId)).filter((row) => row.id !== id);
      const order = Math.min(input.order, siblings.length);

      if (path !== before.path) {
        await tx.$executeRaw`
          UPDATE "departments"
          SET "path" = ${path} || substr("path", ${before.path.length + 1}::integer),
              "level" = "level" + ${level - before.level}::integer,
              "updated_at" = CURRENT_TIMESTAMP
          WHERE "path" LIKE ${before.path + '%'} AND "id" <> ${id}::uuid
        `;
      }
      const updated = await tx.department.update({
        where: { id },
        data: { parentId, path, level, order },
        select: departmentSelect,
      });
      if (before.parentId !== parentId)
        await this.reorder(tx, await this.siblings(tx, before.parentId));
      siblings.splice(order, 0, updated);
      await this.reorder(tx, siblings);
      await this.audit(tx, 'DEPARTMENT_MOVED', id, audit, before, updated);
      return this.dto(updated);
    });
  }

  remove(id: string, audit: Audit) {
    return this.transact(async (tx) => {
      const before = await this.find(tx, id);
      const children = await tx.department.count({ where: { parentId: id, deletedAt: null } });
      if (children)
        throw new AppError(
          409,
          ErrorCode.DEPARTMENT_NOT_EMPTY,
          '部门还有下属部门，请先移动或删除下属部门',
        );
      const users = await tx.user.count({
        where: { departmentId: id, deletedAt: null, status: { in: ['ACTIVE', 'LOCKED'] } },
      });
      if (users)
        throw new AppError(
          409,
          ErrorCode.DEPARTMENT_NOT_EMPTY,
          '部门还有在职用户，请先调整用户所属部门',
        );
      await tx.department.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.reorder(tx, await this.siblings(tx, before.parentId));
      await this.audit(tx, 'DEPARTMENT_DELETED', id, audit, before);
      return { id };
    });
  }

  private async find(tx: Tx, id: string) {
    const row = await tx.department.findFirst({
      where: { id, ...visibleDepartments(this.actor) },
      select: departmentSelect,
    });
    if (!row) throw notFound();
    return row;
  }

  private resolveParent(tx: Tx, parentId: string | null) {
    if (parentId) return this.find(tx, parentId);
    if (!this.actor.companyWide) throw forbidden();
    return null;
  }

  private async checkLeader(tx: Tx, id?: string | null) {
    if (
      id &&
      !(await tx.user.findFirst({
        where: { id, status: 'ACTIVE', ...visibleUsers(this.actor) },
        select: { id: true },
      }))
    ) {
      throw notFound();
    }
  }

  private siblings(tx: Tx, parentId: string | null) {
    return tx.department.findMany({
      where: { parentId, deletedAt: null },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      select: { id: true, order: true },
    });
  }

  private async reorder(tx: Tx, siblings: Sibling[]) {
    await Promise.all(
      siblings.flatMap(({ id, order }, index) =>
        order === index ? [] : [tx.department.update({ where: { id }, data: { order: index } })],
      ),
    );
  }

  private async transact<T>(operation: (tx: Tx) => Promise<T>) {
    try {
      return await this.db.$transaction(operation, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new AppError(409, ErrorCode.CONFLICT, '部门编码或路径冲突');
        }
        // Raw subtree updates can report PostgreSQL serialization/deadlock errors as P2010.
        if (
          error.code === 'P2010' &&
          (error.meta?.code === '40001' || error.meta?.code === '40P01')
        ) {
          throw new AppError(409, ErrorCode.CONFLICT, '部门树已变化，请刷新后重试');
        }
      }
      throw error;
    }
  }

  private async audit(
    tx: Tx,
    action: string,
    id: string,
    context: Audit,
    before?: DepartmentRow,
    after?: DepartmentRow,
  ) {
    const snapshot = (row: DepartmentRow | undefined) =>
      row && {
        code: row.code,
        name: row.name,
        parentId: row.parentId,
        path: row.path,
        level: row.level,
        order: row.order,
        leaderId: row.leaderId,
        enabled: row.enabled,
      };
    await tx.auditLog.create({
      data: {
        ...context,
        actorId: this.actor.user.id,
        action,
        targetType: 'Department',
        targetId: id,
        before: snapshot(before),
        after: snapshot(after),
      },
    });
  }

  private dto(row: DepartmentRow): DepartmentDto {
    const relative = !this.actor.companyWide;
    const root = relative && row.id === this.actor.user.departmentId;
    const path = relative
      ? '/' + this.actor.user.departmentId + '/' + row.path.slice(this.actor.departmentPath.length)
      : row.path;
    const level = relative ? path.split('/').length - 3 : row.level;
    const leader = row.leader;
    const discloseLeader =
      leader &&
      !leader.deletedAt &&
      !leader.department.deletedAt &&
      (!relative || leader.department.path.startsWith(this.actor.departmentPath));
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      parentId: root ? null : row.parentId,
      path,
      level,
      order: row.order,
      leaderId: discloseLeader ? row.leaderId : null,
      leaderName: discloseLeader ? leader.displayName : null,
      enabled: row.enabled,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
