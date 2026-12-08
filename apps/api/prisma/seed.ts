import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { seedDatabase } from './seed-data.js';

const parsed = z.string().min(12).max(128).safeParse(process.env.SEED_DEMO_PASSWORD);
if (!parsed.success)
  throw new Error('SEED_DEMO_PASSWORD 必须在环境变量中配置，长度为 12 至 128 字符');

const db = new PrismaClient();
try {
  await seedDatabase(db, parsed.data);
  console.info('演示数据与内置母版规格已就绪。');
} finally {
  await db.$disconnect();
}
