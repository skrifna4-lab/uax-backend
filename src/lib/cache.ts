interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
}

export interface CacheStats {
  entries: number;
  hits: number;
  staleHits: number;
  misses: number;
  inflightCoalesced: number;
  inflightActive: number;
}

export class FastCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private hits = 0;
  private staleHits = 0;
  private misses = 0;
  private inflightCoalesced = 0;
  private readonly maxEntries: number;

  constructor(maxEntries = 4000) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): { value: T; fresh: boolean } | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) return null;
    const now = Date.now();
    if (now <= entry.expiresAt) {
      return { value: entry.value, fresh: true };
    }
    if (now <= entry.staleUntil) {
      return { value: entry.value, fresh: false };
    }
    this.store.delete(key);
    return null;
  }

  set<T>(key: string, value: T, ttlMs: number, staleWhileRevalidateMs = 0): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    const now = Date.now();
    this.store.set(key, {
      value,
      expiresAt: now + Math.max(0, ttlMs),
      staleUntil: now + Math.max(0, ttlMs) + Math.max(0, staleWhileRevalidateMs),
    });
  }

  async getOrFetch<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    options?: {
      forceRefresh?: boolean;
      staleWhileRevalidateMs?: number;
    },
  ): Promise<{ value: T; cacheHit: boolean; stale: boolean }> {
    const force = options?.forceRefresh === true;
    const swrMs = options?.staleWhileRevalidateMs ?? 0;

    if (!force) {
      const existing = this.get<T>(key);
      if (existing) {
        if (existing.fresh) {
          this.hits++;
          return { value: existing.value, cacheHit: true, stale: false };
        }
        // Stale-while-revalidate: devolver al instante y refrescar en segundo plano
        this.staleHits++;
        if (!this.inflight.has(key)) {
          void this.runFlight(key, ttlMs, swrMs, loader).catch(() => {});
        }
        return { value: existing.value, cacheHit: true, stale: true };
      }
    }

    const pending = this.inflight.get(key) as Promise<T> | undefined;
    if (pending && !force) {
      this.inflightCoalesced++;
      const value = await pending;
      return { value, cacheHit: true, stale: false };
    }

    this.misses++;
    const value = await this.runFlight(key, ttlMs, swrMs, loader);
    return { value, cacheHit: false, stale: false };
  }

  private async runFlight<T>(
    key: string,
    ttlMs: number,
    swrMs: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const promise = loader()
      .then((val) => {
        this.set(key, val, ttlMs, swrMs);
        return val;
      })
      .finally(() => {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
        }
      });

    this.inflight.set(key, promise);
    return promise;
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  stats(): CacheStats {
    return {
      entries: this.store.size,
      hits: this.hits,
      staleHits: this.staleHits,
      misses: this.misses,
      inflightCoalesced: this.inflightCoalesced,
      inflightActive: this.inflight.size,
    };
  }
}

export const globalCache = new FastCache(5000);
