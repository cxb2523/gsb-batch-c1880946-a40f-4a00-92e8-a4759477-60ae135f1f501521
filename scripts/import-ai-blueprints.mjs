import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

const files = process.argv.slice(2);
const origin = process.env.VIDEOSYSTEM_API_URL;
const token = process.env.VIDEOSYSTEM_API_TOKEN;
if (!origin || !token || !files.length) {
  throw new Error(
    '需要设置 VIDEOSYSTEM_API_URL、VIDEOSYSTEM_API_TOKEN，并传入 blueprint JSON 文件路径',
  );
}
for (const file of files) {
  const name = basename(file, extname(file)).slice(0, 128);
  const blueprint = JSON.parse(await readFile(file, 'utf8'));
  const response = await fetch(new URL('/api/v1/ai/workflows/import', origin), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, blueprint }),
  });
  if (response.ok) {
    console.info(name, '导入成功');
  } else {
    const body = await response.json().catch(() => ({}));
    console.error(name, response.status, body.error?.message ?? '导入失败');
    process.exitCode = 1;
  }
}
