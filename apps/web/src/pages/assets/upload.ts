import { type UploadTicketDto, classifyAssetFile, uploadTicketInputSchema } from '@video/contracts';

import { completeAsset, dedupAsset, storedParts, uploadTicket } from '../../api/modules/assets.js';

type Progress = (phase: 'checksum' | 'upload' | 'submit', percent: number) => void;
const blockSize = 4 * 1024 * 1024;
const concurrency = 4;

class PartError extends Error {
  constructor(readonly status: number) {
    super(
      status ? '对象存储上传失败（HTTP ' + status + '）' : '连接对象存储失败，请检查网络后继续上传',
    );
  }
}

async function checksum(file: File, signal: AbortSignal, progress: Progress) {
  // https://github.com/Daninet/hash-wasm (consulted 2026-12-03)
  const { createSHA256 } = await import('hash-wasm');
  const hash = await createSHA256();
  for (let start = 0; start < file.size; start += blockSize) {
    signal.throwIfAborted();
    const chunk = await file.slice(start, start + blockSize).arrayBuffer();
    hash.update(new Uint8Array(chunk));
    progress('checksum', Math.min(100, Math.round((100 * (start + chunk.byteLength)) / file.size)));
  }
  return hash.digest();
}

function putPart(url: string, part: Blob, signal: AbortSignal, progress: (sent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener('abort', abort, { once: true });
    xhr.open('PUT', url);
    xhr.timeout = 300000;
    xhr.upload.onprogress = ({ loaded }) => progress(loaded);
    xhr.onload = () => (xhr.status === 200 ? resolve() : reject(new PartError(xhr.status)));
    xhr.onerror = () => reject(new PartError(0));
    xhr.ontimeout = () => reject(new PartError(408));
    xhr.onabort = () => reject(new DOMException('上传已暂停', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.send(part);
  });
}

async function sendParts(
  file: File,
  ticket: UploadTicketDto,
  signal: AbortSignal,
  progress: Progress,
) {
  let next = 0;
  let stopped = false;
  const pending = new Map<number, number>();
  const part = (number: number) =>
    file.slice((number - 1) * ticket.partSize, number * ticket.partSize);
  let uploaded = ticket.uploadedParts.reduce(
    (total, { partNumber }) => total + part(partNumber).size,
    0,
  );
  progress('upload', Math.round((100 * uploaded) / file.size));
  const lanes = Array.from(
    { length: Math.min(concurrency, ticket.uploadUrls.length) },
    async () => {
      while (!stopped) {
        const item = ticket.uploadUrls[next++];
        if (!item) return;
        const track = (sent: number) => {
          uploaded += sent - (pending.get(item.partNumber) ?? 0);
          pending.set(item.partNumber, sent);
          progress('upload', Math.min(100, Math.round((100 * uploaded) / file.size)));
        };
        try {
          const blob = part(item.partNumber);
          await putPart(item.url, blob, signal, track);
          track(blob.size);
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    },
  );
  const results = await Promise.allSettled(lanes);
  const failure = results.find((item) => item.status === 'rejected');
  if (failure?.status === 'rejected') throw new Error('分片直传未完成', { cause: failure.reason });
}

export async function uploadAsset(file: File, signal: AbortSignal, progress: Progress) {
  const type = classifyAssetFile(
    file.name,
    file.type === 'application/octet-stream' ? '' : file.type,
  );
  if (!type) throw new Error('文件类型不在上传白名单内');
  const draft = uploadTicketInputSchema.safeParse({
    filename: file.name,
    sizeBytes: String(file.size),
    checksum: '0'.repeat(64),
    ...type,
  });
  if (!draft.success) throw new Error(draft.error.issues[0]?.message ?? '文件信息无效');
  const hash = await checksum(file, signal, progress);
  const existing = await dedupAsset(hash, signal);
  if (existing.exists) return { id: existing.asset.id, reused: true };
  for (let attempt = 0; attempt < 3; attempt++) {
    const ticket = await uploadTicket({ ...draft.data, checksum: hash }, signal);
    try {
      await sendParts(file, ticket, signal, progress);
      progress('submit', 100);
      const parts = await storedParts(ticket.uploadId, signal);
      const asset = await completeAsset(ticket.uploadId, parts, signal);
      return { id: asset.assetId, reused: false };
    } catch (error) {
      signal.throwIfAborted();
      const failure = error instanceof Error ? error.cause : undefined;
      if (!(failure instanceof PartError)) throw error;
      if (attempt === 2) throw failure;
    }
  }
  throw new Error('分片未全部上传，请继续上传');
}
