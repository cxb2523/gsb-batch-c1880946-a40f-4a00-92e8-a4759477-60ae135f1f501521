type CachedFrame = { image: ImageBitmap; timestamp: number };
export type ProxyDecoder = { frame: (time: number) => CachedFrame | undefined; close: () => void };

async function range(url: string, start: number, length: number, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${start + length - 1}` },
    signal,
  });
  if (response.status !== 206) {
    await response.body?.cancel();
    throw new Error('代理暂不支持分段解码');
  }
  return response.arrayBuffer();
}

const frameBudget = 36;

/** MP4Box v2.6.0 and WebCodecs 2026-11-19 draft. https://github.com/gpac/mp4box.js / https://w3c.github.io/webcodecs/ */
export async function openProxyDecoder(
  url: string,
  signal: AbortSignal,
  failure: () => void,
  painted: () => void,
): Promise<ProxyDecoder> {
  const { BoxParser, MultiBufferStream, MP4BoxBuffer, createFile } = await import('mp4box');
  const file = createFile();
  let movie: Parameters<NonNullable<typeof file.onReady>>[0] | undefined;
  file.onReady = (ready) => {
    movie = ready;
  };
  let offset = 0;
  while (!movie && offset < 8 * 1024 * 1024) {
    const bytes = await range(url, offset, 256 * 1024, signal);
    if (!bytes.byteLength) break;
    const following = file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes, offset));
    offset = Math.max(following ?? 0, offset + bytes.byteLength);
  }
  const track = movie?.videoTracks[0];
  if (!track?.video) throw new Error('代理文件缺少可解码的视频轨');
  const entry = file.getTrackById(track.id).mdia.minf.stbl.stsd.entries[0];
  if (!(entry instanceof BoxParser.sampleEntry.avc1))
    throw new Error('代理编码不适用 WebCodecs H.264');
  const description = new MultiBufferStream();
  entry.avcC.write(description);
  const config = {
    codec: track.codec,
    codedWidth: track.video.width,
    codedHeight: track.video.height,
    description: description.buffer.slice(8),
    optimizeForLatency: true,
  };
  if (!(await VideoDecoder.isConfigSupported(config)).supported)
    throw new Error('当前设备没有可用的 WebCodecs 解码器');
  const samples = file.getTrackSamplesInfo(track.id);
  const offsetTime = track.edits?.find((edit) => edit.media_time >= 0)?.media_time ?? 0;
  const time = (sample: (typeof samples)[number]) =>
    Math.round(((sample.cts - offsetTime) * 1000000) / sample.timescale);
  const order = samples
    .map((sample, index) => ({ index, time: time(sample) }))
    .sort((a, b) => a.time - b.time);
  const frames = new Map<number, CachedFrame>();
  let active = false;
  let closed = false;
  let desired = 0;
  let decodedUntil = -Infinity;
  const decoder = new VideoDecoder({
    output: (frame) => {
      if (closed) {
        frame.close();
        return;
      }
      const { timestamp } = frame;
      // Copy out of the decoder's limited surface pool so playback can keep decoding.
      void createImageBitmap(frame)
        .then((image) => {
          if (closed) {
            image.close();
            return;
          }
          frames.get(timestamp)?.image.close();
          frames.set(timestamp, { image, timestamp });
          if (frames.size > frameBudget) {
            let oldest = Infinity;
            let furthest = -Infinity;
            for (const key of frames.keys()) {
              oldest = Math.min(oldest, key);
              furthest = Math.max(furthest, key);
            }
            const expired = oldest < desired ? oldest : furthest;
            frames.get(expired)?.image.close();
            frames.delete(expired);
          }
          if (timestamp === desired) painted();
        })
        .catch(() => {
          if (!closed) failure();
        })
        .finally(() => frame.close());
    },
    error: failure,
  });

  async function decode(index: number, prefetch = false) {
    if (active || closed) return;
    let first = index;
    while (first > 0 && !samples[first]?.is_sync) first--;
    let end = index + 1;
    while (end < samples.length && !samples[end]?.is_sync && end - index < 40) end++;
    const batch = samples.slice(first, end);
    if (prefetch && batch.length < frameBudget) {
      let unread = 0;
      for (const timestamp of frames.keys()) if (timestamp >= desired) unread++;
      // Leave room for the entire next GOP without evicting frames still ahead of the playhead.
      if (unread + batch.length > frameBudget) return;
    }
    active = true;
    try {
      const low = Math.min(...batch.map((sample) => sample.offset));
      const high = Math.max(...batch.map((sample) => sample.offset + sample.size));
      if (!batch.length || high - low > 16 * 1024 * 1024 || batch.length > 500)
        throw new Error('代理关键帧间距超出解码缓存');
      const bytes = await range(url, low, high - low, signal);
      if (closed) return;
      decoder.reset();
      decoder.configure(config);
      for (const sample of batch) {
        decoder.decode(
          new EncodedVideoChunk({
            type: sample.is_sync ? 'key' : 'delta',
            timestamp: time(sample),
            duration: Math.round((1000000 * sample.duration) / sample.timescale),
            data: new Uint8Array(bytes, sample.offset - low, sample.size),
          }),
        );
      }
      await decoder.flush();
      decodedUntil = Math.max(...batch.map(time));
    } catch {
      if (!closed && !signal.aborted) failure();
    } finally {
      active = false;
    }
  }

  return {
    frame(ms) {
      if (closed) return undefined;
      const key = ms * 1000;
      let low = 0;
      let high = order.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if ((order[middle]?.time ?? Infinity) <= key) low = middle + 1;
        else high = middle;
      }
      const sample = order[Math.max(0, low - 1)];
      if (!sample) return undefined;
      desired = sample.time;
      const result = frames.get(sample.time);
      if (!result) void decode(sample.index);
      else if (decodedUntil - sample.time < 300000) {
        const forward = order[Math.min(order.length - 1, low + 18)];
        if (forward && forward.time > decodedUntil) void decode(forward.index, true);
      }
      return result;
    },
    close() {
      closed = true;
      if (decoder.state !== 'closed') decoder.close();
      frames.forEach((frame) => frame.image.close());
      frames.clear();
    },
  };
}
