import { argon2id, hash } from 'argon2';
import type { PrismaClient } from '@prisma/client';
import { timelineSchema } from '@video/contracts';

import { demoRoles, masterSpecs, seededPermissionRows } from './demo-data.js';

const departmentId = '00000000-0000-4000-8000-000000000100';
const userPrefix = '00000000-0000-4000-8000-0000000002';
const emptyTimeline = timelineSchema.parse({
  version: 1,
  durationMs: 0,
  width: 1920,
  height: 1080,
  fps: 25,
  tracks: [],
});

export async function seedDatabase(db: PrismaClient, demoPassword: string) {
  const passwordHash = await hash(demoPassword, {
    type: argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  await db.$transaction(
    async (tx) => {
      await tx.permission.createMany({ data: seededPermissionRows, skipDuplicates: true });
      await tx.masterSpec.createMany({ data: [...masterSpecs], skipDuplicates: true });

      const department = await tx.department.upsert({
        where: { code: 'DEMO' },
        update: {},
        create: {
          id: departmentId,
          code: 'DEMO',
          name: '演示部门',
          path: '/' + departmentId + '/',
          level: 0,
        },
      });
      let producerId = '';
      for (const [index, entry] of demoRoles.entries()) {
        const role = await tx.role.upsert({
          where: { code: entry.code },
          update: {},
          create: { code: entry.code, name: entry.name, isBuiltin: true },
        });
        const grantRows = await tx.permission.findMany({
          where: { code: { in: [...entry.permissions] } },
          select: { id: true },
        });
        await tx.rolePermission.createMany({
          data: grantRows.map(({ id }) => ({ roleId: role.id, permissionId: id })),
          skipDuplicates: true,
        });
        const user = await tx.user.upsert({
          where: { id: userPrefix + String(index + 1).padStart(2, '0') },
          update: {},
          create: {
            id: userPrefix + String(index + 1).padStart(2, '0'),
            username: 'demo_' + entry.code,
            displayName: entry.name,
            departmentId: department.id,
            passwordHash,
          },
        });
        await tx.userRole.upsert({
          where: { userId_roleId: { userId: user.id, roleId: role.id } },
          update: {},
          create: { userId: user.id, roleId: role.id },
        });
        if (entry.code === 'producer') producerId = user.id;
      }
      if (!producerId) throw new Error('缺少制片人演示角色');

      const project = await tx.project.upsert({
        where: { code: 'PRJ-DEMO-001' },
        update: {},
        create: {
          code: 'PRJ-DEMO-001',
          name: '视频制作演示项目',
          type: 'BRAND_VIDEO',
          departmentId: department.id,
          ownerId: producerId,
        },
      });
      await tx.videoVersion.upsert({
        where: { projectId_versionNo: { projectId: project.id, versionNo: 1 } },
        update: {},
        create: {
          projectId: project.id,
          versionNo: 1,
          title: '演示版本',
          createdById: producerId,
          cutList: emptyTimeline,
        },
      });
    },
    { timeout: 15000 },
  );
}
