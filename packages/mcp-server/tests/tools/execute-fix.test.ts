/**
 * Tests for justfixit_execute_fix tool handler.
 *
 * Verifies fail-closed consent enforcement and at-most-once dispatch:
 * 1. MCP elicitation accepted (confirm_execution === true) -> executes
 * 2. MCP elicitation declined / cancelled / unchecked -> rejected, zero API calls
 * 3. MCP elicitation unavailable (undefined) even with user_confirmed: true -> rejected fail-closed
 * 4. MCP elicitation throws even with user_confirmed: true -> rejected fail-closed
 * 5. Input validation, auth, rate limiting, network/timeout, confirmation_token forwarding
 * 6. Never retries POST /api/v1/fix/execute, attaches Idempotency-Key, and reports ambiguous outcomes
 */

import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, it, expect, vi } from "vitest";
import {
  handleExecuteFix,
  buildExecuteFixElicitationRequest,
  executeFixToolDefinition,
  proposeFixOverLocalAgentIpc,
  type ElicitConsentFn,
} from "../../src/tools/execute-fix.js";
import { loadConfig } from "../../src/config.js";
import {
  testConfig,
  testRateLimiter,
  mockFetch,
  mockFetchNetworkError,
  mockFetchTimeout,
  executeApiResponse,
} from "../helpers.js";

// ─── Mock elicitation helpers ───────────────────────────────────

function mockElicitAccept(): ElicitConsentFn {
  return async () => ({
    action: "accept" as const,
    content: { confirm_execution: true },
  });
}

function mockElicitAcceptUnchecked(): ElicitConsentFn {
  return async () => ({
    action: "accept" as const,
    content: { confirm_execution: false },
  });
}

function mockElicitDecline(): ElicitConsentFn {
  return async () => ({
    action: "decline" as const,
  });
}

function mockElicitCancel(): ElicitConsentFn {
  return async () => ({
    action: "cancel" as const,
  });
}

function mockElicitError(message: string): ElicitConsentFn {
  return async () => {
    throw new Error(message);
  };
}

// ─── Tests ──────────────────────────────────────────────────────

