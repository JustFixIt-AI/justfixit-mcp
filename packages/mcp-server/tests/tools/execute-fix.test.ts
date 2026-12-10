/**
 * Tests for justfixit_execute_fix tool handler (`BUG-050` / `#90`).
 *
 * Verifies fail-closed consent enforcement:
 * 1. MCP elicitation accepted (confirm_execution === true) -> executes
 * 2. MCP elicitation declined / cancelled / unchecked -> rejected, zero API calls
 * 3. MCP elicitation unavailable (undefined) even with user_confirmed: true -> rejected fail-closed
 * 4. MCP elicitation throws even with user_confirmed: true -> rejected fail-closed
 * 5. Input validation, auth, rate limiting, network/timeout, confirmation_token forwarding
 */

import { describe, it, expect, vi } from "vitest";
import {
  handleExecuteFix,
  buildExecuteFixElicitationRequest,
  executeFixToolDefinition,
  type ElicitConsentFn,
} from "../../src/tools/execute-fix.js";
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

  // ── HTTP transport consent separation (`BUG-059` / `#114`) ────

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
});
