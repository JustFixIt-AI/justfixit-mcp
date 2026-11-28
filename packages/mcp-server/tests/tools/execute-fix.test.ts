/**
 * Tests for justfixit_execute_fix tool handler.
 *
 * Tests cover three consent paths:
 * 1. MCP elicitation (user approves via consent dialog)
 * 2. MCP elicitation (user declines/cancels)
 * 3. Legacy boolean fallback (non-MCP callers)
 */

import { describe, it, expect } from "vitest";
import { handleExecuteFix, type ElicitConsentFn } from "../../src/tools/execute-fix.js";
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

  const legacyInput = {
    ...baseInput,
    user_confirmed: true,
  };

  // ── MCP Elicitation: user approves ─────────────────────────────

  describe("MCP elicitation consent", () => {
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
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitAcceptUnchecked(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("did not confirm");
    });

    it("rejects when user declines", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitDecline(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("declined");
    });

    it("rejects when user cancels", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitCancel(),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("cancelled");
    });

    it("falls back to legacy boolean when elicitation throws and user_confirmed is true", async () => {
      const result = await handleExecuteFix(
        { ...baseInput, user_confirmed: true },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, executeApiResponse),
        undefined,
        mockElicitError("Client does not support elicitation"),
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.execution_id).toBe("exec_001");
    });

    it("rejects when elicitation throws and user_confirmed is not provided", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
        undefined,
        mockElicitError("Client does not support elicitation"),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("consent could not be obtained");
    });
  });

  // ── Legacy boolean consent (backward compat) ──────────────────

  describe("legacy boolean consent", () => {
    it("executes when user_confirmed is true (no elicitation)", async () => {
      const result = await handleExecuteFix(
        legacyInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, executeApiResponse),
      );

      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.execution_id).toBe("exec_001");
      expect(data.status).toBe("completed");
    });

    it("rejects when user_confirmed is false (no elicitation)", async () => {
      const result = await handleExecuteFix(
        { ...baseInput, user_confirmed: false },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("user consent is required");
    });

    it("rejects when user_confirmed is missing (no elicitation)", async () => {
      const result = await handleExecuteFix(
        baseInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
      );

      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain("user consent is required");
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
      );

      expect(result.isError).toBe(true);
    });

    it("rejects missing package_version", async () => {
      const result = await handleExecuteFix(
        { package_id: "pkg_001" },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
      );

      expect(result.isError).toBe(true);
    });

    it("rejects empty package_id", async () => {
      const result = await handleExecuteFix(
        { package_id: "", package_version: "1.0.0", user_confirmed: true },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, {}),
      );

      expect(result.isError).toBe(true);
    });
  });

  // ── Auth and rate limiting ────────────────────────────────────

  describe("auth and rate limiting", () => {
    it("rejects with invalid API key", async () => {
      const result = await handleExecuteFix(
        legacyInput,
        testConfig({ apiKey: "" }),
        testRateLimiter(),
        mockFetch(200, {}),
      );

      expect(result.isError).toBe(true);
    });

    it("handles 401 from API", async () => {
      const result = await handleExecuteFix(
        legacyInput,
        testConfig(),
        testRateLimiter(),
        mockFetch(401, {}),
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
        legacyInput,
        testConfig(),
        testRateLimiter(),
        mockFetchNetworkError("ECONNREFUSED"),
      );

      expect(result.isError).toBe(true);
    });

    it("handles timeout", async () => {
      const result = await handleExecuteFix(
        legacyInput,
        testConfig(),
        testRateLimiter(),
        mockFetchTimeout(),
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

    it("sends consent_method=legacy_boolean to API when boolean used", async () => {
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
        legacyInput,
        testConfig(),
        testRateLimiter(),
        recordingFetch,
      );

      expect(capturedUrl).toContain("/api/v1/fix/execute");
      expect(capturedBody?.consent_method).toBe("legacy_boolean");
      expect(capturedBody?.consent_timestamp).toBeDefined();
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
        { ...baseInput, confirmation_token: "bad\r\ntoken", user_confirmed: true },
        testConfig(),
        testRateLimiter(),
        mockFetch(200, executeApiResponse),
      );
      expect(result.isError).toBe(true);
    });
  });
});
