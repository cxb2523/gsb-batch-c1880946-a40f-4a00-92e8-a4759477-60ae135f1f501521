import {
  type EditorAsset,
  type Timeline,
  clipEnd,
  orderedClips,
  timelineSchema,
} from '@video/contracts';

import { EditorPlayer } from '../../src/pages/editor/player-engine.js';

type FrameRequest = { frame: number; width: number; height: number };

declare global {
  interface Window {
    editorPixelFixture: {
      open: (timeline: Timeline, asset: EditorAsset) => void;
      sample: (request: FrameRequest) => Promise<number[]>;
      close: () => void;
    };
  }
}

let dispose: () => void = () => undefined;
let capture: (request: FrameRequest) => Promise<number[]> = () =>
  Promise.reject(new Error('Fixture is not initialized'));

window.editorPixelFixture = {
  open(timeline, asset) {
    dispose();
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Canvas is missing');
    const model = timelineSchema.parse(timeline);
    const track = model.tracks.find((item) => item.type === 'video');
    if (!track) throw new Error('Video track is missing');
    const items = orderedClips(track.clips);
    canvas.width = model.width;
    canvas.height = model.height;
    let problem: string | undefined;
    const player = new EditorPlayer(
      () => undefined,
      (message) => {
        problem = message;
      },
    );
    const assets = new Map([[asset.id, asset]]);
    dispose = () => player.close();
    capture = async ({ frame, width, height }) => {
      const time = (frame * 1000) / model.fps + 0.01;
      const wanted = new Map(
        items
          .filter((clip) => clip.timelineStartMs <= time && time < clipEnd(clip))
          .map((clip) => [
            clip.ref,
            (clip.sourceInMs + (time - clip.timelineStartMs) * clip.speed) * 1000,
          ]),
      );
      if (!wanted.size) throw new Error(`No clip at output frame ${frame}`);
      const deadline = performance.now() + 8000;
      const presented = new Map<string, number>();
      while (performance.now() < deadline) {
        if (problem) throw new Error(problem);
        presented.clear();
        player.render(canvas, model, assets, time, false, 0, (ref, timestamp) =>
          presented.set(ref, timestamp),
        );
        if (
          [...wanted].every(
            ([ref, timestamp]) => Math.abs((presented.get(ref) ?? Infinity) - timestamp) < 100,
          )
        ) {
          const output = document.createElement('canvas');
          output.width = width;
          output.height = height;
          const context = output.getContext('2d');
          if (!context) throw new Error('Canvas output is unavailable');
          context.drawImage(canvas, 0, 0, width, height);
          return Array.from(context.getImageData(0, 0, width, height).data);
        }
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      throw new Error(
        `WebCodecs did not present frame ${frame}: expected ${JSON.stringify([...wanted])}, got ${JSON.stringify([...presented])}`,
      );
    };
  },
  sample: (request) => capture(request),
  close: () => dispose(),
};
