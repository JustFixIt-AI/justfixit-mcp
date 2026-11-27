/**
 * @justfixit/mcp-server — TTL LRU cache for diagnostic and search results.
 *
 * Avoids redundant API calls when the same system state or query
 * is submitted multiple times within a short window.
 */

export interface CacheConfig {
  /** Maximum number of entries (default 100) */
  maxEntries: number;
  /** Time-to-live in milliseconds (default 5 minutes) */
  ttlMs: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class LruCache<T = unknown> {
  private map = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(config?: Partial<CacheConfig>) {
    this.maxEntries = config?.maxEntries ?? 100;
    this.ttlMs = config?.ttlMs ?? 5 * 60 * 1000;
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }

    // Move to end (most recently used)
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    // Delete first so re-insert goes to end
    this.map.delete(key);

    // Evict oldest if at capacity
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }

    this.map.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  get size(): number {
    this.evictExpired();
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.map) {
      if (now > entry.expiresAt) this.map.delete(key);
    }
  }
}

/**
 * Create a stable cache key from an object by sorting keys and stringifying.
 */
export function cacheKey(obj: unknown): string {
  return JSON.stringify(obj, Object.keys(obj as Record<string, unknown>).sort());
}
