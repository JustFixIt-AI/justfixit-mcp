/**
 * Observability module — OpenTelemetry + Sentry
 *
 * MUST be imported before all other modules in http.ts so that
 * auto-instrumentation hooks are installed before the HTTP server loads.
 *
 * Cost-hardened defaults:
 * - Sentry traces default to `0.05` (`SENTRY_TRACES_SAMPLE_RATE`), with
 *   `tracesSampler` unconditionally returning `0` for `/`, `/health`, and
 *   `/api/v1/health` so load-balancer health probes never generate spans.
 * - OpenTelemetry Cloud Trace / Monitoring exporters default to OFF
 *   (`JUSTFIXIT_OTEL_ENABLED === "true"` required to opt in).
 * - Both OTel and Sentry are no-ops when their env vars are absent,
 *   so tests and local dev work without any configuration.
 */

import * as Sentry from "@sentry/node";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { TraceExporter } from "@google-cloud/opentelemetry-cloud-trace-exporter";
import { MetricExporter } from "@google-cloud/opentelemetry-cloud-monitoring-exporter";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

/** Default Sentry traces sample rate (`5%`, matching API defaults). */
export const DEFAULT_SENTRY_TRACES_SAMPLE_RATE = 0.05;

/** Health probe paths excluded from Sentry performance traces (`0%` sample rate). */
const HEALTH_TRACE_EXCLUDED_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/health",
  "/api/v1/health",
]);

/**
 * Resolve Sentry trace sample rate from `SENTRY_TRACES_SAMPLE_RATE` (default
 * `0.05`). Invalid or out-of-range values fall back safely to `0.05`.
 */
export function resolveSentryTracesSampleRate(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.SENTRY_TRACES_SAMPLE_RATE;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }
  return parsed;
}

/**
 * Whether OpenTelemetry Cloud Trace / Monitoring SDK auto-instrumentation is
 * enabled. Defaults to `false` (opt in via `JUSTFIXIT_OTEL_ENABLED=true`,
 * matching API defaults).
 */
export function isOtelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JUSTFIXIT_OTEL_ENABLED === "true";
}

function normalizeRoutePath(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Strip HTTP method prefix if Sentry transaction name is e.g. "GET /health"
  const spaceIdx = trimmed.indexOf(" ");
  const withoutMethod = spaceIdx > 0 ? trimmed.slice(spaceIdx + 1).trim() : trimmed;
  // Strip query string / scheme+host if present
  let path = withoutMethod;
  if (path.startsWith("http://") || path.startsWith("https://")) {
    try {
      path = new URL(path).pathname;
    } catch {
      // Keep raw string
    }
  }
  const qIdx = path.indexOf("?");
  if (qIdx >= 0) path = path.slice(0, qIdx);
  return path.replace(/\/+$/, "") || "/";
}

/**
 * Sentry `tracesSampler` callback returning `0` for `/`, `/health`, and
 * `/api/v1/health` probes and respecting upstream distributed trace decisions
 * (`parentSampled ?? baseRate`) for all other transactions.
 */
export function sentryTracesSampler(
  samplingContext: {
    name?: string;
    parentSampled?: boolean;
    attributes?: Record<string, unknown>;
    normalizedRequest?: { url?: string };
    request?: { url?: string };
  },
  baseRate: number = resolveSentryTracesSampleRate(),
): number | boolean {
  const candidates: unknown[] = [
    samplingContext?.attributes?.["http.route"],
    samplingContext?.attributes?.["http.target"],
    samplingContext?.attributes?.["url.path"],
    samplingContext?.normalizedRequest?.url,
    samplingContext?.request?.url,
    samplingContext?.name,
  ];
  for (const candidate of candidates) {
    const path = normalizeRoutePath(candidate);
    if (HEALTH_TRACE_EXCLUDED_PATHS.has(path)) {
      return 0;
    }
  }
  return samplingContext?.parentSampled ?? baseRate;
}

const otelEnabled = isOtelEnabled();
const sentryEnabled = process.env.JUSTFIXIT_SENTRY_ENABLED !== "false";

if (sentryEnabled && process.env.SENTRY_DSN) {
  const sampleRate = resolveSentryTracesSampleRate();
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || "development",
    release: `mcp-server@${process.env.SENTRY_RELEASE || process.env.npm_package_version || "0.2.0-preview"}`,
    tracesSampleRate: sampleRate,
    tracesSampler: (ctx) => sentryTracesSampler(ctx, sampleRate),
    sendDefaultPii: false,
  });
}

let sdk: NodeSDK | undefined;

if (otelEnabled && process.env.GCP_PROJECT_ID) {
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "mcp-server",
    [ATTR_SERVICE_VERSION]: process.env.OTEL_SERVICE_VERSION || "0.2.0-preview",
  });

  sdk = new NodeSDK({
    resource,
    traceExporter: new TraceExporter({
      projectId: process.env.GCP_PROJECT_ID,
    }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new MetricExporter({
          projectId: process.env.GCP_PROJECT_ID,
        }),
      }),
    ],
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-dns": { enabled: false },
      }),
    ],
  });

  sdk.start();
}

async function shutdownObservability(): Promise<void> {
  if (sdk) {
    await sdk.shutdown().catch((err) => console.error("OTel shutdown error:", err));
  }
  if (sentryEnabled) {
    await Sentry.close(2000).catch(() => {});
  }
}

function captureMcpError(err: unknown, context?: { tool?: string; [key: string]: unknown }): void {
  if (process.env.SENTRY_DSN && process.env.JUSTFIXIT_SENTRY_ENABLED !== "false") {
    Sentry.withScope((scope) => {
      if (context) {
        scope.setContext("mcp_tool", context);
      }
      Sentry.captureException(err);
    });
  }
}

process.on("unhandledRejection", (reason) => {
  if (sentryEnabled && process.env.SENTRY_DSN) {
    Sentry.captureException(reason);
  }
});

export { Sentry, shutdownObservability, captureMcpError };
