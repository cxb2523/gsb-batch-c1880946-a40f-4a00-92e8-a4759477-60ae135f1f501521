import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type ApprovalInstanceDto,
  ErrorCode,
  type ReturnableStage,
  type Stage,
} from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { AppError, forbidden, notFound } from '../../shared/http.js';
import { visibleProjects } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { VersionsService } from '../versions/versions.service.js';
import { approverNodes } from './approval-templates.js';
import { voteOutcome } from './stage-rules.js';
import { type Audit, nextRevision, stageBlocked, submissionBlockers } from './stages.service.js';

const instanceInclude = {
  nodes: {
    orderBy: { order: 'asc' },
    include: {
      assignees: {
        orderBy: { approverId: 'asc' },
        include: { approver: { select: { displayName: true } } },
      },
    },
  },
} satisfies Prisma.ApprovalInstanceInclude;
type Instance = Prisma.ApprovalInstanceGetPayload<{ include: typeof instanceInclude }>;
const iso = (value: Date | null) => value?.toISOString() ?? null;

function dto(row: Instance): ApprovalInstanceDto {
  const { id, projectId, versionId, templateId, status, currentOrder, submittedById } = row;
  return {
    id,
    projectId,
    versionId,
    templateId,
    status,
    currentOrder,
    submittedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    submittedAt: row.submittedAt.toISOString(),
    finishedAt: iso(row.finishedAt),
    nodes: row.nodes.map(
      ({
        id,
        name,
        order,
        status,
        type,
        approverId,
        actedAt,
        returnToStage,
        comment,
        assignees,
      }) => ({
        id,
        name,
        order,
        status,
        type,
        approverId,
        actedAt: iso(actedAt),
        returnToStage,
        comment,
        assignees: assignees.map(({ approverId, approver, actedAt, comment, decision }) => ({
          approverId,
          displayName: approver.displayName,
          actedAt: iso(actedAt),
          comment,
          decision,
        })),
      }),
    ),
  };
}

export class ApprovalService {
  private readonly versions: VersionsService;

