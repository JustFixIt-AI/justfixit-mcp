/**
 * @justfixit/mcp-server — API key authentication
 *
 * Validates API keys structurally, then exchanges them for Firebase custom
 * tokens via the repair-api. Cached tokens are used for subsequent calls.
 */

import type { ServerConfig } from "./config.js";

export interface AuthResult {
  valid: boolean;
  error?: string;
}

/**
 * Simple sliding-window rate limiter keyed on API key.
 */
export class RateLimiter {
  private windows: Map<string, number[]> = new Map();
  private readonly maxRequests: number;
  private readonly windowMs = 60_000; // 1 minute
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(maxRequests: number) {
    this.maxRequests = maxRequests;
    this.startCleanup();
  }

  private startCleanup(): void {
    this.cleanupTimer = setInterval(() => this.sweep(), 120_000); // sweep every 2 min
    if (this.cleanupTimer && typeof this.cleanupTimer === "object" && "unref" in this.cleanupTimer) {
      this.cleanupTimer.unref();
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, timestamps] of this.windows) {
      const recent = timestamps.filter((t) => now - t < this.windowMs);
      if (recent.length === 0) {
        this.windows.delete(key);
      } else {
        this.windows.set(key, recent);
      }
    }
  }

  check(key: string): boolean {
    const now = Date.now();
    const timestamps = this.windows.get(key) ?? [];
    const recent = timestamps.filter((t) => now - t < this.windowMs);
    if (recent.length >= this.maxRequests) {
      this.windows.set(key, recent);
      return false;
    }
    recent.push(now);
    this.windows.set(key, recent);
    return true;
  }

  reset(): void {
    this.windows.clear();
  }

  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.windows.clear();
  }

  get size(): number {
    return this.windows.size;
  }
}

/**
 * Validate an API key format.
 *
 * Structural validation only (must start with "jfx_" and be long enough).
 * Real validation happens via token exchange with the repair-api.
 */
export function validateApiKey(key: string | undefined): AuthResult {
  if (!key || key.trim().length === 0) {
    return { valid: false, error: "API key is required. Set JUSTFIXIT_API_KEY." };
  }
  if (!key.startsWith("jfx_")) {
    return { valid: false, error: "Invalid API key format. Keys must start with 'jfx_'." };
  }
  if (key.length < 8) {
    return { valid: false, error: "Invalid API key: too short." };
  }
  return { valid: true };
}

// ─── Firebase Token Cache ────────────────────────────────────────

interface CachedToken {
  token: string;
  expiresAt: number; // epoch ms
}

let cachedToken: CachedToken | null = null;

// Refresh 5 minutes before expiry
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/**
 * Exchange an API key for a Firebase custom token via the repair-api.
 * Caches the result and refreshes before expiry.
 */
export async function exchangeApiKeyForToken(config: ServerConfig): Promise<string | null> {
  // Return cached token if still valid
  if (cachedToken && Date.now() < cachedToken.expiresAt - REFRESH_BUFFER_MS) {
    return cachedToken.token;
  }

  try {
    const response = await fetch(`${config.apiUrl}/api/v1/auth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ api_key: config.apiKey }),
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });

    if (!response.ok) {
      console.error(`[justfixit] Token exchange failed: ${response.status}`);
      return null;
    }

    const data = (await response.json()) as { token: string; expires_at: string };
    const expiresAt = new Date(data.expires_at).getTime();

    cachedToken = { token: data.token, expiresAt };
    return data.token;
  } catch (err) {
    console.error("[justfixit] Token exchange error:", err);
    return null;
  }
}

/**
 * Clear the cached Firebase token (for testing).
 */
export function clearTokenCache(): void {
  cachedToken = null;
}

/**
 * Build Authorization headers for Repair API calls.
 *
 * Sends the raw `jfx_` API key as the Bearer credential. The repair-api
 * authMiddleware accepts the API key directly (keyStore.validate, incl.
 * FirestoreApiKeyStore in production). Do NOT substitute an exchanged token
 * here: POST /api/v1/auth/token issues a Firebase *custom* token (or a dev/test
 * in-memory TokenStore token), and the data endpoints' authMiddleware accepts
 * neither — a custom token fails verifyIdToken and isn't a registered API key,
 * so an exchanged token 401s every call. (exchangeApiKeyForToken remains for the
 * /api/v1/auth/verify flow, but is intentionally not on this path.)
 *
 * Kept async for call-site compatibility (all tools `await authHeaders`).
 */
export async function authHeaders(config: ServerConfig): Promise<Record<string, string>> {
  return {
    Authorization: `Bearer ${config.apiKey}`,
    "Content-Type": "application/json",
    "X-JustFixIt-Mode": config.mode,
  };
}

/**
 * Synchronous auth headers — uses cached token if available, raw key otherwise.
 * For contexts where async isn't possible.
 */
export function authHeadersSync(config: ServerConfig): Record<string, string> {
  const token = cachedToken && Date.now() < cachedToken.expiresAt - REFRESH_BUFFER_MS
    ? cachedToken.token
    : config.apiKey;

  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-JustFixIt-Mode": config.mode,
  };
}
