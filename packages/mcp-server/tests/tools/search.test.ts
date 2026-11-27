/**
 * Tests for justfixit_search tool handler.
 */

import { describe, it, expect } from "vitest";
import { handleSearch } from "../../src/tools/search.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  mockFetchWithRecorder,
  searchApiResponse,
} from "../helpers.js";

describe("justfixit_search", () => {
  it("returns search results", async () => {
    const result = await handleSearch(
      { query: "chrome crash" },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, searchApiResponse),
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data.packages).toHaveLength(1);
    expect(data.total).toBe(1);
    expect(data.packages[0].package_id).toBe("pkg_chrome_fix_001");
  });

  it("passes query parameters to API", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, searchApiResponse);

    await handleSearch(
      { query: "chrome crash", platform: "windows", tier: "vendor", min_score: 0.5, limit: 5 },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toContain("/api/v1/search?");
    expect(url).toContain("q=chrome+crash");
    expect(url).toContain("platform=windows");
    expect(url).toContain("tier=vendor");
    expect(url).toContain("min_score=0.5");
    expect(url).toContain("limit=5");
  });

  // ── Validation ───────────────────────────────────────────────

  it("rejects empty query", async () => {
    const result = await handleSearch({ query: "" }, testConfig(), testRateLimiter(), mockFetch(200, {}));
    expect(result.isError).toBe(true);
  });

  it("rejects missing query", async () => {
    const result = await handleSearch({}, testConfig(), testRateLimiter(), mockFetch(200, {}));
    expect(result.isError).toBe(true);
  });

  it("rejects min_score > 1", async () => {
    const result = await handleSearch(
      { query: "test", min_score: 1.5 },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("rejects limit > 100", async () => {
    const result = await handleSearch(
      { query: "test", limit: 200 },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  // ── Errors ───────────────────────────────────────────────────

  it("handles auth failure", async () => {
    const result = await handleSearch(
      { query: "test" },
      testConfig({ apiKey: "" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("handles network error", async () => {
    const result = await handleSearch(
      { query: "test" },
      testConfig(),
      testRateLimiter(),
      mockFetchNetworkError("ECONNREFUSED"),
    );
    expect(result.isError).toBe(true);
  });

  it("handles timeout", async () => {
    const result = await handleSearch(
      { query: "test" },
      testConfig(),
      testRateLimiter(),
      mockFetchTimeout(),
    );
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("timed out");
  });
});
