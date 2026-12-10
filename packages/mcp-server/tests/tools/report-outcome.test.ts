/**
 * Tests for justfixit_report_outcome tool handler.
 */

import { describe, it, expect } from "vitest";
import { handleReportOutcome } from "../../src/tools/report-outcome.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  mockFetchWithRecorder,
  reportOutcomeApiResponse,
} from "../helpers.js";

describe("justfixit_report_outcome", () => {
  const validInput = {
    fix_id: "fix_001",
    execution_id: "exec_real_001",
    outcome: "success" as const,
    health_delta: 15,
    execution_time_seconds: 45,
  };

  it("reports outcome successfully", async () => {
    const result = await handleReportOutcome(
      validInput,
      testConfig(),
      testRateLimiter(),
      mockFetch(200, reportOutcomeApiResponse),
    );

    expect(result.isError).toBeUndefined();
    const data = JSON.parse(result.content[0].text);
    expect(data.acknowledged).toBe(true);
  });

  it("calls correct API endpoint with full payload", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, reportOutcomeApiResponse);

    await handleReportOutcome(
      { ...validInput, execution_id: "exec_abc", problem_id: "prob_001" },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(recorder.calls).toHaveLength(1);
    const url = recorder.calls[0].url;
    expect(url).toContain("/api/v1/outcome");
    expect(recorder.calls[0].init.method).toBe("POST");
    const body = JSON.parse(recorder.calls[0].init.body as string);
    expect(body.fix_id).toBe("fix_001");
    expect(body.execution_id).toBe("exec_abc");
    expect(body.problem_id).toBe("prob_001");
    expect(body.outcome).toBe("success");
    expect(body.health_delta).toBe(15);
    expect(body.execution_time_seconds).toBe(45);
  });

  it("omits optional problem_id and execution_time_seconds instead of fabricating values (justfixit-mcp#11)", async () => {
    const recorder = mockFetchWithRecorder();
    recorder.setResponse(200, reportOutcomeApiResponse);

    const result = await handleReportOutcome(
      {
        fix_id: "fix_001",
        execution_id: "exec_real_001",
        outcome: "success",
        health_delta: 15,
      },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(result.isError).toBeUndefined();
    const body = JSON.parse(recorder.calls[0].init.body as string);
    expect(body).toEqual({
      execution_id: "exec_real_001",
      fix_id: "fix_001",
      outcome: "success",
      health_delta: 15,
    });
    expect("problem_id" in body).toBe(false);
    expect("execution_time_seconds" in body).toBe(false);
  });

  it("rejects missing execution_id fail-closed instead of inventing synthetic exec_<fix_id>", async () => {
    const recorder = mockFetchWithRecorder();
    const result = await handleReportOutcome(
      {
        fix_id: "fix_001",
        outcome: "success",
        health_delta: 15,
      },
      testConfig(),
      testRateLimiter(),
      recorder.fetch,
    );

    expect(result.isError).toBe(true);
    expect(recorder.calls).toHaveLength(0);
  });

  it("works without execution_time_seconds", async () => {
    const { execution_time_seconds: _omitted, ...input } = validInput;
    const result = await handleReportOutcome(
      input,
      testConfig(),
      testRateLimiter(),
      mockFetch(200, reportOutcomeApiResponse),
    );

    expect(result.isError).toBeUndefined();
  });

  it("accepts all outcome types", async () => {
    for (const outcome of ["success", "failure", "partial", "rollback"] as const) {
      const result = await handleReportOutcome(
        { ...validInput, outcome },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, reportOutcomeApiResponse),
      );
      expect(result.isError).toBeUndefined();
    }
  });

  // ── Validation ───────────────────────────────────────────────

  it("rejects missing fix_id", async () => {
    const result = await handleReportOutcome(
      { execution_id: "exec_real_001", outcome: "success", health_delta: 10 },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("rejects invalid outcome value", async () => {
    const result = await handleReportOutcome(
      { ...validInput, outcome: "unknown" },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("rejects missing health_delta", async () => {
    const result = await handleReportOutcome(
      { fix_id: "fix_001", execution_id: "exec_real_001", outcome: "success" },
      testConfig(),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  // ── Errors ───────────────────────────────────────────────────

  it("handles auth failure", async () => {
    const result = await handleReportOutcome(
      validInput,
      testConfig({ apiKey: "" }),
      testRateLimiter(),
      mockFetch(200, {}),
    );
    expect(result.isError).toBe(true);
  });

  it("handles network error", async () => {
    const result = await handleReportOutcome(
      validInput,
      testConfig(),
      testRateLimiter(),
      mockFetchNetworkError("ECONNREFUSED"),
    );
    expect(result.isError).toBe(true);
  });

  it("handles timeout", async () => {
    const result = await handleReportOutcome(
      validInput,
      testConfig(),
      testRateLimiter(),
      mockFetchTimeout(),
    );
    expect(result.isError).toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.error).toContain("timed out");
  });
});
