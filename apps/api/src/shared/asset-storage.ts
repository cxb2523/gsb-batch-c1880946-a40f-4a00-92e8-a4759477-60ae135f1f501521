import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  type S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { UploadedPart } from '@video/contracts';

import { type StorageConfig, makeStorageClient } from './storage.js';

export const uploadUrlTtl = 3600;
const metadataRequest = () => ({ abortSignal: AbortSignal.timeout(12000) });

export function storageError(error: unknown, name: string) {
  return error instanceof Error && error.name === name;
}

export class AssetStorage {
  private readonly client: S3Client;
  private readonly signer: S3Client;
  constructor(private readonly config: StorageConfig) {
    this.client = makeStorageClient(config);
    this.signer = config.STORAGE_PUBLIC_ENDPOINT
      ? makeStorageClient(config, config.STORAGE_PUBLIC_ENDPOINT)
      : this.client;
  }
  private object(key: string) {
    return { Bucket: this.config.STORAGE_BUCKET, Key: key };
  }
  async open(key: string, contentType: string) {
    const result = await this.client.send(
      new CreateMultipartUploadCommand({
        ...this.object(key),
        ContentType: contentType,
      }),
      metadataRequest(),
    );
    if (!result.UploadId) throw new Error('对象存储未返回分片 ID');
    return result.UploadId;
  }
  async abort(key: string, uploadId: string) {
    await this.client.send(
      new AbortMultipartUploadCommand({
        ...this.object(key),
        UploadId: uploadId,
      }),
      metadataRequest(),
    );
  }
  async parts(key: string, uploadId: string) {
    // AWS S3 ListParts API, verified 2026-12-03.
    // https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListParts.html
    const parts: (UploadedPart & { size: number })[] = [];
    let marker: string | undefined;
    for (let page = 0; page < 11; page++) {
      const result = await this.client.send(
        new ListPartsCommand({
          ...this.object(key),
          UploadId: uploadId,
          PartNumberMarker: marker,
          MaxParts: 1000,
        }),
        metadataRequest(),
      );
      for (const part of result.Parts ?? []) {
        if (!part.PartNumber || !part.ETag || part.Size === undefined)
          throw new Error('对象存储返回了不完整的分片');
        parts.push({ partNumber: part.PartNumber, etag: part.ETag, size: part.Size });
      }
      if (!result.IsTruncated) return parts;
      if (!result.NextPartNumberMarker || result.NextPartNumberMarker === marker) {
        throw new Error('对象存储分片分页未前进');
      }
      marker = result.NextPartNumberMarker;
    }
    throw new Error('对象存储分片数量超出上限');
  }
  async finish(key: string, uploadId: string, parts: UploadedPart[]) {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html (2026-12-03)
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          ...this.object(key),
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag })),
          },
        }),
        { abortSignal: AbortSignal.timeout(180000) },
      );
    } catch (error) {
      if (!storageError(error, 'NoSuchUpload')) throw error;
      await this.client.send(new HeadObjectCommand(this.object(key)), metadataRequest());
    }
  }
  signPart(key: string, uploadId: string, partNumber: number, size: number) {
    return getSignedUrl(
      this.signer,
      new UploadPartCommand({
        ...this.object(key),
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: size,
      }),
      { expiresIn: uploadUrlTtl, signableHeaders: new Set(['content-length']) },
    );
  }
  signRead(key: string, filename?: string, expiresIn = 300) {
    const sanitized = filename
      ? Array.from(filename, (char) => {
          const point = char.codePointAt(0) ?? 0;
          return point < 32 || point === 127 || (point >= 0xd800 && point <= 0xdfff) ? '_' : char;
        }).join('')
      : undefined;
    const safeName = sanitized
      ? encodeURIComponent(sanitized).replace(
          /[!'()*]/g,
          (char) => '%' + char.charCodeAt(0).toString(16),
        )
      : undefined;
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        ...this.object(key),
        ResponseContentDisposition: safeName
          ? "attachment; filename*=UTF-8''" + safeName
          : undefined,
      }),
      { expiresIn },
    );
  }
  async download(key: string) {
    const result = await this.client.send(new GetObjectCommand(this.object(key)));
    return { body: result.Body, size: result.ContentLength };
  }
  async uploadFile(key: string, file: string, contentType: string) {
    const { size } = await stat(file);
    await this.uploadStream(key, createReadStream(file), contentType, size);
  }
  async uploadStream(key: string, stream: Readable, contentType: string, size?: number) {
    // https://github.com/aws/aws-sdk-js-v3/tree/main/lib/lib-storage (2026-12-03)
    const upload = new Upload({
      client: this.client,
      params: {
        ...this.object(key),
        Body: stream,
        ContentLength: size,
        ContentType: contentType,
        CacheControl: 'private, max-age=300',
      },
      queueSize: 1,
      partSize: 16 * 1024 * 1024,
    });
    await upload.done();
  }
  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand(this.object(key)), metadataRequest());
  }
  close() {
    if (this.client !== this.signer) this.signer.destroy();
    this.client.destroy();
  }
}
