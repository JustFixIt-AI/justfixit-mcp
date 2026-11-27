/**
 * Edge-case tests for MCP server tool validation —
 * search input edge cases, auth edge cases, cache behavior, rate limiting.
 */

import { describe, it, expect } from "vitest";
import { handleSearch, SearchInputSchema } from "../../src/tools/search.js";
import { DiagnoseInputSchema } from "../../src/tools/diagnose.js";
import { LruCache, cacheKey } from "../../src/cache.js";
import { validateApiKey, RateLimiter } from "../../src/auth.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  searchApiResponse,
  validSystemState,
} from "../helpers.js";

// ─── SearchInputSchema validation ───────────────────────────────

describe("SearchInputSchema — validation edge cases", () => {
  it("rejects query over 500 chars", () => {
    const result = SearchInputSchema.safeParse({
      query: "a".repeat(501),
    });
    expect(result.success).toBe(false);
  });

  it("accepts query at exactly 500 chars", () => {
    const result = SearchInputSchema.safeParse({
      query: "a".repeat(500),
    });
    expect(result.success).toBe(true);
  });

  it("rejects platform with special characters (injection prevention)", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      platform: "windows; DROP TABLE",
    });
    expect(result.success).toBe(false);
  });

  it("rejects tier with special characters", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      tier: "vendor' OR 1=1",
    });
    expect(result.success).toBe(false);
  });

  it("accepts platform with dots and hyphens", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      platform: "windows-11.0",
    });
    expect(result.success).toBe(true);
  });

  it("rejects min_score below 0", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      min_score: -0.1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects min_score above 1", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      min_score: 1.01,
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-integer limit", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      limit: 5.5,
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative limit", () => {
    const result = SearchInputSchema.safeParse({
      query: "test",
      limit: -1,
    });
    expect(result.success).toBe(false);
  });
});

// ─── DiagnoseInputSchema validation ─────────────────────────────

