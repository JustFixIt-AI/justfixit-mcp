/**
 * @justfixit/mcp-server — HTTP entry point
 *
 * Starts the MCP server with Streamable HTTP transport.
 * Use `npm run start:http` or `node dist/http.js` to launch.
 *
 * Configuration via environment variables:
 *   JUSTFIXIT_PORT            — port to listen on (default: 3001)
 *   JUSTFIXIT_HOST            — host to bind to (default: 127.0.0.1)
 *   JUSTFIXIT_ENABLE_SESSIONS — enable stateful sessions (default: true)
 *   JUSTFIXIT_TLS_CERT        — path to TLS certificate (PEM), required for non-localhost
 *   JUSTFIXIT_TLS_KEY         — path to TLS private key (PEM), required for non-localhost
 *
 * SECURITY: When JUSTFIXIT_HOST is set to a non-loopback address (anything
 * other than localhost, 127.0.0.1, or ::1), JUSTFIXIT_TLS_CERT and
 * JUSTFIXIT_TLS_KEY must be set. The server refuses to start over plain
 * HTTP on network-accessible interfaces to prevent credential interception.
 *
 * Endpoints:
 *   POST /mcp     — MCP Streamable HTTP (JSON-RPC over HTTP + SSE)
 *   GET  /mcp     — SSE stream for server-initiated notifications
 *   DELETE /mcp   — Terminate a session
 *   GET  /health  — Liveness probe
 */

import "./observability.js";
import { shutdownObservability } from "./observability.js";
import { loadConfig } from "./config.js";
import { startHttpServer } from "./server.js";

async function main() {
  const config = loadConfig();

  // Force HTTP transport mode regardless of env — this is the HTTP entry point
  const httpConfig = { ...config, transport: "http" as const };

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
