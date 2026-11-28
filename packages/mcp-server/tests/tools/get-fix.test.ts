/**
 * Tests for justfixit_get_fix tool handler.
 */

import { describe, it, expect } from "vitest";
import { handleGetFix } from "../../src/tools/get-fix.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  mockFetchWithRecorder,
  getFixApiResponse,
} from "../helpers.js";

describe("justfixit_get_fix", () => {
  it("returns fix for valid problem_id", async () => {
    const result = await handleGetFix(
      { problem_id: "prob_001" },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, getFixApiResponse),
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data.jfx_package.package_id).toBe("pkg_chrome_fix_001");
    expect(data.risk_score).toBe(0.15);
    expect(data.success_rate).toBe(0.94);
  });

  it("uses GET method and correct API path", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, getFixApiResponse);

    await handleGetFix(
      { problem_id: "prob_001" },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toContain("/api/v1/fix/prob_001");
    expect(url).toContain("agent_id=local-agent");
    expect(recorder.calls[0].init.method).toBe("GET");
    expect(recorder.calls[0].init.body).toBeUndefined();
  });

  it("passes cloud-agent agent_id in cloud mode to match execute_fix", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, getFixApiResponse);

    await handleGetFix(
      { problem_id: "prob_001" },
      testConfig({ mode: "cloud" }),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls[0].url).toContain("agent_id=cloud-agent");
  });

  it("passes tier_preference and platform as query params", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, getFixApiResponse);

    await handleGetFix(
      {
        problem_id: "prob_001",
        tier_preference: "vendor_only",
        system_profile: { platform: "windows", arch: "x64" },
      },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toContain("/api/v1/fix/prob_001");
    expect(url).toContain("platform=windows");
    expect(url).toContain("tier=vendor_only");
  });

  it("passes tier_preference and system_profile", async () => {
    const result = await handleGetFix(
      {
        problem_id: "prob_001",
        tier_preference: "vendor_only",
        system_profile: { platform: "windows", arch: "x64" },
      },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, getFixApiResponse),
    );

    expect(result.isError).toBeUndefined();
  });

  it("rejects empty problem_id", async () => {
    const result = await handleGetFix(
      { problem_id: "" },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toBe("Invalid input");
  });

  it("rejects missing problem_id", async () => {
    const result = await handleGetFix({}, testConfig(), testRateLimiter(), mockFetch(200, {}));

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toBe("Invalid input");
  });

  it("handles 404 (no fix found)", async () => {
    const result = await handleGetFix(
      { problem_id: "prob_unknown" },
      testConfig(),
      testRateLimiter(),
      mockFetch(404, {}),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("No fix found");
  });

  it("handles auth failure", async () => {
    const result = await handleGetFix(
      { problem_id: "prob_001" },
      testConfig({ apiKey: "" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );

    expect(result.isError).toBe(true);
  });

  it("handles network error", async () => {
    const result = await handleGetFix(
      { problem_id: "prob_001" },
      testConfig(),
      testRateLimiter(),
      mockFetchNetworkError("ECONNREFUSED"),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("Network error");
  });

  it("handles timeout", async () => {
    const result = await handleGetFix(
      { problem_id: "prob_001" },
      testConfig(),
      testRateLimiter(),
      mockFetchTimeout(),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("timed out");
  });
});