describe("justfixit_execute_fix", () => {
  const baseInput = {
    package_id: "pkg_chrome_fix_001",
    package_version: "1.0.0",
  };

  // ── MCP Elicitation: fail-closed consent enforcement ───────────

  describe("MCP elicitation consent (fail-closed, #90)", () => {
    it("executes when user approves via elicitation", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, executeApiResponse),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.execution_id).toBe("exec_001");
      expect(data.status).toBe("completed");
    });

    it("rejects when user accepts dialog but does not check confirm box", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAcceptUnchecked(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("did not confirm");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects when user declines", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitDecline(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("declined");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects when user cancels", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitCancel(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("cancelled");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails closed when elicitation throws even if caller asserts user_confirmed: true", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        { ...baseInput, user_confirmed: true },
        testConfig(),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitError("Client does not support elicitation"),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("elicitation failed");
      expect(data.error).toContain("out-of-band human approval");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails closed when elicitation throws and user_confirmed is omitted", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitError("Client does not support elicitation"),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("consent could not be obtained");
      expect(data.error).toContain("out-of-band human approval");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails closed when elicit function is absent even if caller asserts user_confirmed: true", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const result = await handleExecuteFix(
        { ...baseInput, user_confirmed: true },
        testConfig(),
        testRateLimiter(),
        fetchSpy,
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("elicitation is unavailable");
      expect(data.error).toContain("out-of-band human approval");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("fails closed when elicit function is absent and user_confirmed is false or missing", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      for (const payload of [{ ...baseInput, user_confirmed: false }, baseInput]) {
        const result = await handleExecuteFix(
          payload,
          testConfig(),
          testRateLimiter(),
          fetchSpy,
        );
        expect(result.isError).toBe(true);
        const data = JSON.parse(result.content[0].text);
        expect(data.error).toContain("out-of-band human approval");
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  // ── Input validation ──────────────────────────────────────────

  describe("input validation", () => {
    it("rejects missing package_id", async () => {
      const result = await handleExecuteFix(
        { package_version: "1.0.0" },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
    });

    it("rejects missing package_version", async () => {
      const result = await handleExecuteFix(
        { package_id: "pkg_001" },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
    });

    it("rejects empty package_id", async () => {
      const result = await handleExecuteFix(
        { package_id: "", package_version: "1.0.0" },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
    });
  });

  // ── Auth and rate limiting ────────────────────────────────────

  describe("auth and rate limiting", () => {
    it("rejects with invalid API key", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig({ apiKey: "" }),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
    });

    it("handles 401 from API", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(401, {}),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("Authentication failed");
    });
  });

  // ── Network errors ────────────────────────────────────────────

  describe("network errors", () => {
    it("handles network error", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetchNetworkError("ECONNREFUSED"),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
    });

    it("handles timeout", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetchTimeout(),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("timed out");
    });
  });

  // ── Consent method in API payload ─────────────────────────────

  describe("consent tracking", () => {
    it("sends consent_method=elicitation to API when elicitation used", async () => {
      let capturedBody: Record<string, unknown> | null = null;
      let capturedUrl = "";
      const recordingFetch = (async (url: unknown, init: { body: string }) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(init.body) as Record<string, unknown>;
        return {
          ok: true,
          status: 200,
          json: async () => executeApiResponse,
          text: async () => JSON.stringify(executeApiResponse),
        };
      }) as unknown as typeof globalThis.fetch;

      await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        recordingFetch,
        undefined,
        mockElicitAccept(),
      );

      expect(capturedUrl).toContain("/api/v1/fix/execute");
      expect(capturedBody?.consent_method).toBe("elicitation");
      expect(capturedBody?.consent_timestamp).toBeDefined();
      expect(capturedBody?.package_id).toBe("pkg_chrome_fix_001");
      expect(capturedBody?.version).toBe("1.0.0");
      expect(capturedBody?.user_confirmed).toBe(true);
      expect(capturedBody?.agent_id).toBeDefined();
    });

    it("forwards confirmation_token to API and redacts it from audit logs (#206)", async () => {
      const { AuditLog } = await import("../../src/audit.js");
      const audit = new AuditLog();
      let capturedBody: Record<string, unknown> | null = null;
      const recordingFetch = (async (_url: unknown, init: { body: string }) => {
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => executeApiResponse,
          text: async () => JSON.stringify(executeApiResponse),
        };
      }) as unknown as typeof globalThis.fetch;

      const result = await handleExecuteFix(
        { ...baseInput, confirmation_token: "test-token-0001" },
        testConfig({ mode: "local" }),
        testRateLimiter(),
        recordingFetch,
        audit,
        mockElicitAccept(),
      );

      expect(result.isError).toBeUndefined();
      expect(capturedBody).not.toBeNull();
      expect(capturedBody?.confirmation_token).toBe("test-token-0001");
      expect(capturedBody?.agent_id).toBe("local-agent");
      const entries = audit.entries();
      expect(entries).toHaveLength(1);
      expect(entries[0].input.confirmation_token).toBe("[redacted]");
    });

    it("rejects malformed confirmation_token containing injection characters", async () => {
      const result = await handleExecuteFix(
        { ...baseInput, confirmation_token: "bad\r\ntoken" },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, executeApiResponse),
        undefined,
        mockElicitAccept(),
      );
      expect(result.isError).toBe(true);
    });
  });

  // ── Honest consent dialog copy (`justfixit-mcp#11`) ───────────

  describe("honest consent dialog and tool description (justfixit-mcp#11)", () => {
    it("states only what the MCP server guarantees and attributes local protections to downstream components", () => {
      const prompt = buildExecuteFixElicitationRequest(baseInput, "http://127.0.0.1:8080");
      expect(prompt.message).toContain("pkg_chrome_fix_001 v1.0.0");
      expect(prompt.message).toContain("http://127.0.0.1:8080");
      expect(prompt.message).toContain("POST /api/v1/fix/execute");
      expect(prompt.message).toContain("does not execute repairs locally");
      expect(prompt.message).toContain("justfixit-agent");
      expect(prompt.message).not.toContain("A system snapshot will be created");
      expect(prompt.message).not.toContain("The fix package signature will be verified");
      expect(prompt.message).not.toContain("System health will be monitored throughout");
      expect(prompt.requestedSchema.properties.confirm_execution.description).not.toContain(
        "A snapshot will be created",
      );
      expect(executeFixToolDefinition.description).toContain("does not verify JFX signatures");
    });
  });

  // ── HTTP transport consent separation ─────────────────────────

  describe("Streamable HTTP transport consent separation (#114)", () => {
    it("refuses in-band MCP elicitation over HTTP transport even when elicitConsent would accept or consentOptions attempts stdio downgrade", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();
      const elicitSpy = vi.fn<ElicitConsentFn>(mockElicitAccept());

      for (const opts of [undefined, { transport: "stdio" as const }]) {
        const result = await handleExecuteFix(
          { ...baseInput, user_confirmed: true },
          testConfig({ transport: "http" }),
          testRateLimiter(),
          fetchSpy,
          undefined,
          elicitSpy,
          opts,
        );

        expect(result.isError).toBe(true);
        const data = JSON.parse(result.content[0].text);
        expect(data.error).toContain("Streamable HTTP");
        expect(data.error).toContain("out-of-band human approval");
      }
      expect(elicitSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects HTTP execution when out-of-band verifier denies or throws", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>();

      const denied = await handleExecuteFix(
        baseInput,
        testConfig({ transport: "http" }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
        {
          transport: "http",
          verifyOutOfBandApproval: async () => ({
            approved: false,
            reason: "Operator did not approve request",
          }),
        },
      );
      expect(denied.isError).toBe(true);
      expect(JSON.parse(denied.content[0].text).error).toContain("Operator did not approve");

      const failed = await handleExecuteFix(
        baseInput,
        testConfig({ transport: "http" }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
        {
          transport: "http",
          verifyOutOfBandApproval: async () => {
            throw new Error("verifier offline");
          },
        },
      );
      expect(failed.isError).toBe(true);
      expect(JSON.parse(failed.content[0].text).error).toContain("out-of-band human approval verification failed");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("forwards HTTP execution with consent_method=out_of_band only when server verifier approves", async () => {
      let capturedBody: Record<string, unknown> | null = null;
      const recordingFetch = (async (_url: unknown, init: { body: string }) => {
        capturedBody = JSON.parse(init.body) as Record<string, unknown>;
        return {
          ok: true,
          status: 200,
          json: async () => executeApiResponse,
          text: async () => JSON.stringify(executeApiResponse),
        };
      }) as unknown as typeof globalThis.fetch;

      const result = await handleExecuteFix(
        { ...baseInput, confirmation_token: "oob-tok-123" },
        testConfig({ transport: "http" }),
        testRateLimiter(),
        recordingFetch,
        undefined,
        undefined,
        {
          transport: "http",
          verifyOutOfBandApproval: async (params) => ({
            approved: params.confirmation_token === "oob-tok-123",
          }),
        },
      );

      expect(result.isError).toBeUndefined();
      expect(capturedBody?.consent_method).toBe("out_of_band");
      expect(capturedBody?.confirmation_token).toBe("oob-tok-123");
    });
  });

  // ── At-most-once dispatch & Idempotency-Key (`justfixit-mcp#12`) ──

  describe("at-most-once non-retry dispatch and Idempotency-Key (justfixit-mcp#12)", () => {
    it("sends exactly 1 POST /api/v1/fix/execute call with Idempotency-Key on 503 even when maxRetries > 0", async () => {
      const capturedHeaders: Array<Record<string, string>> = [];
      const fetchSpy = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "service unavailable" }),
          text: async () => "service unavailable",
        } as unknown as Response;
      });

      const result = await handleExecuteFix(
        baseInput,
        testConfig({ maxRetries: 3, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(capturedHeaders).toHaveLength(1);
      expect(capturedHeaders[0]["Idempotency-Key"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("503");
    });

    it("derives a deterministic SHA-256 hex Idempotency-Key from confirmation_token (never leaking raw token) and never retries on 429", async () => {
      const capturedHeaders: Array<Record<string, string>> = [];
      const fetchSpy = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
        capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: "rate limited" }),
          text: async () => "rate limited",
        } as unknown as Response;
      });

      const rawToken = "confirm-tok-idempotent-1";
      const expectedDigest = createHash("sha256").update(rawToken).digest("hex");

      const first = await handleExecuteFix(
        { ...baseInput, confirmation_token: rawToken },
        testConfig({ maxRetries: 4, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );
      const second = await handleExecuteFix(
        { ...baseInput, confirmation_token: rawToken },
        testConfig({ maxRetries: 4, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );

      expect(first.isError).toBe(true);
      expect(second.isError).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(capturedHeaders[0]["Idempotency-Key"]).toBe(expectedDigest);
      expect(capturedHeaders[1]["Idempotency-Key"]).toBe(expectedDigest);
      expect(capturedHeaders[0]["Idempotency-Key"]).toMatch(/^[0-9a-f]{64}$/);
      expect(capturedHeaders[0]["Idempotency-Key"]).not.toContain(rawToken);
    });

    it.each([502, 504])("flags HTTP %i gateway response as ambiguous/unknown outcome with zero retries", async (status) => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>(async () => ({
        ok: false,
        status,
        json: async () => ({ error: "gateway error" }),
        text: async () => "gateway error",
      } as unknown as Response));

      const result = await handleExecuteFix(
        baseInput,
        testConfig({ maxRetries: 3, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const data = JSON.parse(result.content[0].text);
      expect(data.status).toBe("unknown");
      expect(data.outcome_ambiguous).toBe(true);
      expect(data.error).toContain(String(status));
      expect(data.error.toLowerCase()).toContain("check fix status before retrying");
    });

    it.each(["AbortError", "TimeoutError"])("sends exactly 1 call and reports ambiguous/unknown outcome on %s timeout", async (errName) => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>(async () => {
        throw new DOMException("The operation timed out.", errName);
      });

      const result = await handleExecuteFix(
        baseInput,
        testConfig({ maxRetries: 3, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const data = JSON.parse(result.content[0].text);
      expect(data.status).toBe("unknown");
      expect(data.outcome_ambiguous).toBe(true);
      expect(data.error.toLowerCase()).toContain("timed out");
      expect(data.error.toLowerCase()).toContain("check fix status before retrying");
    });

    it("sends exactly 1 call and reports ambiguous/unknown outcome on network error after dispatch", async () => {
      const fetchSpy = vi.fn<typeof globalThis.fetch>(async () => {
        throw new Error("ECONNRESET");
      });

      const result = await handleExecuteFix(
        baseInput,
        testConfig({ maxRetries: 3, retryBaseDelayMs: 1 }),
        testRateLimiter(),
        fetchSpy,
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const data = JSON.parse(result.content[0].text);
      expect(data.status).toBe("unknown");
      expect(data.outcome_ambiguous).toBe(true);
      expect(data.error).toContain("ECONNRESET");
      expect(data.error.toLowerCase()).toContain("check fix status before retrying");
    });
  });

  // ── Honest pull-only dispatch & optional local agent IPC proposal ──

  describe("honest pull-only dispatch status & optional local agent IPC proposal", () => {
    it("returns dispatch_status=approved_awaiting_local_execution and executed_locally=false by default", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, { execution_id: "exec_pull_1", approved: true, risk_score: 0.1 }),
        undefined,
        mockElicitAccept(),
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.execution_id).toBe("exec_pull_1");
      expect(data.approved).toBe(true);
      expect(data.dispatch_status).toBe("approved_awaiting_local_execution");
      expect(data.executed_locally).toBe(false);
      expect(data.local_consent_required).toBe(true);
      expect(data.local_ipc_proposal).toBeUndefined();
    });

    it("returns dispatch_status=rejected_by_consensus when Repair API returns approved=false", async () => {
      const proposeSpy = vi.fn();
      const result = await handleExecuteFix(
        baseInput,
        testConfig({ localAgentIpc: true }),
        testRateLimiter(),
        mockFetch(200, { execution_id: "exec_pull_2", approved: false, risk_score: 0.9 }),
        undefined,
        mockElicitAccept(),
        { proposeLocalAgentFix: proposeSpy },
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.approved).toBe(false);
      expect(data.dispatch_status).toBe("rejected_by_consensus");
      expect(data.executed_locally).toBe(false);
      expect(data.local_consent_required).toBe(false);
      expect(proposeSpy).not.toHaveBeenCalled();
    });

    it("fails closed with dispatch_status=rejected_by_consensus when approved is missing, null, or non-boolean", async () => {
      const proposeSpy = vi.fn();
      for (const payload of [
        { execution_id: "exec_missing" },
        { execution_id: "exec_null", approved: null },
        { execution_id: "exec_str", approved: "true" },
      ]) {
        const result = await handleExecuteFix(
          baseInput,
          testConfig({ localAgentIpc: true }),
          testRateLimiter(),
          mockFetch(200, payload),
          undefined,
          mockElicitAccept(),
          { proposeLocalAgentFix: proposeSpy },
        );
        expect(result.isError).toBeUndefined();
        const data = JSON.parse(result.content[0].text);
        expect(data.dispatch_status).toBe("rejected_by_consensus");
        expect(data.executed_locally).toBe(false);
        expect(data.local_consent_required).toBe(false);
      }
      expect(proposeSpy).not.toHaveBeenCalled();
    });

    it("rejects relative or traversal JUSTFIXIT_LOCAL_AGENT_SOCKET values fail-closed", () => {
      expect(() =>
        loadConfig({
          JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
          JUSTFIXIT_API_KEY: testConfig().apiKey,
          JUSTFIXIT_LOCAL_AGENT_SOCKET: "../relative/agent.sock",
        }),
      ).toThrow(/JUSTFIXIT_LOCAL_AGENT_SOCKET/);
      expect(() =>
        loadConfig({
          JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
          JUSTFIXIT_API_KEY: testConfig().apiKey,
          JUSTFIXIT_LOCAL_AGENT_SOCKET: "/tmp/../escape/agent.sock",
        }),
      ).toThrow(/JUSTFIXIT_LOCAL_AGENT_SOCKET/);
    });

    it("parses JUSTFIXIT_LOCAL_AGENT_IPC and proposes via hook when enabled without executing locally", async () => {
      const loaded = loadConfig({
        JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
        JUSTFIXIT_API_KEY: testConfig().apiKey,
        JUSTFIXIT_LOCAL_AGENT_IPC: "true",
      });
      expect(loaded.localAgentIpc).toBe(true);

      const proposeSpy = vi.fn(async () => ({
        proposed: true,
        actionable: true,
        source: "jfx_package",
        fix_package_id: "pkg_chrome_fix_001",
      }));

      const result = await handleExecuteFix(
        { ...baseInput, problem_id: "prob_chrome_01" },
        loaded,
        testRateLimiter(),
        mockFetch(200, { execution_id: "exec_pull_3", approved: true }),
        undefined,
        mockElicitAccept(),
        { proposeLocalAgentFix: proposeSpy },
      );

      expect(result.isError).toBeUndefined();
      expect(proposeSpy).toHaveBeenCalledWith({
        package_id: "pkg_chrome_fix_001",
        package_version: "1.0.0",
        problem_id: "prob_chrome_01",
      });
      const data = JSON.parse(result.content[0].text);
      expect(data.dispatch_status).toBe("proposed_to_local_agent");
      expect(data.executed_locally).toBe(false);
      expect(data.local_consent_required).toBe(true);
      expect(data.local_ipc_proposal).toEqual({
        proposed: true,
        actionable: true,
        source: "jfx_package",
        fix_package_id: "pkg_chrome_fix_001",
      });
    });

    it("falls back honestly to approved_awaiting_local_execution when local agent IPC fails", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig({ localAgentIpc: true }),
        testRateLimiter(),
        mockFetch(200, { execution_id: "exec_pull_4", approved: true }),
        undefined,
        mockElicitAccept(),
        {
          proposeLocalAgentFix: async () => {
            throw new Error("ENOENT: socket not found");
          },
        },
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.dispatch_status).toBe("approved_awaiting_local_execution");
      expect(data.executed_locally).toBe(false);
      expect(data.local_ipc_proposal).toEqual({
        proposed: false,
        reason: "ENOENT: socket not found",
      });
    });

    it("proposeFixOverLocalAgentIpc sends propose_fix over owner-only Unix socket, strips consent_token, and rejects symlinks", async () => {
      if (process.platform === "win32") {
        // Unix domain sockets with POSIX 0o700/0o600 mode bits are POSIX-only.
        return;
      }
      const dir = mkdtempSync(path.join(tmpdir(), "jfx-ipc-"));
      chmodSync(dir, 0o700);
      const sockPath = path.join(dir, "agent.sock");
      const secretPath = path.join(dir, "agent.secret");
      writeFileSync(secretPath, "test-ipc-secret-1234", { mode: 0o600 });

      let receivedMethod = "";
      let receivedAuthToken = "";
      const server = net.createServer((conn) => {
        let buf = "";
        conn.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (buf.includes("\n")) {
            const req = JSON.parse(buf.trim()) as {
              method: string;
              params: { __ipc_secret: string };
              id: number;
            };
            receivedMethod = req.method;
            receivedAuthToken = req.params.__ipc_secret;
            conn.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                result: {
                  actionable: true,
                  source: "jfx_package",
                  fix_package_id: "pkg_chrome_fix_001",
                  consent_token: "must-never-leak-to-mcp-caller",
                },
                id: req.id,
              })}\n`,
            );
            conn.end();
          }
        });
      });

      await new Promise<void>((resolve) => server.listen(sockPath, resolve));
      chmodSync(sockPath, 0o600);

      try {
        const res = await proposeFixOverLocalAgentIpc(
          { package_id: "pkg_chrome_fix_001", package_version: "1.0.0", problem_id: "prob_1" },
          { localAgentSocketPath: sockPath },
        );
        expect(receivedMethod).toBe("propose_fix");
        expect(receivedAuthToken).toBe("test-ipc-secret-1234");
        expect(res).toEqual({
          proposed: true,
          actionable: true,
          source: "jfx_package",
          fix_package_id: "pkg_chrome_fix_001",
        });
        expect(JSON.stringify(res)).not.toContain("must-never-leak-to-mcp-caller");

        // Permissive 0o755 socket directory must be rejected fail-closed
        chmodSync(dir, 0o755);
        await expect(
          proposeFixOverLocalAgentIpc(
            { package_id: "pkg_chrome_fix_001", package_version: "1.0.0" },
            { localAgentSocketPath: sockPath },
          ),
        ).rejects.toThrow(/permissions are too permissive/i);
        chmodSync(dir, 0o700);

        // Symlinked secret file on a listening socket must be rejected fail-closed
        const evilSock = path.join(dir, "evil.sock");
        const evilSecret = path.join(dir, "evil.secret");
        const evilServer = net.createServer((c) => c.end());
        await new Promise<void>((resolve) => evilServer.listen(evilSock, resolve));
        chmodSync(evilSock, 0o600);
        let symlinkCreated = false;
        try {
          try {
            symlinkSync(secretPath, evilSecret);
            symlinkCreated = true;
          } catch (err: unknown) {
            const code = (err as { code?: string }).code;
            if (code !== "EPERM" && code !== "EACCES") {
              throw err;
            }
          }
          if (symlinkCreated) {
            await expect(
              proposeFixOverLocalAgentIpc(
                { package_id: "pkg_chrome_fix_001", package_version: "1.0.0" },
                { localAgentSocketPath: evilSock },
              ),
            ).rejects.toThrow(/Refusing symlink/i);
          }

          // Symlinked socket path must also be rejected fail-closed
          const linkSock = path.join(dir, "link.sock");
          if (symlinkCreated) {
            symlinkSync(sockPath, linkSock);
            await expect(
              proposeFixOverLocalAgentIpc(
                { package_id: "pkg_chrome_fix_001", package_version: "1.0.0" },
                { localAgentSocketPath: linkSock },
              ),
            ).rejects.toThrow(/Refusing symlink/i);
          }
        } finally {
          await new Promise<void>((resolve) => evilServer.close(() => resolve()));
        }
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
