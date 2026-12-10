/**
 * Regression tests for Streamable HTTP multi-session support, aborted request
 * resilience, and get-fix path traversal fail-closed behavior.
 */

import { describe, it, expect, vi } from "vitest";
import http from "node:http";
import { startHttpServer } from "../src/server.js";
import { handleGetFix } from "../src/tools/get-fix.js";
import { ExecuteFixInputSchema } from "../src/tools/execute-fix.js";
import { RateLimiter } from "../src/auth.js";
import type { ServerConfig } from "../src/config.js";
import { TEST_HTTP_AUTH_TOKEN } from "./helpers.js";

const AUTH_HEADERS = { Authorization: `Bearer ${TEST_HTTP_AUTH_TOKEN}` };

function testConfig(port = 0): ServerConfig {
  return {
    apiUrl: "https://api.justfixit.ai",
    apiKey: "jfx_test",
    mode: "local",
    transport: "http",
    host: "127.0.0.1",
    port,
    enableSessions: true,
    logLevel: "error",
    maxRetries: 0,
    retryBaseDelayMs: 10,
    requestTimeoutMs: 5000,
    cacheTtlMs: 60_000,
    cacheMaxEntries: 100,
    rateLimitPerMinute: 100,
    queueMaxSize: 50,
    httpAuthToken: TEST_HTTP_AUTH_TOKEN,
  };
}

async function initMcpSession(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      ...AUTH_HEADERS,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    }),
  });
  expect(res.status).toBe(200);
  const sid = res.headers.get("mcp-session-id");
  expect(sid).toBeTruthy();
  return sid!;
}

describe("HTTP Streamable Multi-Session & Resilience", () => {
  it("supports multiple independent stateful sessions with distinct mcp-session-id headers", async () => {
    const handle = await startHttpServer(testConfig(0));
    try {
      const addr = handle.httpServer.address();
      if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const sid1 = await initMcpSession(baseUrl);
      const sid2 = await initMcpSession(baseUrl);

      expect(sid1).not.toBe(sid2);

      // Unknown session ID must fail closed with 404
      const missingRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          ...AUTH_HEADERS,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-session-id": "nonexistent-session-id",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await handle.close();
    }
  });

  it("handles aborted POST stream cleanly without unhandled rejection", async () => {
    const handle = await startHttpServer(testConfig(0));
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    try {
      const addr = handle.httpServer.address();
      if (!addr || typeof addr === "string") throw new Error("Expected TCP address");

      await new Promise<void>((resolve) => {
        const req = http.request({
          hostname: "127.0.0.1",
          port: addr.port,
          path: "/mcp",
          method: "POST",
          headers: {
            ...AUTH_HEADERS,
            "Content-Type": "application/json",
            "Content-Length": "1000",
          },
        });
        req.on("error", () => resolve());
        req.write('{"jsonrpc":"2.0"');
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 50);
        }, 20);
      });

      // Server remains healthy after aborted stream
      const health = await fetch(`http://127.0.0.1:${addr.port}/health`);
      expect(health.status).toBe(200);
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await handle.close();
    }
  });

  it("handleGetFix rejects path-traversal problem_id without invoking fetch", async () => {
    const fetchSpy = vi.fn();
    const limiter = new RateLimiter(100);
    try {
      const res = await handleGetFix(
        { problem_id: "../billing" },
        testConfig(),
        limiter,
        fetchSpy as unknown as typeof globalThis.fetch,
      );
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("Invalid input");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      limiter.destroy();
    }
  });

  it("ExecuteFixInputSchema accepts stateless HMAC confirmation_tokens > 256 chars containing multiple alternatives", () => {
    const payload = Buffer.from(
      JSON.stringify({
        p: [
          "com.microsoft.windows.print-spooler-restart",
          "com.microsoft.windows.print-queue-clear",
          "com.generic.windows.printer-driver-reset",
        ],
        a: "local-agent",
        exp: Date.now() + 300_000,
        n: "11111111-1111-4111-8111-111111111111",
      }),
      "utf8",
    ).toString("base64url");
    const token = `v1.${payload}.${"a".repeat(43)}`;
    expect(token.length).toBeGreaterThan(256);

    const parsed = ExecuteFixInputSchema.safeParse({
      package_id: "com.microsoft.windows.print-queue-clear",
      package_version: "1.0.0",
      confirmation_token: token,
    });
    expect(parsed.success).toBe(true);
  });
});

describe("HTTP session idle TTL (QA PR #39 blocker 1)", () => {
  it("evicts a session after MCP_SESSION_IDLE_TTL_MS so unclosed sessions cannot pin the cap", async () => {
    const { MCP_SESSION_IDLE_TTL_MS } = await import("../src/server.js");
    const handle = await startHttpServer(testConfig(0));
    const realNow = Date.now.bind(Date);
    let offsetMs = 0;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    try {
      const addr = handle.httpServer.address();
      if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const sid = await initMcpSession(baseUrl);
      const before = await (await fetch(`${baseUrl}/health`)).json();
      expect(before.activeSessions).toBe(1);

      offsetMs = MCP_SESSION_IDLE_TTL_MS + 1_000;
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          ...AUTH_HEADERS,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-session-id": sid,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(res.status).toBe(404);
      const after = await (await fetch(`${baseUrl}/health`)).json();
      expect(after.activeSessions).toBe(0);
    } finally {
      nowSpy.mockRestore();
      await handle.close();
    }
  });
});
