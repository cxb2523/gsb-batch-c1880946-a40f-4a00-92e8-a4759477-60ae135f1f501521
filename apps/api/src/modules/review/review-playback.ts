import { Readable } from 'node:stream';

import type { PrismaClient } from '@prisma/client';
import { timelineSchema, visibleProvenanceSchema } from '@video/contracts';

import type { AssetStorage } from '../../shared/asset-storage.js';
import { hlsManifestName, hlsObjectKey, hlsSegmentName } from '../../shared/editor-render.js';
import { notFound } from '../../shared/http.js';
import { visibleAssets } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';
import { VersionsService } from '../versions/versions.service.js';
import { storedReviewSource } from './review-source.js';

export const reviewPlaylistPath = (versionId: string) =>
  `/api/v1/versions/${versionId}/review/index.m3u8`;
const playableStages = new Set(['INTERNAL_REVIEW', 'APPROVING', 'APPROVED', 'PUBLISHED']);
const maxManifestBytes = 1024 * 1024;

export class ReviewPlayback {
  private readonly versions: VersionsService;
  constructor(
    private readonly db: PrismaClient,
    private readonly store: AssetStorage,
    private readonly actor: Principal,
  ) {
    this.versions = new VersionsService(db, store, actor);
  }

  async aiLicenseWarnings(id: string) {
    const version = await this.versions.find(this.db, id);
    const timeline = timelineSchema.parse(version.cutList);
    const assetIds = [
      ...new Set(
        timeline.tracks.flatMap((track) =>
          track.type === 'subtitle' ? [] : track.clips.map(({ assetId }) => assetId),
        ),
      ),
    ];
    const assets = await this.db.asset.findMany({
      where: { ...visibleAssets(this.actor), id: { in: assetIds }, source: 'AI_GENERATED' },
      select: { id: true, name: true, provenance: true },
    });
    return assets.flatMap((asset) => {
      const provenance = visibleProvenanceSchema.safeParse(asset.provenance).data;
      if (!provenance) return [];
      const models = provenance.models
        .filter((model) => !model.license || !model.commercialUse)
        .map(({ name }) => name);
      return models.length
        ? [{ assetId: asset.id, assetName: asset.name, workflow: provenance.workflow.name, models }]
        : [];
    });
  }

  private async get(id: string) {
    const version = await this.versions.find(this.db, id);
    const durationMs = timelineSchema.parse(version.cutList).durationMs;
    const source = playableStages.has(version.productionStage)
      ? await storedReviewSource(this.db, id)
      : null;
    return { source, durationMs };
  }

  async playback(id: string) {
    const { source, durationMs } = await this.get(id);
    return {
      durationMs,
      mode: source?.mode ?? null,
      mp4Url: source ? await this.store.signRead(source.key, undefined, 3600) : null,
      hlsPath: source?.hls ? reviewPlaylistPath(id) : null,
    };
  }

  async manifest(id: string) {
    const { source, durationMs } = await this.get(id);
    if (!source?.hls) throw notFound();
    const { body } = await this.store.download(hlsObjectKey(source.key, hlsManifestName));
    if (!(body instanceof Readable)) throw new Error('STORAGE_STREAM_INVALID');
    let text = '';
    body.setEncoding('utf8');
    for await (const chunk of body as AsyncIterable<string>) {
      text += chunk;
      if (text.length > maxManifestBytes) throw new Error('REVIEW_HLS_MANIFEST_TOO_LARGE');
    }
    const ttl = Math.min(86400, Math.max(3600, Math.ceil(durationMs / 1000) + 3600));
    return (
      await Promise.all(
        text.split(/\r?\n/).map(async (line) => {
          if (!line || /^#[A-Z\d:-]+(?:[\d,.\-A-Z:_ ]*)$/.test(line)) return line;
          if (!hlsSegmentName.test(line)) throw new Error('REVIEW_HLS_MANIFEST_INVALID');
          return this.store.signRead(hlsObjectKey(source.key, line), undefined, ttl);
        }),
      )
    ).join('\n');
  }
}
