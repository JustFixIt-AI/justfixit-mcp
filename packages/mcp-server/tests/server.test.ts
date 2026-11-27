/**
 * Tests for MCP server creation and tool registration.
 */

import { describe, it, expect } from "vitest";
import { createServer } from "../src/server.js";
import { testConfig } from "./helpers.js";

describe("MCP Server", () => {
  it("creates a server instance", () => {
    const { server } = createServer(testConfig());
    expect(server).toBeDefined();
  });

  it("creates a rate limiter", () => {
    const { rateLimiter } = createServer(testConfig());
    expect(rateLimiter).toBeDefined();
  });

  it("uses config rate limit for limiter", () => {
    const config = testConfig({ rateLimitPerMinute: 5 });
    const { rateLimiter } = createServer(config);
    // 5 requests should pass
    for (let i = 0; i < 5; i++) {
      expect(rateLimiter.check("test_key")).toBe(true);
    }
    // 6th should fail
    expect(rateLimiter.check("test_key")).toBe(false);
  });
});
