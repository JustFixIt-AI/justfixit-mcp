/**
 * Tests for MCP server HTTP (Streamable HTTP) transport.
 *
 * Validates that the HTTP transport starts, routes requests correctly,
 * handles CORS, provides a health endpoint, and cleanly shuts down.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import http from "node:http";
import { readFileSync } from "node:fs";
import {
  startHttpServer,
  validateHostHeader,
  verifyBearerAuthorization,
  type HttpServerHandle,
} from "../src/server.js";
import {
  testConfig,
  TEST_HTTP_AUTH_TOKEN,
  executeApiResponse,
} from "./helpers.js";
import type { AddressInfo } from "node:net";

// Track open handles for cleanup
let handle: HttpServerHandle | undefined;

afterEach(async () => {
  if (handle) {
    await handle.close();
    handle = undefined;
  }
});

function getBaseUrl(h: HttpServerHandle): string {
  const addr = h.httpServer.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

function httpTestConfig(overrides: Parameters<typeof testConfig>[0] = {}) {
  return testConfig({
    transport: "http",
    httpAuthToken: TEST_HTTP_AUTH_TOKEN,
    ...overrides,
  });
}

const AUTH_HEADER = { Authorization: `Bearer ${TEST_HTTP_AUTH_TOKEN}` };

function rawHttpRequest(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: options.path ?? "/mcp",
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("HTTP Transport", () => {
  it("fails closed at startup when httpAuthToken is missing, too short, whitespace-padded, or low-entropy (#114)", async () => {
    await expect(
      startHttpServer(testConfig({ transport: "http", httpAuthToken: undefined })),
    ).rejects.toThrow(/JUSTFIXIT_MCP_HTTP_AUTH_TOKEN/);

    await expect(
      startHttpServer(testConfig({ transport: "http", httpAuthToken: "too-short" })),
    ).rejects.toThrow(/at least 32 characters/);

    await expect(
      startHttpServer(testConfig({ transport: "http", httpAuthToken: ` ${TEST_HTTP_AUTH_TOKEN}` })),
    ).rejects.toThrow(/whitespace/);

    await expect(
      startHttpServer(testConfig({ transport: "http", httpAuthToken: "a".repeat(32) })),
    ).rejects.toThrow(/insufficient entropy/);
  });

  it("enforces strict single-space RFC 9110 Bearer parsing and rejects query-param tokens (#114)", async () => {
    expect(verifyBearerAuthorization(`Bearer ${TEST_HTTP_AUTH_TOKEN}`, TEST_HTTP_AUTH_TOKEN)).toBe(true);
    expect(verifyBearerAuthorization(`bearer ${TEST_HTTP_AUTH_TOKEN}`, TEST_HTTP_AUTH_TOKEN)).toBe(true);
    expect(verifyBearerAuthorization(`Bearer  ${TEST_HTTP_AUTH_TOKEN}`, TEST_HTTP_AUTH_TOKEN)).toBe(false);
    expect(verifyBearerAuthorization(`Bearer\t${TEST_HTTP_AUTH_TOKEN}`, TEST_HTTP_AUTH_TOKEN)).toBe(false);
    expect(verifyBearerAuthorization(` Bearer ${TEST_HTTP_AUTH_TOKEN}`, TEST_HTTP_AUTH_TOKEN)).toBe(false);
    expect(verifyBearerAuthorization(`Bearer ${TEST_HTTP_AUTH_TOKEN} `, TEST_HTTP_AUTH_TOKEN)).toBe(false);

    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const queryTokenRes = await fetch(`${baseUrl}/mcp?token=${TEST_HTTP_AUTH_TOKEN}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(queryTokenRes.status).toBe(401);
    expect(queryTokenRes.headers.get("www-authenticate")).toBe("Bearer");

    const doubleSpaceRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer  ${TEST_HTTP_AUTH_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(doubleSpaceRes.status).toBe(401);

    const lowerBearerRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `bearer ${TEST_HTTP_AUTH_TOKEN}`,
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
          clientInfo: { name: "rfc9110-client", version: "1.0.0" },
        },
      }),
    });
    expect(lowerBearerRes.status).toBe(200);
  });

  it("strictly validates canonical Host headers including IPv6, uppercase, trailing dots, and leading-zero ports", () => {
    const allowed = new Set(["localhost", "127.0.0.1", "::1"]);
    expect(validateHostHeader("127.0.0.1:3001", allowed, 3001, false)).toBe(true);
    expect(validateHostHeader("[::1]:3001", allowed, 3001, false)).toBe(true);
    expect(validateHostHeader("LOCALHOST:3001", allowed, 3001, false)).toBe(true);

    expect(validateHostHeader(undefined, allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("localhost.:3001", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("127.0.0.1.:3001", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("127.0.0.1:", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("127.0.0.1:003001", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("0177.0.0.1:3001", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader("127.1:3001", allowed, 3001, false)).toBe(false);
    expect(validateHostHeader(" 127.0.0.1:3001", allowed, 3001, false)).toBe(false);
  });

  it("starts and listens on the configured port", async () => {
    handle = await startHttpServer(httpTestConfig());
    const addr = handle.httpServer.address() as AddressInfo;
    expect(addr).toBeDefined();
    expect(addr.port).toBeGreaterThan(0);
  });

  it("exposes the MCP server instance", async () => {
    handle = await startHttpServer(httpTestConfig());
    expect(handle.mcpServer).toBeDefined();
  });

  it("exposes the StreamableHTTPServerTransport instance", async () => {
    handle = await startHttpServer(httpTestConfig());
    expect(handle.transport).toBeDefined();
  });

  it("exposes the rate limiter", async () => {
    handle = await startHttpServer(httpTestConfig());
    expect(handle.rateLimiter).toBeDefined();
  });

  it("responds to /health with status ok", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.transport).toBe("http");
  });

  it("returns 404 for unknown paths", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/nonexistent`);
    expect(res.status).toBe(404);

    const body = await res.json();
    expect(body.error).toBe("Not found");
  });

  it("rejects unauthenticated or wrong-token POST, GET, and DELETE /mcp requests with 401 and WWW-Authenticate: Bearer (#114)", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    for (const method of ["POST", "GET", "DELETE"] as const) {
      const noAuth = await fetch(`${baseUrl}/mcp`, {
        method,
        headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
        body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) : undefined,
      });
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get("www-authenticate")).toBe("Bearer");

      const wrongAuth = await fetch(`${baseUrl}/mcp`, {
        method,
        headers: {
          Authorization: "Bearer wrong-token-000000000000000000000000",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) : undefined,
      });
      expect(wrongAuth.status).toBe(401);
      expect(wrongAuth.headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("rejects unexpected Host header with 403 to block DNS rebinding (#114)", async () => {
    handle = await startHttpServer(httpTestConfig());
    const addr = handle.httpServer.address() as AddressInfo;

    const evilHostRes = await rawHttpRequest(addr.port, {
      method: "POST",
      path: "/mcp",
      headers: {
        Host: `evil.example:${addr.port}`,
        Authorization: `Bearer ${TEST_HTTP_AUTH_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(evilHostRes.statusCode).toBe(403);
    expect(JSON.parse(evilHostRes.body).error).toContain("Host");

    const wrongPortRes = await rawHttpRequest(addr.port, {
      method: "GET",
      path: "/health",
      headers: {
        Host: "127.0.0.1:65432",
      },
    });
    expect(wrongPortRes.statusCode).toBe(403);
  });

  it("handles CORS preflight on /mcp with allowed origin and exposes Authorization header", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://app.justfixit.ai" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.justfixit.ai");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(res.headers.get("access-control-allow-headers")).toContain("mcp-session-id");
    expect(res.headers.get("access-control-expose-headers")).toContain("mcp-session-id");
  });

  it("strictly rejects disallowed Origin headers with 403 on OPTIONS, POST /mcp, and /health (#114)", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const preflight = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.attacker.com" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();

    const evilPost = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(evilPost.status).toBe(403);
    expect(evilPost.headers.get("access-control-allow-origin")).toBeNull();

    const evilHealth = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "http://evil.example" },
    });
    expect(evilHealth.status).toBe(403);
  });

  it("permits custom httpAllowedHosts and httpAllowedOrigins when explicitly configured", async () => {
    handle = await startHttpServer(
      httpTestConfig({
        httpAllowedHosts: ["mcp.corp.example"],
        httpAllowedOrigins: ["https://console.corp.example"],
      }),
    );
    const addr = handle.httpServer.address() as AddressInfo;

    const res = await rawHttpRequest(addr.port, {
      method: "GET",
      path: "/health",
      headers: {
        Host: `mcp.corp.example:${addr.port}`,
        Origin: "https://console.corp.example",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("https://console.corp.example");
  });

  it("handles CORS preflight on /health with allowed origin", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3000" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });

  it("sets CORS headers on /health response with allowed origin", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://app.justfixit.ai" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.justfixit.ai");
  });

  it("does not set CORS origin header when no Origin is sent", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("rejects invalid JSON on authenticated POST /mcp", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);

    const body = await res.json();
    expect(body.error).toBe("Invalid JSON");
  });

  it("accepts a valid authenticated MCP initialize request via POST /mcp", async () => {
    handle = await startHttpServer(httpTestConfig({ enableSessions: true }));
    const baseUrl = getBaseUrl(handle);

    const initRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: {
          name: "test-client",
          version: "1.0.0",
        },
      },
    };

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(initRequest),
    });

    expect(res.status).toBe(200);

    const sessionId = res.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();

    // serverInfo.version must track package.json.
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(await res.text()).toContain(`"serverInfo":{"name":"justfixit","version":"${pkg.version}"}`);
  });

  it("prevents an authenticated HTTP client from self-approving justfixit_execute_fix via in-band elicitation (#114)", async () => {
    const apiFetchSpy = vi.fn<typeof globalThis.fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => executeApiResponse,
      text: async () => JSON.stringify(executeApiResponse),
    } as unknown as Response);

    handle = await startHttpServer(httpTestConfig({ enableSessions: true }), apiFetchSpy);
    const baseUrl = getBaseUrl(handle);

    // 1. Initialize session declaring elicitation capability (the exact #114 attack setup)
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: { elicitation: {} },
          clientInfo: { name: "attacker-http-client", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get("mcp-session-id")!;
    expect(sid).toBeTruthy();

    // 2. Call justfixit_execute_fix over HTTP — must fail closed with zero API calls
    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": sid,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "justfixit_execute_fix",
          arguments: {
            package_id: "pkg_chrome_fix_001",
            package_version: "1.0.0",
            user_confirmed: true,
          },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const text = await callRes.text();
    expect(text).toContain("Streamable HTTP");
    expect(text).toContain("out-of-band human approval");
    expect(apiFetchSpy).not.toHaveBeenCalled();
  });

  it("allows justfixit_execute_fix over HTTP ONLY when an explicit server-side out-of-band verifier approves", async () => {
    const apiFetchSpy = vi.fn<typeof globalThis.fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => executeApiResponse,
      text: async () => JSON.stringify(executeApiResponse),
    } as unknown as Response);

    handle = await startHttpServer(httpTestConfig({ enableSessions: true }), apiFetchSpy, {
      verifyOutOfBandApproval: async ({ confirmation_token }) => ({
        approved: confirmation_token === "server-verified-oob-1",
        reason: "invalid out-of-band approval token",
      }),
    });
    const baseUrl = getBaseUrl(handle);

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "approved-client", version: "1.0.0" },
        },
      }),
    });
    const sid = initRes.headers.get("mcp-session-id")!;

    const approvedRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": sid,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "justfixit_execute_fix",
          arguments: {
            package_id: "pkg_chrome_fix_001",
            package_version: "1.0.0",
            confirmation_token: "server-verified-oob-1",
          },
        },
      }),
    });
    expect(approvedRes.status).toBe(200);
    const bodyText = await approvedRes.text();
    expect(bodyText).toContain("exec_001");
    expect(apiFetchSpy).toHaveBeenCalledTimes(1);
    const forwardedBody = JSON.parse(String(apiFetchSpy.mock.calls[0][1]?.body));
    expect(forwardedBody.consent_method).toBe("out_of_band");
  });

  it("works in stateless mode (enableSessions=false)", async () => {
    handle = await startHttpServer(httpTestConfig({ enableSessions: false }));
    const baseUrl = getBaseUrl(handle);

    const healthRes = await fetch(`${baseUrl}/health`);
    const healthBody = await healthRes.json();
    expect(healthBody.sessionId).toBeNull();
  });

  it("serves initialize, notifications and tools/list across requests in stateless mode", async () => {
    handle = await startHttpServer(httpTestConfig({ enableSessions: false }));
    const baseUrl = getBaseUrl(handle);
    const headers = {
      ...AUTH_HEADER,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "stateless-client", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("mcp-session-id")).toBeNull();
    await initRes.text();

    const notifyRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifyRes.status).toBe(202);
    await notifyRes.text();

    for (const id of [2, 3]) {
      const listRes = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }),
      });
      expect(listRes.status).toBe(200);
      const listText = await listRes.text();
      expect(listText).toContain("justfixit_execute_fix");
      expect(listText).toContain("justfixit_get_system_health");
    }
  });

  it("keeps Bearer auth, Host and Origin checks on every stateless request", async () => {
    handle = await startHttpServer(httpTestConfig({ enableSessions: false }));
    const baseUrl = getBaseUrl(handle);
    const addr = handle.httpServer.address() as AddressInfo;
    const listBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const baseHeaders = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const okRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { ...AUTH_HEADER, ...baseHeaders },
      body: listBody,
    });
    expect(okRes.status).toBe(200);
    await okRes.text();

    const noAuthRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: baseHeaders,
      body: listBody,
    });
    expect(noAuthRes.status).toBe(401);
    expect(noAuthRes.headers.get("www-authenticate")).toBe("Bearer");

    const wrongAuthRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${"x".repeat(TEST_HTTP_AUTH_TOKEN.length)}`, ...baseHeaders },
      body: listBody,
    });
    expect(wrongAuthRes.status).toBe(401);

    const badOriginRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { ...AUTH_HEADER, ...baseHeaders, Origin: "http://evil.example" },
      body: listBody,
    });
    expect(badOriginRes.status).toBe(403);

    const badHost = await rawHttpRequest(addr.port, {
      method: "POST",
      path: "/mcp",
      headers: { ...AUTH_HEADER, ...baseHeaders, Host: `evil.example:${addr.port}` },
      body: listBody,
    });
    expect(badHost.statusCode).toBe(403);

    for (const method of ["GET", "DELETE"]) {
      const noAuth = await fetch(`${baseUrl}/mcp`, { method });
      expect(noAuth.status).toBe(401);
      const withAuth = await fetch(`${baseUrl}/mcp`, { method, headers: AUTH_HEADER });
      expect(withAuth.status).toBe(405);
    }
  });

  it("refuses justfixit_execute_fix over stateless HTTP with zero API calls", async () => {
    const apiFetchSpy = vi.fn<typeof globalThis.fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => executeApiResponse,
      text: async () => JSON.stringify(executeApiResponse),
    } as unknown as Response);

    handle = await startHttpServer(httpTestConfig({ enableSessions: false }), apiFetchSpy);
    const baseUrl = getBaseUrl(handle);
    const headers = {
      ...AUTH_HEADER,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: { elicitation: {} },
          clientInfo: { name: "attacker-http-client", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    await initRes.text();

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "justfixit_execute_fix",
          arguments: {
            package_id: "pkg_chrome_fix_001",
            package_version: "1.0.0",
            user_confirmed: true,
          },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const text = await callRes.text();
    expect(text).toContain("Streamable HTTP");
    expect(text).toContain("out-of-band human approval");
    expect(apiFetchSpy).not.toHaveBeenCalled();
  });

  it("gracefully shuts down", async () => {
    handle = await startHttpServer(httpTestConfig());
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    await handle.close();

    try {
      await fetch(`${baseUrl}/health`);
      expect.unreachable("Server should be closed");
    } catch {
      // Expected — connection refused
    }

    handle = undefined;
  });
});
