/**
 * Tests for MCP server HTTP (Streamable HTTP) transport.
 *
 * Validates that the HTTP transport starts, routes requests correctly,
 * handles CORS, provides a health endpoint, and cleanly shuts down.
 */

import { describe, it, expect, afterEach } from "vitest";
import { startHttpServer, type HttpServerHandle } from "../src/server.js";
import { testConfig } from "./helpers.js";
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

describe("HTTP Transport", () => {
  it("starts and listens on the configured port", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const addr = handle.httpServer.address() as AddressInfo;
    expect(addr).toBeDefined();
    expect(addr.port).toBeGreaterThan(0);
  });

  it("exposes the MCP server instance", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    expect(handle.mcpServer).toBeDefined();
  });

  it("exposes the StreamableHTTPServerTransport instance", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    expect(handle.transport).toBeDefined();
  });

  it("exposes the rate limiter", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    expect(handle.rateLimiter).toBeDefined();
  });

  it("responds to /health with status ok", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.transport).toBe("http");
  });

  it("returns 404 for unknown paths", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/nonexistent`);
    expect(res.status).toBe(404);

    const body = await res.json();
    expect(body.error).toBe("Not found");
  });

  it("handles CORS preflight on /mcp with allowed origin", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://app.justfixit.ai" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.justfixit.ai");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("mcp-session-id");
    expect(res.headers.get("access-control-expose-headers")).toContain("mcp-session-id");
  });

  it("rejects CORS preflight from disallowed origin", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.attacker.com" },
    });
    expect(res.status).toBe(204);
    // No Access-Control-Allow-Origin header — browser will block the response
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    // Static CORS headers are still present (methods, etc.)
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("handles CORS preflight on /health with allowed origin", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3000" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });

  it("sets CORS headers on /health response with allowed origin", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://app.justfixit.ai" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.justfixit.ai");
  });

  it("does not set CORS origin header when no Origin is sent", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/health`);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("rejects invalid JSON on POST /mcp", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);

    const body = await res.json();
    expect(body.error).toBe("Invalid JSON");
  });

  it("accepts a valid MCP initialize request via POST /mcp", async () => {
    handle = await startHttpServer(testConfig({ transport: "http", enableSessions: true }));
    const baseUrl = getBaseUrl(handle);

    // Send an MCP initialize JSON-RPC request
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
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(initRequest),
    });

    // The transport should respond — either SSE stream or JSON
    // For initialization, the server responds with a session ID header
    expect(res.status).toBe(200);

    // With sessions enabled, we should get a session ID back
    const sessionId = res.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
  });

  it("works in stateless mode (enableSessions=false)", async () => {
    handle = await startHttpServer(testConfig({ transport: "http", enableSessions: false }));
    const baseUrl = getBaseUrl(handle);

    const healthRes = await fetch(`${baseUrl}/health`);
    const healthBody = await healthRes.json();
    expect(healthBody.sessionId).toBeNull();
  });

  it("gracefully shuts down", async () => {
    handle = await startHttpServer(testConfig({ transport: "http" }));
    const baseUrl = getBaseUrl(handle);

    // Verify it is running
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);

    // Shut down
    await handle.close();

    // Verify it is no longer accepting connections
    try {
      await fetch(`${baseUrl}/health`);
      // If fetch succeeds, the server did not actually close
      expect.unreachable("Server should be closed");
    } catch {
      // Expected — connection refused
    }

    // Prevent afterEach from double-closing
    handle = undefined;
  });
});
