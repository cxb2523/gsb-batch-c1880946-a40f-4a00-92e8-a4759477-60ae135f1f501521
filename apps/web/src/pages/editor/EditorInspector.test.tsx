import { fireEvent, render, screen } from '@testing-library/react';
import { emptyEditorTimeline } from '@video/contracts';
import { expect, it, vi } from 'vitest';

import { EditorInspector } from './EditorInspector.js';

it('keeps readonly fields disabled and shows unsupported effects without enabling them', () => {
  const [track] = emptyEditorTimeline().tracks;
  if (track?.type !== 'video') throw new Error('missing video fixture');
  const clip = {
    ref: 'clip-test',
    assetId: '926fa627-e718-47eb-9bc6-d7da2d1d3c38',
    sourceInMs: 0,
    sourceOutMs: 1000,
    timelineStartMs: 0,
    speed: 1,
    volume: 1,
    transition: { type: 'CUT' as const },
    transitionDurationMs: 0,
    keyframes: {},
    effects: [],
  };
  const props = {
    clip,
    track,
    tracks: [track],
    time: 0,
    cropOn: false,
    onChange: vi.fn(),
    onCrop: vi.fn(),
  };
  const { rerender } = render(<EditorInspector {...props} editable={false} />);
  expect(screen.getByRole('spinbutton', { name: '音量' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '拖拽裁切' })).toBeDisabled();

  rerender(<EditorInspector {...props} editable />);
  fireEvent.click(screen.getByText('转场与特效'));
  expect(screen.getByRole('option', { name: 'sepia · 即将支持' })).toBeDisabled();
  expect(screen.getByRole('option', { name: '模糊' })).toBeEnabled();
});
