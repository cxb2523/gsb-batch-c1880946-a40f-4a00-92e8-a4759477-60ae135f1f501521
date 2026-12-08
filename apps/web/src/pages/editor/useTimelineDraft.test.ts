import { act, renderHook } from '@testing-library/react';
import { emptyEditorTimeline } from '@video/contracts';
import { expect, it } from 'vitest';

import { useTimelineDraft } from './useTimelineDraft.js';

it('retains enough undo history to undo and redo sixty edits', () => {
  const original = emptyEditorTimeline();
  const key = 'videosystem.editor.history-test.version';
  const hook = renderHook(() =>
    useTimelineDraft({
      id: 'version',
      user: 'history-test',
      original,
      updatedAt: '2026-12-04T00:00:00Z',
      edit: true,
      onSaved: () => undefined,
    }),
  );
  try {
    act(() => {
      for (let i = 1; i <= 60; i += 1)
        hook.result.current.update({ ...original, width: original.width + i * 2 });
    });
    expect(hook.result.current.timeline.width).toBe(original.width + 120);
    expect(hook.result.current.canUndo).toBe(true);
    act(() => {
      for (let i = 0; i < 60; i += 1) hook.result.current.undo();
    });
    expect(hook.result.current.timeline).toEqual(original);
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(true);
    act(() => {
      for (let i = 0; i < 60; i += 1) hook.result.current.redo();
    });
    expect(hook.result.current.timeline.width).toBe(original.width + 120);
    expect(hook.result.current.canRedo).toBe(false);
  } finally {
    hook.unmount();
    localStorage.removeItem(key);
  }
});
