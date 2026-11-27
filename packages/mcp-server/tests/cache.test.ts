import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { LruCache, cacheKey } from "../src/cache.js";

describe("LruCache", () => {
  it("stores and retrieves values", () => {
    const cache = new LruCache();
    cache.set("a", { result: 1 });
    expect(cache.get("a")).toEqual({ result: 1 });
  });

  it("returns undefined for missing keys", () => {
    const cache = new LruCache();
    expect(cache.get("missing")).toBeUndefined();
  });

  it("evicts expired entries", () => {
    vi.useFakeTimers();
    const cache = new LruCache({ ttlMs: 100 });
    cache.set("a", "value");
    expect(cache.get("a")).toBe("value");

    vi.advanceTimersByTime(150);
    expect(cache.get("a")).toBeUndefined();
    vi.useRealTimers();
  });

  it("evicts LRU entry when at capacity", () => {
    const cache = new LruCache({ maxEntries: 2 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3); // should evict "a"
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("c")).toBe(3);
  });

  it("moves accessed entries to most-recent", () => {
    const cache = new LruCache({ maxEntries: 2 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.get("a"); // access "a" so it's now most recent
    cache.set("c", 3); // should evict "b" instead of "a"
    expect(cache.get("a")).toBe(1);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBe(3);
  });

  it("reports size excluding expired entries", () => {
    vi.useFakeTimers();
    const cache = new LruCache({ ttlMs: 100 });
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.size).toBe(2);

    vi.advanceTimersByTime(150);
    expect(cache.size).toBe(0);
    vi.useRealTimers();
  });

  it("clears all entries", () => {
    const cache = new LruCache();
    cache.set("a", 1);
    cache.set("b", 2);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("has() returns true for present, false for absent/expired", () => {
    vi.useFakeTimers();
    const cache = new LruCache({ ttlMs: 100 });
    cache.set("a", 1);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);

    vi.advanceTimersByTime(150);
    expect(cache.has("a")).toBe(false);
    vi.useRealTimers();
  });
});

describe("cacheKey", () => {
  it("produces stable keys regardless of property order", () => {
    const a = cacheKey({ b: 2, a: 1 });
    const b = cacheKey({ a: 1, b: 2 });
    expect(a).toBe(b);
  });

  it("produces different keys for different values", () => {
    const a = cacheKey({ q: "dns" });
    const b = cacheKey({ q: "printer" });
    expect(a).not.toBe(b);
  });
});
