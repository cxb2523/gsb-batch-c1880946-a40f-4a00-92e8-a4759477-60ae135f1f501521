import { ErrorCode } from '@video/contracts';

import { AppError } from '../../shared/http.js';

const minute = 60000;
const maxKeys = 10000;

class Counters {
  private readonly entries = new Map<string, { count: number; until: number }>();

  count(key: string, now: number) {
    const entry = this.entries.get(key);
    if (entry && entry.until > now) return entry.count;
    this.entries.delete(key);
    return 0;
  }

  record(key: string, now: number, duration: number, resetAt?: number) {
    const count = this.count(key, now);
    const existing = this.entries.get(key);
    if (existing) {
      existing.count = count + 1;
      if (existing.count === resetAt) existing.until = now + duration;
      return;
    }
    if (this.entries.size >= maxKeys) {
      for (const [item, entry] of this.entries) if (entry.until <= now) this.entries.delete(item);
      if (this.entries.size >= maxKeys) {
        throw new AppError(429, ErrorCode.RATE_LIMITED, '请求过多，请稍后再试');
      }
    }
    this.entries.set(key, { count: 1, until: now + duration });
  }

  clear(key: string) {
    this.entries.delete(key);
  }
}

export class LoginLimits {
  private readonly ip = new Counters();
  private readonly accounts = new Counters();

  checkIp(ip: string, now: number) {
    if (this.ip.count(ip, now) >= 10)
      throw new AppError(429, ErrorCode.RATE_LIMITED, '请求过多，请稍后再试');
    this.ip.record(ip, now, minute);
  }

  checkAccount(username: string, now: number) {
    if (this.accounts.count(username, now) >= 5) {
      throw new AppError(429, ErrorCode.ACCOUNT_LOCKED, '登录失败次数过多，请 15 分钟后重试');
    }
  }

  failure(username: string, now: number) {
    this.accounts.record(username, now, 15 * minute, 5);
    this.checkAccount(username, now);
  }

  success(username: string) {
    this.accounts.clear(username);
  }
}
