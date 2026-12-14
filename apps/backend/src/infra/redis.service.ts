import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { config } from '../config.js';

/**
 * Cache with tag invalidation: each tag has a version counter which is part of the key,
 * so bumping the counter orphans every entry with that tag (they expire by TTL).
 * A Redis outage degrades to "no cache", never to an error page.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly log = new Logger('Redis');
  readonly client = new Redis(config.REDIS_URL, { keyPrefix: config.REDIS_PREFIX, maxRetriesPerRequest: 1, enableOfflineQueue: true });

  constructor() {
    this.client.on('error', (e: Error) => this.log.warn(e.message));
  }
  async onModuleDestroy() {
    await this.client.quit().catch(() => undefined);
  }

  async cached<T>(tags: string[], key: string, ttlSeconds: number, load: () => Promise<T>, refresh = false): Promise<T> {
    let full: string;
    try {
      const versions = await this.client.mget(tags.map((t) => `tag:${t}`));
      full = `c:${key}:${versions.map((v) => v ?? '0').join('.')}`;
      const hit = refresh ? null : await this.client.get(full);
      if (hit) return JSON.parse(hit) as T;
    } catch {
      return load();
    }
    const value = await load();
    if (value !== null && value !== undefined) await this.client.set(full, JSON.stringify(value), 'EX', ttlSeconds).catch(() => undefined);
    return value;
  }

  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  /** Tells the storefront to drop pages with these tags. Coalesced, so an import sends a few calls rather than thousands. */
  private notifyStorefront(tags: string[]) {
    if (!config.REVALIDATE_SECRET) return;
    tags.forEach((t) => this.pending.add(t));
    this.timer ??= setTimeout(() => {
      const body = JSON.stringify({ tags: [...this.pending] });
      this.pending.clear();
      this.timer = null;
      fetch(`${config.STOREFRONT_URL}/internal/revalidate`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-revalidate-secret': config.REVALIDATE_SECRET! }, body, signal: AbortSignal.timeout(5000) })
        .then((r) => { if (!r.ok) this.log.warn(`Storefront revalidation answered ${r.status}`); }, (e: Error) => this.log.warn(`Storefront revalidation failed: ${e.message}`));
    }, 150);
  }

  async invalidate(...tags: string[]) {
    this.notifyStorefront(tags);
    try {
      const p = this.client.pipeline();
      tags.forEach((t) => p.incr(`tag:${t}`));
      await p.exec();
    } catch (e) {
      this.log.error(`Cache invalidation failed for ${tags.join(',')}: ${(e as Error).message}`);
    }
  }

  /** Fixed-window counter. Returns hits in the current window. */
  async hit(key: string, windowSeconds: number): Promise<number> {
    const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSeconds)}`;
    const n = await this.client.incr(k);
    if (n === 1) await this.client.expire(k, windowSeconds);
    return n;
  }
}
