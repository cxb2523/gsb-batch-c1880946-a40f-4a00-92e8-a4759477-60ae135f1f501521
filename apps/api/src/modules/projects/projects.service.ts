import type { Prisma, PrismaClient, Project } from '@prisma/client';
import {
  ErrorCode,
  type ProjectCreate,
  type ProjectDto,
  type ProjectListQuery,
} from '@video/contracts';

import { AppError } from '../../shared/http.js';
import {
  visibleAssets,
  visibleDepartments,
  visibleProjects,
  visibleUsers,
} from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

export const projectNotFound = () => new AppError(404, ErrorCode.PROJECT_NOT_FOUND, '项目不存在');

function dto(project: Project): ProjectDto {
  return {
    ...project,
    startDate: project.startDate?.toISOString().slice(0, 10) ?? null,
    dueDate: project.dueDate?.toISOString().slice(0, 10) ?? null,
    budgetCents: project.budgetCents?.toString() ?? null,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}

export class ProjectsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly actor: Principal,
  ) {}

  async list(query: ProjectListQuery) {
    const { page, pageSize, keyword, type, status, ownerId, sortBy, sortOrder } = query;
    const where: Prisma.ProjectWhereInput = {
      ...visibleProjects(this.actor),
      type,
      status,
      ownerId,
      OR: keyword
        ? [
            { name: { contains: keyword, mode: 'insensitive' } },
            { code: { contains: keyword, mode: 'insensitive' } },
          ]
        : undefined,
    };
    const [items, total] = await this.db.$transaction(
      [
        this.db.project.findMany({
          where,
          orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.db.project.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items: items.map(dto), total };
  }

  async get(id: string) {
    const project = await this.db.project.findFirst({
      where: { ...visibleProjects(this.actor), id },
    });
    if (!project) throw projectNotFound();
    return dto(project);
  }

  async create(input: ProjectCreate) {
    const { departmentId, ownerId, startDate, dueDate, budgetCents, coverAssetId, ...fields } =
      input;
    return this.db.$transaction(async (tx) => {
      const [department, owner, cover] = await Promise.all([
        tx.department.findFirst({
          where: { ...visibleDepartments(this.actor), id: departmentId, enabled: true },
        }),
        tx.user.findFirst({
          where: { ...visibleUsers(this.actor), id: ownerId, departmentId, status: 'ACTIVE' },
        }),
        coverAssetId
          ? tx.asset.findFirst({
              where: { ...visibleAssets(this.actor), id: coverAssetId, status: 'READY' },
            })
          : true,
      ]);
      if (!department || !owner || !cover) {
        throw new AppError(404, ErrorCode.NOT_FOUND, '项目的部门、负责人或封面不可用');
      }
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .format(new Date())
        .replaceAll('-', '');
      const prefix = `PRJ-${date}-`;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${prefix}, 0))`;
      const [sequence] = await tx.$queryRaw<{ last: string }[]>`
        SELECT COALESCE(MAX(substring("code" from '[0-9]+$')::numeric), 0)::text AS "last"
        FROM "projects" WHERE "code" ~ ${'^' + prefix + '[0-9]+$'}
      `;
      const code = prefix + (BigInt(sequence?.last ?? '0') + 1n).toString().padStart(3, '0');
      return dto(
        await tx.project.create({
          data: {
            ...fields,
            code,
            departmentId,
            ownerId,
            coverAssetId,
            startDate: startDate ? new Date(startDate) : null,
            dueDate: dueDate ? new Date(dueDate) : null,
            budgetCents: budgetCents ? BigInt(budgetCents) : null,
          },
        }),
      );
    });
  }
}
