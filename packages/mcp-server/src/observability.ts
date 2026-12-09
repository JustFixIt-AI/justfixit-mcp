/**
 * Observability module — OpenTelemetry + Sentry
 *
 * MUST be imported before all other modules in http.ts so that
 * auto-instrumentation hooks are installed before the HTTP server loads.
 *
 * Both OTel and Sentry are no-ops when their env vars are absent,
 * so tests and local dev work without any configuration.
 */

import * as Sentry from "@sentry/node";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { TraceExporter } from "@google-cloud/opentelemetry-cloud-trace-exporter";
import { MetricExporter } from "@google-cloud/opentelemetry-cloud-monitoring-exporter";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

const otelEnabled = process.env.JUSTFIXIT_OTEL_ENABLED !== "false";
const sentryEnabled = process.env.JUSTFIXIT_SENTRY_ENABLED !== "false";

if (sentryEnabled && process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || "development",
    release: `mcp-server@${process.env.SENTRY_RELEASE || process.env.npm_package_version || "0.1.0"}`,
    tracesSampleRate: 1.0,
    sendDefaultPii: false,
  });
}

let sdk: NodeSDK | undefined;

if (otelEnabled && process.env.GCP_PROJECT_ID) {
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "mcp-server",
    [ATTR_SERVICE_VERSION]: process.env.OTEL_SERVICE_VERSION || "0.1.0",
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
