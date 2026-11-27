import { describe, it, expect } from "vitest";
import { fetchWithRetry } from "../src/retry.js";

function mockFetchSequence(responses: Array<{ status: number; body?: unknown } | "network-error" | "timeout">): {
  fetch: typeof globalThis.fetch;
  callCount: () => number;
} {
  let calls = 0;
  const fetch = (async () => {
    const response = responses[calls] ?? responses[responses.length - 1];
    calls++;

    if (response === "network-error") throw new Error("Network unreachable");
    if (response === "timeout") throw new DOMException("Aborted", "AbortError");

    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body ?? {},
      text: async () => JSON.stringify(response.body ?? {}),
    };
  }) as unknown as typeof globalThis.fetch;

  return { fetch, callCount: () => calls };
}

describe("fetchWithRetry", () => {
  it("returns immediately on success", async () => {
    const { fetch, callCount } = mockFetchSequence([{ status: 200, body: { ok: true } }]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 3, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(200);
    expect(callCount()).toBe(1);
  });

  it("retries on 500 then succeeds", async () => {
    const { fetch, callCount } = mockFetchSequence([
      { status: 500 },
      { status: 200, body: { ok: true } },
    ]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 2, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(200);
    expect(callCount()).toBe(2);
  });

  it("retries on 429 Too Many Requests", async () => {
    const { fetch, callCount } = mockFetchSequence([
      { status: 429 },
      { status: 200 },
    ]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 2, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(200);
    expect(callCount()).toBe(2);
  });

  it("does NOT retry on 4xx (except 429)", async () => {
    const { fetch, callCount } = mockFetchSequence([{ status: 404 }]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 3, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(404);
    expect(callCount()).toBe(1);
  });

  it("retries on network error then succeeds", async () => {
    const { fetch, callCount } = mockFetchSequence([
      "network-error",
      { status: 200, body: { recovered: true } },
    ]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 2, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(200);
    expect(callCount()).toBe(2);
  });

  it("throws after exhausting retries on network errors", async () => {
    const { fetch } = mockFetchSequence(["network-error", "network-error", "network-error"]);
    await expect(
      fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 2, baseDelayMs: 1, timeoutMs: 5000 }, fetch),
    ).rejects.toThrow("Network unreachable");
  });

  it("returns last response after exhausting retries on 500", async () => {
    const { fetch, callCount } = mockFetchSequence([
      { status: 503 },
      { status: 503 },
      { status: 503 },
    ]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 2, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(503);
    expect(callCount()).toBe(3);
  });

  it("returns 401 without retry", async () => {
    const { fetch, callCount } = mockFetchSequence([{ status: 401 }]);
    const res = await fetchWithRetry("https://api.test/x", { method: "GET" }, { maxRetries: 3, baseDelayMs: 1, timeoutMs: 5000 }, fetch);
    expect(res.status).toBe(401);
    expect(callCount()).toBe(1);
  });
});
