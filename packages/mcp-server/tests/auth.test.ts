/**
 * Tests for auth.ts — API key validation, rate limiting, and token exchange.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { validateApiKey, authHeaders, authHeadersSync, RateLimiter, clearTokenCache, exchangeApiKeyForToken } from "../src/auth.js";
import { testConfig } from "./helpers.js";

// ─── validateApiKey ──────────────────────────────────────────────

describe("validateApiKey", () => {
  it("accepts a valid API key", () => {
    const result = validateApiKey("jfx_abcdef1234");
    expect(result.valid).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it("rejects undefined key", () => {
    const result = validateApiKey(undefined);
    expect(result.valid).toBe(false);
    expect(result.error).toContain("required");
  });

  it("rejects empty string", () => {
    const result = validateApiKey("");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("required");
  });

  it("rejects whitespace-only string", () => {
    const result = validateApiKey("   ");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("required");
  });

  it("rejects key without jfx_ prefix", () => {
    const result = validateApiKey("sk_abcdef1234");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("jfx_");
  });

  it("rejects key that is too short", () => {
    const result = validateApiKey("jfx_ab");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("too short");
  });
});

// ─── authHeaders ─────────────────────────────────────────────────
//
// authHeaders authenticates to the repair-api with the RAW API key. The
// repair-api authMiddleware accepts the `jfx_` key directly (keyStore.validate,
// incl. FirestoreApiKeyStore in production). It does NOT do token exchange:
// POST /api/v1/auth/token issues a Firebase *custom* token (or a dev/test
// in-memory TokenStore token), and authMiddleware accepts neither — a custom
// token fails verifyIdToken and isn't a registered API key. Sending an
// exchanged token therefore 401s every data call (regression fixed 2026-06-08;
// see cloud-flow integration test). authHeaders must never call the network.

describe("authHeaders", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the raw API key as the Bearer credential", async () => {
    const config = testConfig({ apiKey: "jfx_mykey123" });
    const headers = await authHeaders(config);
    expect(headers.Authorization).toBe("Bearer jfx_mykey123");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["X-JustFixIt-Mode"]).toBe("local");
  });

  it("never performs a network token exchange", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const config = testConfig({ apiKey: "jfx_mykey123" });
    await authHeaders(config);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reflects cloud mode", async () => {
    const config = testConfig({ mode: "cloud", apiKey: "jfx_cloudkey9" });
    const headers = await authHeaders(config);
    expect(headers["X-JustFixIt-Mode"]).toBe("cloud");
    expect(headers.Authorization).toBe("Bearer jfx_cloudkey9");
  });
});

// ─── exchangeApiKeyForToken (still exported; NOT used by authHeaders) ─────────

describe("exchangeApiKeyForToken", () => {
  beforeEach(() => {
    clearTokenCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearTokenCache();
  });

  it("returns null when the exchange request fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"));
    const config = testConfig({ apiKey: "jfx_mykey123" });
    expect(await exchangeApiKeyForToken(config)).toBeNull();
  });

  it("returns the exchanged token and caches it across calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        token: "exchanged-token-123",
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      }),
    } as Response);

    const config = testConfig({ apiKey: "jfx_mykey123" });
    expect(await exchangeApiKeyForToken(config)).toBe("exchanged-token-123");
    expect(await exchangeApiKeyForToken(config)).toBe("exchanged-token-123");
    // Second call served from cache — only one network round-trip.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

// ─── authHeadersSync ────────────────────────────────────────────

describe("authHeadersSync", () => {
  beforeEach(() => {
    clearTokenCache();
  });

  it("uses raw API key when no cached token", () => {
    const config = testConfig({ apiKey: "jfx_mykey123" });
    const headers = authHeadersSync(config);
    expect(headers.Authorization).toBe("Bearer jfx_mykey123");
  });
});

// ─── RateLimiter ─────────────────────────────────────────────────

describe("RateLimiter", () => {
  let limiter: RateLimiter;

  beforeEach(() => {
    limiter = new RateLimiter(3);
  });

  it("allows requests within the limit", () => {
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(true);
  });

  it("blocks requests over the limit", () => {
    limiter.check("key1");
    limiter.check("key1");
    limiter.check("key1");
    expect(limiter.check("key1")).toBe(false);
  });

  it("tracks different keys independently", () => {
    limiter.check("key1");
    limiter.check("key1");
    limiter.check("key1");
    expect(limiter.check("key1")).toBe(false);
    expect(limiter.check("key2")).toBe(true);
  });

  it("resets all state", () => {
    limiter.check("key1");
    limiter.check("key1");
    limiter.check("key1");
    expect(limiter.check("key1")).toBe(false);
    limiter.reset();
    expect(limiter.check("key1")).toBe(true);
  });
});