  constructor(
    private readonly db: PrismaClient,
    store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  private scope() {
    return { project: visibleProjects(this.actor), version: { deletedAt: null } };
  }

  async get(id: string) {
    const row = await this.db.approvalInstance.findFirst({
      where: { id, ...this.scope() },
      include: instanceInclude,
    });
    if (!row) throw notFound();
    return dto(row);
  }

  async history(versionId: string) {
    await this.versions.find(this.db, versionId);
    const rows = await this.db.approvalInstance.findMany({
      where: { ...this.scope(), versionId },
      include: instanceInclude,
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(dto);
  }

  async tasks() {
    const approverId = this.actor.user.id;
    const rows = await this.db.approvalInstance.findMany({
      where: {
        ...this.scope(),
        status: 'PENDING',
        nodes: { some: { status: 'PENDING', assignees: { some: { approverId, decision: null } } } },
      },
      include: instanceInclude,
      orderBy: { submittedAt: 'asc' },
    });
    return rows
      .filter((row) =>
        row.nodes.some(
          (node) =>
            node.order === row.currentOrder &&
            node.status === 'PENDING' &&
            node.assignees.some(
              (assignee) => assignee.approverId === approverId && !assignee.decision,
            ),
        ),
      )
      .map(dto);
  }

  submit(versionId: string, templateId: string, audit: Audit) {
    return this.versions.transact(versionId, async (tx, version) => {
      if (
        version.productionStage !== 'INTERNAL_REVIEW' ||
        version.status !== 'IN_PROGRESS' ||
        version.lockedAt
      )
        throw new AppError(
          409,
          ErrorCode.VERSION_STAGE_INVALID,
          '只有内部审片中的可编辑版本可以送审',
        );
      const blockers = await submissionBlockers(tx, this.actor, version, true);
      if (blockers.length) throw stageBlocked(blockers.join('；'));
      await tx.$queryRaw`SELECT "id" FROM "approval_templates" WHERE "id" = ${templateId}::uuid FOR SHARE`;
      const template = await tx.approvalTemplate.findFirst({
        where: { id: templateId, deletedAt: null, active: true },
      });
      if (!template) throw stageBlocked('审批模板不存在或已停用');
      const project = await tx.project.findUniqueOrThrow({
        where: { id: version.projectId },
        select: { department: { select: { path: true } } },
      });
      const nodes = await approverNodes(tx, template, project.department.path);
      const empty = nodes.find(({ assignees }) => !assignees.length);
      if (empty) throw stageBlocked(`「${empty.name}」没有有权审批该项目的人员`);
      const row = await tx.approvalInstance.create({
        data: {
          templateId,
          versionId,
          projectId: version.projectId,
          submittedById: this.actor.user.id,
          nodes: {
            create: nodes.map(({ assignees, ...node }) => ({
              ...node,
              assignees: { createMany: { data: assignees } },
            })),
          },
        },
        include: instanceInclude,
      });
      const now = nextRevision(version);
      await tx.videoVersion.update({
        where: { id: versionId },
        data: {
          productionStage: 'APPROVING',
          lockedAt: now,
          lockedById: this.actor.user.id,
          updatedAt: now,
        },
      });
      await this.log(
        tx,
        audit,
        'approval.submit',
        versionId,
        { productionStage: version.productionStage },
        {
          instanceId: row.id,
          templateId,
          productionStage: 'APPROVING',
        },
      );
      return dto(row);
    });
  }

  async act(nodeId: string, comment: string | null, target: ReturnableStage | null, audit: Audit) {
    const initial = await this.db.approvalNode.findFirst({
      where: { id: nodeId, instance: this.scope() },
      select: { instance: { select: { versionId: true } } },
    });
    if (!initial) throw notFound();
    return this.versions.transact(initial.instance.versionId, async (tx, version) => {
      const node = await tx.approvalNode.findUniqueOrThrow({
        where: { id: nodeId },
        include: { instance: true, assignees: { select: { approverId: true, decision: true } } },
      });
      const instance = node.instance;
      if (
        instance.status !== 'PENDING' ||
        version.productionStage !== 'APPROVING' ||
        node.status !== 'PENDING' ||
        node.order !== instance.currentOrder
      )
        throw new AppError(409, ErrorCode.APPROVAL_NOT_PENDING, '该审批节点当前不可处理');
      const actorId = this.actor.user.id;
      const assignment = node.assignees.find(({ approverId }) => approverId === actorId);
      if (!assignment) throw forbidden();
      if (assignment.decision)
        throw new AppError(409, ErrorCode.APPROVAL_ALREADY_ACTED, '你已处理过这个节点');
      const actedAt = nextRevision(version);
      const vote = target ? 'REJECTED' : 'APPROVED';
      await tx.approvalNodeAssignee.update({
        where: { nodeId_approverId: { nodeId, approverId: actorId } },
        data: { decision: vote, comment, actedAt, ip: audit.ip },
      });
      const approved =
        node.assignees.filter(({ decision }) => decision === 'APPROVED').length + Number(!target);
      const outcome = voteOutcome(node.type, approved, node.assignees.length, !!target);
      let stage: Stage = version.productionStage;
      if (outcome !== 'PENDING') {
        await tx.approvalNode.update({
          where: { id: nodeId },
          data: {
            status: outcome,
            approverId: actorId,
            comment,
            actedAt,
            returnToStage: target,
            ip: audit.ip,
          },
        });
        if (target) {
          await tx.approvalNode.updateMany({
            where: { instanceId: instance.id, order: { gt: node.order }, status: 'PENDING' },
            data: { status: 'SKIPPED' },
          });
          await tx.approvalInstance.update({
            where: { id: instance.id },
            data: { status: 'REJECTED', finishedAt: actedAt },
          });
          stage = target;
          await tx.videoVersion.update({
            where: { id: version.id },
            data: {
              productionStage: stage,
              status: 'IN_PROGRESS',
              lockedAt: null,
              lockedById: null,
              approvedAt: null,
              updatedAt: actedAt,
            },
          });
        } else {
          const next = await tx.approvalNode.findFirst({
            where: { instanceId: instance.id, order: { gt: node.order } },
            orderBy: { order: 'asc' },
          });
          if (next) {
            await tx.approvalInstance.update({
              where: { id: instance.id },
              data: { currentOrder: next.order },
            });
          } else {
            await tx.approvalInstance.update({
              where: { id: instance.id },
              data: { status: 'APPROVED', finishedAt: actedAt },
            });
            stage = 'APPROVED';
            await tx.videoVersion.update({
              where: { id: version.id },
              data: {
                productionStage: stage,
                status: 'APPROVED',
                lockedAt: actedAt,
                lockedById: actorId,
                approvedAt: actedAt,
                updatedAt: actedAt,
              },
            });
          }
        }
      }
      await this.log(
        tx,
        audit,
        target ? 'approval.return' : 'approval.approve',
        version.id,
        {
          productionStage: version.productionStage,
          instanceStatus: instance.status,
        },
        {
          instanceId: instance.id,
          nodeId,
          vote,
          outcome,
          productionStage: stage,
          returnToStage: target,
          comment,
        },
      );
      return dto(
        await tx.approvalInstance.findUniqueOrThrow({
          where: { id: instance.id },
          include: instanceInclude,
        }),
      );
    });
  }

  private log(
    tx: Prisma.TransactionClient,
    audit: Audit,
    action: string,
    targetId: string,
    before: Prisma.InputJsonObject,
    after: Prisma.InputJsonObject,
  ) {
    return tx.auditLog.create({
      data: {
        ...audit,
        actorId: this.actor.user.id,
        targetType: 'VideoVersion',
        targetId,
        action,
        before,
        after,
      },
    });
  }
}
