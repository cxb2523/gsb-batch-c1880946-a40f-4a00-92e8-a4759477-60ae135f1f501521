import { readFile, stat } from 'node:fs/promises';

import { lutMaxBytes } from '@video/contracts';

import { InvalidAsset } from './queue.js';

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const invalid = () => new InvalidAsset('LUT 必须是 2–65 阶、RGB 数据完整的三维 .cube 文件');

function triplet(parts: string[]) {
  if (
    parts.length !== 3 ||
    parts.some((part) => !decimal.test(part) || !Number.isFinite(Math.fround(Number(part))))
  )
    throw invalid();
  return parts.map(Number);
}

export function normalizeCube(text: string) {
  if (text.includes('\0')) throw invalid();
  let size = 0;
  const rows: string[] = [];
  const domain = new Map<string, number[]>();
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = (raw.split('#', 1)[0] ?? '').trim();
    if (!line) continue;
    const [key, ...args] = line.split(/\s+/);
    if (!rows.length && key === 'TITLE') continue;
    if (!rows.length && key === 'LUT_3D_SIZE') {
      const dimension = Number(args[0]);
      if (
        size ||
        args.length !== 1 ||
        !/^\d+$/.test(args[0] ?? '') ||
        dimension < 2 ||
        dimension > 65
      )
        throw invalid();
      size = dimension;
      continue;
    }
    if (!rows.length && (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX')) {
      if (domain.has(key)) throw invalid();
      domain.set(key, triplet(args));
      continue;
    }
    if (!size || rows.length >= size ** 3) throw invalid();
    rows.push(triplet(line.split(/\s+/)).join(' '));
  }
  if (!size || rows.length !== size ** 3) throw invalid();
  const min = domain.get('DOMAIN_MIN') ?? [0, 0, 0];
  const max = domain.get('DOMAIN_MAX') ?? [1, 1, 1];
  if (min.some((value, index) => value >= (max[index] ?? 0))) throw invalid();
  return { source: [`LUT_3D_SIZE ${size}`, ...rows, ''].join('\n'), domain: { min, max } };
}

export async function readCube(path: string) {
  if ((await stat(path)).size > lutMaxBytes) throw new InvalidAsset('LUT 文件超过 32 MiB');
  const bytes = await readFile(path);
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid();
  }
  return normalizeCube(source);
}
