import { describe, it, expect } from "vitest";
import { OfflineQueue } from "../src/queue.js";

describe("OfflineQueue", () => {
  it("enqueues items", () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "report_outcome", method: "POST", url: "https://api/outcomes", headers: {}, body: "{}" });
    expect(q.size).toBe(1);
  });

  it("respects maxSize by dropping oldest", () => {
    const q = new OfflineQueue({ maxSize: 2 });
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });
    q.enqueue({ tool: "b", method: "POST", url: "u2", headers: {}, body: "2" });
    q.enqueue({ tool: "c", method: "POST", url: "u3", headers: {}, body: "3" });
    expect(q.size).toBe(2);
    const items = q.peek();
    expect(items[0].tool).toBe("b");
    expect(items[1].tool).toBe("c");
  });

  it("peek returns a copy of the queue", () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });
    const items = q.peek();
    expect(items).toHaveLength(1);
    expect(items[0].attempts).toBe(0);
    expect(items[0].queuedAt).toBeGreaterThan(0);
  });

  it("clears the queue", () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });
    q.clear();
    expect(q.size).toBe(0);
  });

  it("drains successfully sent items", async () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });
    q.enqueue({ tool: "b", method: "POST", url: "u2", headers: {}, body: "2" });

    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    })) as unknown as typeof globalThis.fetch;

    const result = await q.drain(mockFetch);
    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(q.size).toBe(0);
  });

  it("keeps failed items in queue", async () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });

    const mockFetch = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as unknown as typeof globalThis.fetch;

    const result = await q.drain(mockFetch);
    expect(result.failed).toBe(1);
    expect(q.size).toBe(1);
  });

  it("discards items exceeding maxAttempts", async () => {
    const q = new OfflineQueue({ maxAttempts: 2 });
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });

    const failFetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof globalThis.fetch;

    // Drain 3 times — after 2 failures, 3rd drain should discard
    await q.drain(failFetch);
    expect(q.size).toBe(1); // attempt 1, still under max
    await q.drain(failFetch);
    expect(q.size).toBe(1); // attempt 2, at max
    await q.drain(failFetch);
    expect(q.size).toBe(0); // attempt 3, exceeds max → discarded
  });

  it("removes items on 4xx client error (non-retryable)", async () => {
    const q = new OfflineQueue();
    q.enqueue({ tool: "a", method: "POST", url: "u1", headers: {}, body: "1" });

    const mockFetch = (async () => ({
      ok: false,
      status: 400,
      json: async () => ({}),
    })) as unknown as typeof globalThis.fetch;

    const result = await q.drain(mockFetch);
    expect(result.sent).toBe(1); // 400 is treated as "sent" (non-retryable)
    expect(q.size).toBe(0);
  });
});