describe("DiagnoseInputSchema — validation edge cases", () => {
  it("rejects completely empty input", () => {
    const result = DiagnoseInputSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("rejects system_state with invalid OS platform", () => {
    const state = { ...validSystemState, os: { ...validSystemState.os, platform: "beos" } };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(false);
  });

  it("rejects IP address with script injection", () => {
    const state = {
      ...validSystemState,
      network: {
        connected: true,
        adapters: [
          { name: "eth0", type: "ethernet" as const, status: "connected" as const, ip_address: "<script>alert(1)</script>" },
        ],
      },
    };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(false);
  });

  it("rejects DNS servers with domain names (SSRF prevention)", () => {
    const state = {
      ...validSystemState,
      network: {
        connected: true,
        adapters: [],
        dns_servers: ["evil.attacker.com"],
      },
    };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(false);
  });

  it("accepts valid DNS server IPs", () => {
    const state = {
      ...validSystemState,
      network: {
        connected: true,
        adapters: [],
        dns_servers: ["8.8.8.8", "1.1.1.1"],
      },
    };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(true);
  });

  it("rejects symptom strings over 1000 chars", () => {
    const state = {
      ...validSystemState,
      symptoms: ["x".repeat(1001)],
    };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(false);
  });

  it("rejects more than 200 error entries", () => {
    const errors = Array.from({ length: 201 }, (_, i) => ({
      source: "App",
      code: String(i),
      message: "Error",
      timestamp: "2025-01-01T00:00:00Z",
      severity: "error" as const,
    }));
    const state = { ...validSystemState, errors };
    const result = DiagnoseInputSchema.safeParse({ system_state: state });
    expect(result.success).toBe(false);
  });
});

// ─── validateApiKey ─────────────────────────────────────────────

describe("validateApiKey — edge cases", () => {
  it("rejects undefined key", () => {
    expect(validateApiKey(undefined).valid).toBe(false);
  });

  it("rejects empty string", () => {
    expect(validateApiKey("").valid).toBe(false);
  });

  it("rejects whitespace-only key", () => {
    expect(validateApiKey("   ").valid).toBe(false);
  });

  it("rejects key not starting with jfx_", () => {
    expect(validateApiKey("abc_12345678").valid).toBe(false);
  });

  it("rejects jfx_ prefix but too short", () => {
    expect(validateApiKey("jfx_abc").valid).toBe(false);
  });

  it("accepts valid key format", () => {
    expect(validateApiKey("jfx_test1234").valid).toBe(true);
  });
});

// ─── LruCache ───────────────────────────────────────────────────

describe("LruCache — edge cases", () => {
  it("evicts oldest entry when capacity exceeded", () => {
    const cache = new LruCache({ maxEntries: 2, ttlMs: 60_000 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3); // should evict "a"
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("c")).toBe(3);
  });

  it("returns undefined for expired entries", async () => {
    const cache = new LruCache({ maxEntries: 10, ttlMs: 1 });
    cache.set("key", "value");
    // Wait for TTL to expire
    await new Promise((r) => setTimeout(r, 10));
    expect(cache.get("key")).toBeUndefined();
  });

  it("has() returns false for expired entries", async () => {
    const cache = new LruCache({ maxEntries: 10, ttlMs: 1 });
    cache.set("key", "value");
    await new Promise((r) => setTimeout(r, 10));
    expect(cache.has("key")).toBe(false);
  });

  it("clear removes all entries", () => {
    const cache = new LruCache({ maxEntries: 10, ttlMs: 60_000 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("size evicts expired before counting", async () => {
    const cache = new LruCache({ maxEntries: 10, ttlMs: 1 });
    cache.set("a", 1);
    cache.set("b", 2);
    await new Promise((r) => setTimeout(r, 10));
    expect(cache.size).toBe(0);
  });

  it("get refreshes LRU position", () => {
    const cache = new LruCache({ maxEntries: 2, ttlMs: 60_000 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.get("a"); // refresh "a" — now "b" is oldest
    cache.set("c", 3); // should evict "b"
    expect(cache.get("a")).toBe(1);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBe(3);
  });
});

// ─── cacheKey ───────────────────────────────────────────────────

describe("cacheKey", () => {
  it("produces stable key regardless of property order", () => {
    const key1 = cacheKey({ a: 1, b: 2 });
    const key2 = cacheKey({ b: 2, a: 1 });
    expect(key1).toBe(key2);
  });

  it("produces different keys for different values", () => {
    const key1 = cacheKey({ tool: "search", query: "a" });
    const key2 = cacheKey({ tool: "search", query: "b" });
    expect(key1).not.toBe(key2);
  });
});

// ─── RateLimiter ────────────────────────────────────────────────

describe("RateLimiter — edge cases", () => {
  it("blocks after max requests", () => {
    const limiter = new RateLimiter(3);
    expect(limiter.check("k")).toBe(true);
    expect(limiter.check("k")).toBe(true);
    expect(limiter.check("k")).toBe(true);
    expect(limiter.check("k")).toBe(false);
    limiter.destroy();
  });

  it("tracks separate keys independently", () => {
    const limiter = new RateLimiter(1);
    expect(limiter.check("k1")).toBe(true);
    expect(limiter.check("k2")).toBe(true); // different key
    expect(limiter.check("k1")).toBe(false); // k1 exhausted
    limiter.destroy();
  });

  it("reset clears all windows", () => {
    const limiter = new RateLimiter(1);
    limiter.check("k1");
    expect(limiter.size).toBe(1);
    limiter.reset();
    expect(limiter.size).toBe(0);
    expect(limiter.check("k1")).toBe(true); // can use again
    limiter.destroy();
  });

  it("destroy clears interval and state", () => {
    const limiter = new RateLimiter(10);
    limiter.check("k1");
    limiter.destroy();
    expect(limiter.size).toBe(0);
  });
});

// ─── handleSearch with cache ────────────────────────────────────

describe("handleSearch — caching behavior", () => {
  it("returns cached result on second call", async () => {
    const cache = new LruCache({ maxEntries: 10, ttlMs: 60_000 });
    const config = testConfig();
    const limiter = testRateLimiter();

    // First call — hits API
    await handleSearch(
      { query: "chrome" },
      config,
      limiter,
      mockFetch(200, searchApiResponse),
      cache,
    );

    // Second call — should use cache (even if fetch would fail)
    const result = await handleSearch(
      { query: "chrome" },
      config,
      limiter,
      mockFetchNetworkError("should not be called"),
      cache,
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data._cached).toBe(true);
  });
});

// ─── handleSearch — 403 status ──────────────────────────────────

describe("handleSearch — API error codes", () => {
  it("handles 403 from API", async () => {
    const result = await handleSearch(
      { query: "test" },
      testConfig(),
      testRateLimiter(),
      mockFetch(403, { error: "Forbidden" }),
    );
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("403");
  });

  it("handles 429 from API", async () => {
    const result = await handleSearch(
      { query: "test" },
      testConfig(),
      testRateLimiter(),
      mockFetch(429, { error: "Too Many Requests" }),
    );
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("429");
  });
});
