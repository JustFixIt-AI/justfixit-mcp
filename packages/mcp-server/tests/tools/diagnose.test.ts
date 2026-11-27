/**
 * Tests for justfixit_diagnose tool handler.
 */

import { describe, it, expect } from "vitest";
import { handleDiagnose } from "../../src/tools/diagnose.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  mockFetchWithRecorder,
  validSystemState,
  diagnoseApiResponse,
} from "../helpers.js";

describe("justfixit_diagnose", () => {
  // ── Successful call ──────────────────────────────────────────

  it("returns diagnosis when given valid system state", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, diagnoseApiResponse),
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data.problems).toHaveLength(1);
    expect(data.problems[0].id).toBe("prob_001");
    expect(data.confidence).toBe(0.92);
  });

  it("calls correct API endpoint with POST method", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, diagnoseApiResponse);

    await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toContain("/api/v1/diagnose");
    expect(recorder.calls[0].init.method).toBe("POST");
    const body = JSON.parse(recorder.calls[0].init.body as string);
    expect(body.system_state).toBeDefined();
    expect(body.system_state.os.platform).toBe("windows");
  });

  // ── Input validation ─────────────────────────────────────────

  it("rejects missing system_state", async () => {
    const result = await handleDiagnose({}, testConfig(), testRateLimiter(), mockFetch(200, {}));

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toBe("Invalid input");
  });

  it("rejects invalid OS platform", async () => {
    const bad = { system_state: { ...validSystemState, os: { ...validSystemState.os, platform: "beos" } } };
    const result = await handleDiagnose(bad, testConfig(), testRateLimiter(), mockFetch(200, {}));

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toBe("Invalid input");
  });

  // ── Auth errors ──────────────────────────────────────────────

  it("rejects missing API key", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig({ apiKey: "" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("API key");
  });

  it("rejects invalid API key format", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig({ apiKey: "bad_key" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("jfx_");
  });

  it("handles 401 from API", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      mockFetch(401, { error: "Unauthorized" }),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("Authentication failed");
  });

  // ── Rate limiting ────────────────────────────────────────────

  it("rejects when rate-limited", async () => {
    const limiter = testRateLimiter(1);
    const config = testConfig();
    limiter.check(config.apiKey); // use up the single allowed request

    const result = await handleDiagnose(
      { system_state: validSystemState },
      config,
      limiter,
      mockFetch(200, diagnoseApiResponse),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("Rate limit");
  });

  // ── Network errors ───────────────────────────────────────────

  it("handles network failure", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      mockFetchNetworkError("ECONNREFUSED"),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("Network error");
    expect(data.error).toContain("ECONNREFUSED");
  });

  it("handles timeout", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      mockFetchTimeout(),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("timed out");
  });

  // ── API error status codes ───────────────────────────────────

  it("handles 500 from API", async () => {
    const result = await handleDiagnose(
      { system_state: validSystemState },
      testConfig(),
      testRateLimiter(),
      mockFetch(500, { error: "Internal Server Error" }),
    );

    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("500");
  });
});
