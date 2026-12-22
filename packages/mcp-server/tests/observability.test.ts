/**
 * Unit tests for MCP Server observability cost-hardening defaults.
 *
 * Verifies:
 * - OpenTelemetry exporters default OFF (`JUSTFIXIT_OTEL_ENABLED === "true"` opt-in only).
 * - Sentry traces sample rate defaults to `0.05` and falls back safely on invalid env values.
 * - `sentryTracesSampler` unconditionally returns `0` for `/`, `/health`, and `/api/v1/health`.
 */

import { describe, it, expect } from "vitest";
import {
  DEFAULT_SENTRY_TRACES_SAMPLE_RATE,
  isOtelEnabled,
  resolveSentryTracesSampleRate,
  sentryTracesSampler,
} from "../src/observability.js";

describe("mcp-server observability cost-hardening", () => {
  it("defaults JUSTFIXIT_OTEL_ENABLED to OFF unless explicitly 'true'", () => {
    expect(isOtelEnabled({})).toBe(false);
    expect(isOtelEnabled({ GCP_PROJECT_ID: "example-gcp-project" })).toBe(false);
    expect(isOtelEnabled({ JUSTFIXIT_OTEL_ENABLED: "" })).toBe(false);
    expect(isOtelEnabled({ JUSTFIXIT_OTEL_ENABLED: "false" })).toBe(false);
    expect(isOtelEnabled({ JUSTFIXIT_OTEL_ENABLED: "1" })).toBe(false);
    expect(isOtelEnabled({ JUSTFIXIT_OTEL_ENABLED: "TRUE" })).toBe(false);
    expect(isOtelEnabled({ JUSTFIXIT_OTEL_ENABLED: "true" })).toBe(true);
  });

  it("caps default Sentry tracesSampleRate to 0.05 and validates SENTRY_TRACES_SAMPLE_RATE overrides", () => {
    expect(DEFAULT_SENTRY_TRACES_SAMPLE_RATE).toBe(0.05);
    expect(resolveSentryTracesSampleRate({})).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "" })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "   " })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "0" })).toBe(0);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "0.25" })).toBe(0.25);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "1" })).toBe(1);

    // Invalid or out-of-range values fail safely back to 0.05
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "invalid" })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "-0.1" })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "1.5" })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "NaN" })).toBe(0.05);
    expect(resolveSentryTracesSampleRate({ SENTRY_TRACES_SAMPLE_RATE: "Infinity" })).toBe(0.05);
  });

  it("excludes /, /health, and /api/v1/health from Sentry trace sampling while sampling MCP traffic at baseRate", () => {
    expect(sentryTracesSampler({ name: "GET /" }, 0.05)).toBe(0);
    expect(sentryTracesSampler({ name: "GET /health" }, 0.05)).toBe(0);
    expect(sentryTracesSampler({ name: "GET /health/" }, 0.05)).toBe(0);
    expect(sentryTracesSampler({ name: "GET /api/v1/health" }, 0.05)).toBe(0);
    expect(
      sentryTracesSampler({ attributes: { "http.route": "/health" } }, 0.05),
    ).toBe(0);
    expect(
      sentryTracesSampler({ attributes: { "http.target": "/health?probe=1" } }, 0.05),
    ).toBe(0);
    expect(
      sentryTracesSampler({ attributes: { "url.path": "/api/v1/health" } }, 0.05),
    ).toBe(0);
    expect(
      sentryTracesSampler(
        { normalizedRequest: { url: "https://mcp.justfixit.ai/health?live=1" } },
        0.05,
      ),
    ).toBe(0);
    expect(
      sentryTracesSampler(
        { request: { url: "http://127.0.0.1:3001/health" } },
        0.05,
      ),
    ).toBe(0);

    // Non-health MCP endpoints and tool spans sample at configured baseRate
    expect(sentryTracesSampler({ name: "POST /mcp" }, 0.05)).toBe(0.05);
    expect(
      sentryTracesSampler({ attributes: { "http.route": "/mcp" } }, 0.1),
    ).toBe(0.1);
    expect(sentryTracesSampler({ name: "mcp.tool.diagnose" }, 0.05)).toBe(0.05);

    // Upstream distributed trace decisions (parentSampled) are respected on non-health routes,
    // while /health probes are ALWAYS dropped (0) even if parentSampled is true.
    expect(
      sentryTracesSampler({ name: "POST /mcp", parentSampled: true }, 0.05),
    ).toBe(true);
    expect(
      sentryTracesSampler({ name: "POST /mcp", parentSampled: false }, 0.05),
    ).toBe(false);
    expect(
      sentryTracesSampler({ name: "GET /health", parentSampled: true }, 0.05),
    ).toBe(0);
  });
});
