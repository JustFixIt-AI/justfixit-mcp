/**
 * Tests for justfixit_get_system_health tool handler.
 */

import { describe, it, expect } from "vitest";
import { handleHealth } from "../../src/tools/health.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  mockFetchWithRecorder,
  healthApiResponse,
} from "../helpers.js";

describe("justfixit_get_system_health", () => {
  it("returns health score and metrics", async () => {
    const result = await handleHealth(
      {},
      testConfig(),
      testRateLimiter(),
      mockFetch(200, healthApiResponse),
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data.health_score).toBe(85);
    expect(data.metrics.cpu_usage).toBe(45);
  });

  it("passes specific metrics to API", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, healthApiResponse);

    await handleHealth(
      { metrics: ["cpu_usage", "memory_usage"] },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    // Repair API mounts /health at root, not /api/v1/health.
    // (RC audit 2026-05-28-mcp-server.md, P0.)
    expect(url).toContain("/health?");
    expect(url).not.toContain("/api/v1/health");
    expect(url).toContain("metrics=cpu_usage%2Cmemory_usage");
  });

  it("calls API without query params when no metrics specified", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, healthApiResponse);

    await handleHealth({}, testConfig(), testRateLimiter(), recorder.fetch);

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toMatch(/\/health$/);
    expect(url).not.toContain("/api/v1/health");
  });

  // ── Errors ───────────────────────────────────────────────────

  it("handles auth failure", async () => {
    const result = await handleHealth(
      {},
      testConfig({ apiKey: "" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("handles 401 from API", async () => {
    const result = await handleHealth({}, testConfig(), testRateLimiter(), mockFetch(401, {}));
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("Authentication failed");
  });

  it("handles network error", async () => {
    const result = await handleHealth(
      {},
      testConfig(),
      testRateLimiter(),
      mockFetchNetworkError("ECONNREFUSED"),
    );
    expect(result.isError).toBe(true);
  });

  it("handles timeout", async () => {
    const result = await handleHealth(
      {},
      testConfig(),
      testRateLimiter(),
      mockFetchTimeout(),
    );
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("timed out");
  });

  it("handles 500 from API", async () => {
    const result = await handleHealth({}, testConfig(), testRateLimiter(), mockFetch(500, {}));
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("500");
  });
});
