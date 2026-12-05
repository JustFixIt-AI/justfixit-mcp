/**
 * @justfixit/mcp-server — In-memory offline queue for fire-and-forget operations.
 *
 * When the Repair API is unreachable, non-critical operations (outcome reports)
 * are queued in memory and drained when connectivity returns.
 */

export interface QueuedItem {
  /** Tool name that generated the request */
  tool: string;
  /** HTTP method */
  method: string;
  /** Target URL */
  url: string;
  /** Request headers */
  headers: Record<string, string>;
  /** Request body (serialized JSON) */
  body: string;
  /** When the item was queued */
  queuedAt: number;
  /** Number of drain attempts so far */
  attempts: number;
}

export interface QueueConfig {
  /** Maximum items in queue (default 50) */
  maxSize: number;
  /** Maximum drain attempts before discarding (default 5) */
  maxAttempts: number;
}

export class OfflineQueue {
  private items: QueuedItem[] = [];
  private readonly maxSize: number;
  private readonly maxAttempts: number;

  constructor(config?: Partial<QueueConfig>) {
    this.maxSize = config?.maxSize ?? 50;
    this.maxAttempts = config?.maxAttempts ?? 5;
  }

  enqueue(item: Omit<QueuedItem, "queuedAt" | "attempts">): boolean {
    if (this.items.length >= this.maxSize) {
      // Drop oldest item to make room
      this.items.shift();
    }
    this.items.push({
      ...item,
      queuedAt: Date.now(),
      attempts: 0,
    });
    return true;
  }

  get size(): number {
    return this.items.length;
  }

  peek(): ReadonlyArray<QueuedItem> {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
  }

  /**
   * Attempt to drain the queue by sending all queued requests.
   * Successfully sent items are removed. Failed items stay for next drain.
   * Items exceeding maxAttempts are discarded.
   */
  async drain(
    fetchFn: typeof globalThis.fetch = globalThis.fetch,
    timeoutMs: number = 10_000,
  ): Promise<{ sent: number; failed: number; discarded: number }> {
    const results = { sent: 0, failed: 0, discarded: 0 };
    const remaining: QueuedItem[] = [];

    for (const item of this.items) {
      item.attempts++;

      if (item.attempts > this.maxAttempts) {
        results.discarded++;
        continue;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchFn(item.url, {
          method: item.method,
          headers: item.headers,
          body: item.body,
          signal: controller.signal,
        });

        if (response.ok || (response.status >= 400 && response.status < 500)) {
          // Success or non-retryable client error — remove from queue
          results.sent++;
        } else {
          // Server error — keep in queue
          remaining.push(item);
          results.failed++;
        }
      } catch {
        // Network error — keep in queue
        remaining.push(item);
        results.failed++;
      } finally {
        clearTimeout(timeout);
      }
    }

    this.items = remaining;
    return results;
  }
}
