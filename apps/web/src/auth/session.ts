import type { LoginInput, PermissionCode, SessionDto } from '@video/contracts';
import { useSyncExternalStore } from 'react';

import { login, logout, refresh } from '../api/modules/auth.js';

let session: SessionDto | null | undefined;
let revision = 0;
let pending: Promise<SessionDto | null> | undefined;
const listeners = new Set<() => void>();

function setSession(value: SessionDto | null) {
  session = value;
  revision++;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function readSession() {
  return session;
}
export function useSession() {
  return useSyncExternalStore(subscribe, readSession);
}
export function usePermission(code: PermissionCode) {
  return useSession()?.user.permissions.includes(code) ?? false;
}
export function clearSession(accessToken?: string) {
  if (accessToken === undefined || session?.accessToken === accessToken) setSession(null);
}

export async function signIn(input: LoginInput) {
  const next = await login(input);
  setSession(next);
}

export async function signOut() {
  await logout();
  setSession(null);
}

async function requestRefresh(): Promise<SessionDto> {
  if (navigator.locks) return await navigator.locks.request('videosystem-refresh', refresh);
  return refresh();
}

export function restoreSession() {
  if (pending) return pending;
  const version = revision;
  pending = requestRefresh()
    .then((value) => {
      if (revision === version) setSession(value);
      return session ?? null;
    })
    .catch(() => {
      if (revision === version) setSession(null);
      return session ?? null;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
