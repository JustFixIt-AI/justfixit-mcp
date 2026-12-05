/**
 * @justfixit/mcp-server — Fetch with retry and exponential backoff.
 *
 * Retries on transient errors (5xx, 429, network failures, timeouts).
 * Does NOT retry on 4xx client errors (except 429 Too Many Requests).
 */

/** Hard policy ceiling: additional attempts after the first request. */
export const MAX_AUTOMATIC_RETRIES = 10;

export interface RetryConfig {
  /** Maximum number of retry attempts (default 3) */
  maxRetries: number;
  /** Base delay in ms before first retry (default 1000) */
  baseDelayMs: number;
  /** Request timeout in ms per attempt (default 30000) */
  timeoutMs: number;
}

const DEFAULT_RETRY: RetryConfig = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  timeoutMs: 30_000,
};

function backoffDelay(attempt: number, baseMs: number): number {
  const exponential = baseMs * Math.pow(2, attempt);
  const jitter = Math.random() * baseMs;
  return exponential + jitter;
}

function isRetryable(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Fetch with automatic retry on transient failures.
 * Returns the Response on success or throws on exhausted retries.
 */
export async function fetchWithRetry(
  url: string,
  options: RequestInit,
  retryConfig?: Partial<RetryConfig>,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<Response> {
  const config = { ...DEFAULT_RETRY, ...retryConfig };
  if (config.maxRetries === undefined) config.maxRetries = DEFAULT_RETRY.maxRetries;
  if (!Number.isInteger(config.maxRetries) || config.maxRetries < 0 || config.maxRetries > MAX_AUTOMATIC_RETRIES) {
    throw new TypeError(`maxRetries must be an integer from 0 through ${MAX_AUTOMATIC_RETRIES}`);
  }
  let lastError: unknown;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await fetchFn(url, {
        ...options,
        signal: controller.signal,
      });

      // Non-retryable client error — return immediately
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        return response;
      }

      // Success — return
      if (response.ok) {
        return response;
      }

      // Retryable server error — retry if attempts remain
      if (isRetryable(response.status) && attempt < config.maxRetries) {
        clearTimeout(timeout);
        await sleep(backoffDelay(attempt, config.baseDelayMs));
        continue;
      }

      // Exhausted retries — return the last response
      return response;
    } catch (err: unknown) {
      lastError = err;

      // Timeout or network error — retry if attempts remain
      if (attempt < config.maxRetries) {
        clearTimeout(timeout);
        await sleep(backoffDelay(attempt, config.baseDelayMs));
        continue;
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  // All retries exhausted with errors
  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
