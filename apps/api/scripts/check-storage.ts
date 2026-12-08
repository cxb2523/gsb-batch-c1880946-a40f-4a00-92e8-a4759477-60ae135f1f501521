import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { makeStorageClient, storageEnvSchema } from '../src/shared/storage.js';

const config = storageEnvSchema.parse(process.env);
const client = makeStorageClient(config);
const object = { Bucket: config.STORAGE_BUCKET, Key: `step0-smoke/${randomUUID()}.txt` };
const payload = Buffer.from('videosystem SeaweedFS presigned smoke\n');
let uploaded = false;

try {
  const putUrl = await getSignedUrl(client, new PutObjectCommand(object), { expiresIn: 60 });
  const put = await fetch(putUrl, { method: 'PUT', body: payload, redirect: 'error' });
  uploaded = put.ok;
  assert.equal(put.status, 200, 'Presigned PUT status');
  console.info(`presigned PUT ${put.status}`);

  const getUrl = await getSignedUrl(client, new GetObjectCommand(object), { expiresIn: 60 });
  const get = await fetch(getUrl, { redirect: 'error' });
  assert.equal(get.status, 200, 'Presigned GET status');
  const received = Buffer.from(await get.arrayBuffer());
  assert.deepEqual(received, payload);
  console.info(`presigned GET ${get.status}, ${received.length} bytes, exact match`);
} finally {
  try {
    if (uploaded) await client.send(new DeleteObjectCommand(object));
  } finally {
    client.destroy();
  }
}
