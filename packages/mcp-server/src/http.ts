/**
 * @justfixit/mcp-server — HTTP entry point
 *
 * Starts the MCP server with Streamable HTTP transport.
 * Use `pnpm --filter @justfixit/mcp-server start:http` or `node dist/http.js` to launch.
 *
 * Configuration via environment variables:
 *   JUSTFIXIT_API_URL             — explicit Repair API URL (or JUSTFIXIT_USE_HOSTED_API=true)
 *   JUSTFIXIT_MCP_HTTP_AUTH_TOKEN — required inbound Bearer token (min 32 chars)
 *   JUSTFIXIT_MCP_ALLOWED_HOSTS   — optional extra allowed Host header hostnames
 *   JUSTFIXIT_MCP_ALLOWED_ORIGINS — optional extra allowed browser Origin values
 *   JUSTFIXIT_PORT                        — port to listen on (falls back to PORT, default: 3001)
 *   PORT                                  — fallback HTTP port (e.g. Cloud Run PORT=8080)
 *   JUSTFIXIT_HOST                        — host to bind to (default: 127.0.0.1)
 *   JUSTFIXIT_ENABLE_SESSIONS             — enable stateful sessions (default: true)
 *   JUSTFIXIT_TLS_CERT                    — path to TLS certificate (PEM), required for non-localhost
 *   JUSTFIXIT_TLS_KEY                     — path to TLS private key (PEM), required for non-localhost
 *   JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY — set to "true" behind a TLS-terminating reverse proxy
 *                                           (requires JUSTFIXIT_MCP_HTTP_AUTH_TOKEN and
 *                                           JUSTFIXIT_MCP_ALLOWED_HOSTS)
 *
 * SECURITY:
 * - Inbound Bearer authentication (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, >= 32 chars)
 *   is mandatory on every `/mcp` request.
 * - `Host` and `Origin` headers are strictly validated to block DNS rebinding
 *   and unauthorized cross-origin requests.
 * - In-band MCP elicitation is disabled on HTTP transport so an HTTP caller
 *   cannot self-approve `justfixit_execute_fix`.
 * - Non-loopback bind addresses require `JUSTFIXIT_TLS_CERT` and `JUSTFIXIT_TLS_KEY`,
 *   or `JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY=true` paired with both
 *   `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` and `JUSTFIXIT_MCP_ALLOWED_HOSTS`.
 *
 * Endpoints:
 *   POST /mcp     — MCP Streamable HTTP (JSON-RPC over HTTP + SSE, Bearer auth required)
 *   GET  /mcp     — SSE stream for server-initiated notifications (Bearer auth required)
 *   DELETE /mcp   — Terminate a session (Bearer auth required)
 *   GET  /health  — Liveness probe
 */

import "./observability.js";
import { shutdownObservability } from "./observability.js";
import { loadConfig } from "./config.js";
import { startHttpServer } from "./server.js";

async function main() {
  // Force HTTP transport mode during config validation so missing/short
  // JUSTFIXIT_MCP_HTTP_AUTH_TOKEN fails closed immediately.
  const httpConfig = loadConfig({ ...process.env, JUSTFIXIT_TRANSPORT: "http" });

  const handle = await startHttpServer(httpConfig);

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.error(`[justfixit] Received ${signal}, shutting down...`);
    await shutdownObservability();
    await handle.close();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[justfixit] Fatal error:", err);
  process.exit(1);
});
