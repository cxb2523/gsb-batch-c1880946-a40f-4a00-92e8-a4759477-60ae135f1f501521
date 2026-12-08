import { emptyEditorTimeline } from '@video/contracts';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import { getTimeline } from './editor.js';

const id = '926fa627-e718-47eb-9bc6-d7da2d1d3c38';
const route = `*/api/v1/versions/${id}/timeline`;
const payload = { timeline: emptyEditorTimeline(), updatedAt: '2026-12-04T00:00:00Z' };
const server = setupServer(
  http.get(route, () =>
    HttpResponse.json({ success: true, data: payload, meta: { requestId: 'test' } }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it('unwraps the actual timeline API contract', async () => {
  await expect(getTimeline(id)).resolves.toEqual(payload);
});

it('rejects an incompatible success response at the boundary', async () => {
  server.use(
    http.get(route, () =>
      HttpResponse.json({
        success: true,
        data: { ...payload, updatedAt: 1 },
        meta: { requestId: 'test' },
      }),
    ),
  );
  await expect(getTimeline(id)).rejects.toMatchObject({ name: 'ZodError' });
});
