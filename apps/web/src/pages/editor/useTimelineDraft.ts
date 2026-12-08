import { type Timeline, timelineSchema } from '@video/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { apiError, errorMessage } from '../../api/errors.js';
import { getTimeline, putTimeline } from '../../api/modules/editor.js';
import { validateEdit } from './timeline-actions.js';

type State = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
const maxHistory = 100;

function readDraft(key: string, original: Timeline, updatedAt: string) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { timeline: original, revision: updatedAt };
    const record: unknown = JSON.parse(raw);
    if (
      typeof record === 'object' &&
      record &&
      'timeline' in record &&
      'revision' in record &&
      typeof record.revision === 'string'
    ) {
      const parsed = timelineSchema.safeParse(record.timeline);
      if (parsed.success) return { timeline: parsed.data, revision: record.revision };
    }
  } catch {
    /* A storage restriction cannot prevent editing. */
  }
  return { timeline: original, revision: updatedAt };
}

export function useTimelineDraft({
  id,
  user,
  original,
  updatedAt,
  edit,
  onSaved,
}: {
  id: string;
  user: string;
  original: Timeline;
  updatedAt: string;
  edit: boolean;
  onSaved: () => void;
}) {
  const key = `videosystem.editor.${user}.${id}`;
  const [initial] = useState(() =>
    edit ? readDraft(key, original, updatedAt) : { timeline: original, revision: updatedAt },
  );
  const [timeline, setTimeline] = useState(initial.timeline);
  const current = useRef(timeline);
  const revision = useRef(initial.revision);
  const persisted = useRef(original);
  const past = useRef<Timeline[]>([]);
  const future = useRef<Timeline[]>([]);
  const [steps, setSteps] = useState({ canUndo: false, canRedo: false });
  const task = useRef<Promise<boolean>>();
  const [state, setState] = useState<State>(
    initial.timeline === original ? 'saved' : initial.revision === updatedAt ? 'dirty' : 'conflict',
  );
  const [problem, setProblem] = useState(
    initial.revision === updatedAt ? '' : '本地草稿基于较旧的服务器版本',
  );
  const conflict = useRef(initial.revision !== updatedAt);
  const [storageError, setStorageError] = useState(false);

  const keep = useCallback(() => {
    try {
      if (persisted.current === current.current) localStorage.removeItem(key);
      else
        localStorage.setItem(
          key,
          JSON.stringify({ timeline: current.current, revision: revision.current }),
        );
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [key]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (!edit) return true;
    if (task.current && !(await task.current)) return false;
    if (conflict.current) return false;
    if (persisted.current === current.current) return true;
    const content = current.current;
    setState('saving');
    const saving = (async () => {
      try {
        const response = await putTimeline(id, { timeline: content, updatedAt: revision.current });
        persisted.current = content;
        revision.current = response.updatedAt;
        keep();
        setState(current.current === persisted.current ? 'saved' : 'dirty');
        setProblem('');
        onSaved();
        return true;
      } catch (failure) {
        conflict.current = apiError(failure)?.code === 'TIMELINE_CONFLICT';
        setState(conflict.current ? 'conflict' : 'error');
        setProblem(errorMessage(failure));
        return false;
      } finally {
        task.current = undefined;
      }
    })();
    task.current = saving;
    return saving;
  }, [edit, id, keep, onSaved]);

  useEffect(() => {
    if (state !== 'dirty' || !edit) return;
    const timer = window.setTimeout(() => void flush(), 800);
    return () => window.clearTimeout(timer);
  }, [edit, flush, state, timeline]);

  function take(next: Timeline) {
    setSteps({ canUndo: past.current.length > 0, canRedo: future.current.length > 0 });
    current.current = next;
    setTimeline(next);
    keep();
    if (!conflict.current) setState(current.current === persisted.current ? 'saved' : 'dirty');
  }

  function update(next: Timeline) {
    if (!edit) return;
    const validated = validateEdit(next);
    if (JSON.stringify(validated) === JSON.stringify(current.current)) return;
    past.current = [...past.current.slice(1 - maxHistory), current.current];
    future.current = [];
    take(validated);
  }

  function step(redo: boolean) {
    if (!edit) return;
    const from = redo ? future.current : past.current;
    const to = redo ? past.current : future.current;
    const next = from.pop();
    if (!next) return;
    to.push(current.current);
    take(next);
  }

  function load(next: Timeline, stamp: string) {
    past.current = [...past.current.slice(1 - maxHistory), current.current];
    future.current = [];
    revision.current = stamp;
    persisted.current = next;
    conflict.current = false;
    setProblem('');
    take(next);
  }

  async function resolve(keepLocal: boolean) {
    const fresh = await getTimeline(id);
    if (!keepLocal) {
      load(fresh.timeline, fresh.updatedAt);
      return;
    }
    revision.current = fresh.updatedAt;
    conflict.current = false;
    setProblem('');
    keep();
    await flush();
  }

  return {
    timeline,
    update,
    undo: () => step(false),
    redo: () => step(true),
    ...steps,
    state,
    problem,
    storageError,
    flush,
    resolve,
    load,
    revision: () => revision.current,
  };
}
