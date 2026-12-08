import { isAxiosError } from 'axios';

import { clearSession, readSession, restoreSession } from '../auth/session.js';
import { apiError } from './errors.js';
import { createTransport } from './transport.js';

export const http = createTransport();
const requestUsers = new WeakMap<object, string>();
http.interceptors.request.use((request) => {
  const session = readSession();
  if (session) {
    request.headers.set('Authorization', 'Bearer ' + session.accessToken);
    requestUsers.set(request, session.user.id);
  }
  return request;
});

http.interceptors.response.use(undefined, async (error: unknown) => {
  if (!isAxiosError<unknown>(error) || error.response?.status !== 401 || !error.config) throw error;
  const request = error.config;
  const authorization = request.headers.get('Authorization');
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) throw error;
  const token = authorization.slice(7);
  if (apiError(error)?.code !== 'TOKEN_EXPIRED') {
    clearSession(token);
    throw error;
  }
  const current = readSession();
  const userId = requestUsers.get(request);
  if (!current || current.user.id !== userId) throw error;
  const session = current.accessToken !== token ? current : await restoreSession();
  if (!session || session.user.id !== userId) throw error;
  request.headers.set('Authorization', 'Bearer ' + session.accessToken);
  // The raw transport makes this a single replay even if the refreshed request also returns 401.
  try {
    return await replay.request<unknown>(request);
  } catch (replayError) {
    if (isAxiosError(replayError) && replayError.response?.status === 401)
      clearSession(session.accessToken);
    throw replayError;
  }
});
const replay = createTransport();
