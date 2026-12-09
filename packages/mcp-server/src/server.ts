/**
 * @justfixit/mcp-server — MCP Server setup and lifecycle
 *
 * Registers 6 tools with the Model Context Protocol and dispatches
 * incoming tool calls to the appropriate handlers.
 *
 * Supports two transport modes:
 * - stdio: for subprocess/CLI usage (default, backward compatible)
 * - http: Streamable HTTP transport for remote/browser-based clients
 */

import { createServer as createHttpServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig, isLoopbackAddress, type ServerConfig } from "./config.js";
import { RateLimiter } from "./auth.js";
import { captureMcpError } from "./observability.js";

import { handleDiagnose } from "./tools/diagnose.js";
import { handleGetFix } from "./tools/get-fix.js";
import { handleExecuteFix, type ElicitResult } from "./tools/execute-fix.js";
import { handleReportOutcome } from "./tools/report-outcome.js";
import { handleSearch } from "./tools/search.js";
import { handleHealth } from "./tools/health.js";

// ─── Create and configure the MCP server ─────────────────────────

export function createServer(
  config: ServerConfig = loadConfig(),
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  sharedRateLimiter?: RateLimiter,
) {
  const rateLimiter = sharedRateLimiter ?? new RateLimiter(config.rateLimitPerMinute);

  const server = new McpServer({
    name: "justfixit",
    version: "0.1.0",
  });

  // ── Tool 1: justfixit_diagnose ──────────────────────────────────

  server.tool(
    "justfixit_diagnose",
    "Diagnose system problems. Accepts a structured system state snapshot and returns identified problems with confidence scores.",
    {
      system_state: z.object({
        os: z.object({
          platform: z.enum(["windows", "macos", "linux"]),
          version: z.string(),
          build: z.string().optional(),
          arch: z.enum(["x64", "arm64"]),
        }),
        hardware: z.object({
          cpu: z.string(),
          ram_gb: z.number(),
          gpu: z.string().optional(),
          manufacturer: z.string().optional(),
          model: z.string().optional(),
        }),
        software: z.array(z.object({ name: z.string(), version: z.string(), publisher: z.string().optional() })),
        services: z.array(
          z.object({
            name: z.string(),
            status: z.enum(["running", "stopped", "disabled", "unknown"]),
            start_type: z.enum(["automatic", "manual", "disabled"]).optional(),
          }),
        ),
        processes: z.array(
          z.object({ name: z.string(), pid: z.number(), cpu_percent: z.number().optional(), memory_mb: z.number().optional() }),
        ),
        errors: z.array(
          z.object({
            source: z.string(),
            code: z.string().optional(),
            message: z.string(),
            timestamp: z.string(),
            severity: z.enum(["info", "warning", "error", "critical"]),
          }),
        ),
        network: z.object({
          connected: z.boolean(),
          adapters: z.array(
            z.object({
              name: z.string(),
              type: z.enum(["ethernet", "wifi", "vpn", "other"]),
              status: z.enum(["connected", "disconnected"]),
              ip_address: z.string().optional(),
            }),
          ),
          dns_servers: z.array(z.string()).optional(),
        }),
        disk: z.array(
          z.object({
            drive: z.string(),
            total_gb: z.number(),
            free_gb: z.number(),
            filesystem: z.string(),
            health: z.enum(["healthy", "warning", "critical"]).optional(),
          }),
        ),
        symptoms: z.array(z.string()),
      }),
    },
    async ({ system_state }) => {
      return await handleDiagnose({ system_state }, config, rateLimiter, fetchFn) as unknown as CallToolResult;
    },
  );

  // ── Tool 2: justfixit_get_fix ───────────────────────────────────

  server.tool(
    "justfixit_get_fix",
    "Get the best fix for a diagnosed problem. Returns a JFX package with risk score, success rate, and alternatives.",
    {
      problem_id: z.string().describe("The problem ID from a diagnose result."),
      system_profile: z
        .object({
          platform: z.string().optional(),
          arch: z.string().optional(),
        })
        .optional()
        .describe("Optional system profile for better matching."),
      tier_preference: z
        .enum(["vendor_only", "community", "experimental"])
        .optional()
        .describe("Preferred package tier."),
    },
    async (params) => {
      return await handleGetFix(params, config, rateLimiter, fetchFn) as unknown as CallToolResult;
    },
  );

  // ── Tool 3: justfixit_execute_fix ───────────────────────────────
  // Uses MCP elicitation to obtain real user consent before execution.
  // The user sees a confirmation dialog — no more trusting the agent
  // to pass user_confirmed=true.

  server.tool(
    "justfixit_execute_fix",
    "Execute a fix package on the user's system. User consent is obtained via a confirmation dialog before any changes are made. Validates package signature and delegates to the local repair agent.",
    {
      package_id: z.string().describe("The ID of the JFX package to execute."),
      package_version: z.string().describe("The version of the JFX package."),
      confirmation_token: z
        .string()
        .optional()
        .describe("Single-use server-issued confirmation token returned by justfixit_get_fix."),
    },
    async (params) => {
      // Build elicitation function that requests consent from the user
      // through the MCP protocol's elicitation UI.
      const elicitConsent = async (p: { package_id: string; package_version: string }) => {
        return (server as unknown as { server: { elicitInput: (opts: Record<string, unknown>) => Promise<ElicitResult> } }).server.elicitInput({
          message: [
            `justfixit.AI wants to execute a repair on your system.`,
            ``,
            `Fix: ${p.package_id} v${p.package_version}`,
            ``,
            `Before proceeding:`,
            `• A system snapshot will be created (you can roll back)`,
            `• The fix package signature will be verified`,
            `• System health will be monitored throughout`,
            ``,
            `Do you approve this fix?`,
          ].join("\n"),
          requestedSchema: {
            type: "object" as const,
            properties: {
              confirm_execution: {
                type: "boolean" as const,
                title: "I approve this fix",
                description:
                  "Check this box to confirm you want to execute this fix. A snapshot will be created before any changes.",
              },
            },
            required: ["confirm_execution"],
          },
        });
      };

      return await handleExecuteFix(params, config, rateLimiter, fetchFn, undefined, elicitConsent) as unknown as CallToolResult;
    },
  );

  // ── Tool 4: justfixit_report_outcome ────────────────────────────

  server.tool(
    "justfixit_report_outcome",
    "Report the outcome of a fix execution. Sends anonymized results to the learning engine.",
    {
      fix_id: z.string().describe("The fix package ID."),
      execution_id: z.string().optional().describe("The execution ID from execute_fix result."),
      problem_id: z.string().optional().describe("The problem ID from the diagnosis."),
      outcome: z.enum(["success", "failure", "partial", "rollback"]).describe("The outcome of the fix."),
      health_delta: z.number().describe("Change in system health score after the fix."),
      execution_time_seconds: z.number().nonnegative().optional().describe("How long the fix took, in seconds."),
    },
    async (params) => {
      return await handleReportOutcome(params, config, rateLimiter, fetchFn) as unknown as CallToolResult;
    },
  );

  // ── Tool 5: justfixit_search ────────────────────────────────────

  server.tool(
    "justfixit_search",
    "Search the fix repository for packages matching a keyword or description.",
    {
      query: z.string().describe("Search query (keyword or natural language)."),
      platform: z.string().optional().describe("Filter by platform."),
      tier: z.string().optional().describe("Filter by tier."),
      min_score: z.number().min(0).max(1).optional().describe("Minimum relevance score (0-1)."),
      limit: z.number().int().positive().max(100).optional().describe("Max results (default 10, max 100)."),
    },
    async (params) => {
      return await handleSearch(params, config, rateLimiter, fetchFn) as unknown as CallToolResult;
    },
  );

  // ── Tool 6: justfixit_get_system_health ─────────────────────────

  server.tool(
    "justfixit_get_system_health",
    "Get the current system health score and key metrics.",
    {
      metrics: z.array(z.string()).optional().describe("Optional list of specific metric names to retrieve."),
    },
    async (params) => {
      return await handleHealth(params, config, rateLimiter, fetchFn) as unknown as CallToolResult;
    },
  );

  return { server, rateLimiter };
}

// ─── CORS headers for browser-based MCP clients ──────────────────

/**
 * SECURITY: Trusted origins for CORS. Wildcard "*" was replaced to prevent
 * malicious websites from making cross-origin requests to a locally-running
 * MCP server and invoking tools on the user's behalf.
 *
 * When running in local mode, the server binds to 127.0.0.1 and only
 * same-origin requests are expected. For cloud/dashboard access, specific
 * origins are allowlisted.
 */
const ALLOWED_ORIGINS = new Set([
  "https://app.justfixit.ai",
  "https://dashboard.justfixit.ai",
  "https://staging.justfixit.ai",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
  "http://127.0.0.1:5173",
]);

const STATIC_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, mcp-session-id, Last-Event-ID, mcp-protocol-version",
  "Access-Control-Expose-Headers": "mcp-session-id",
};

function setCorsHeaders(res: ServerResponse, req?: IncomingMessage): void {
  for (const [key, value] of Object.entries(STATIC_CORS_HEADERS)) {
    res.setHeader(key, value);
  }

  const origin = req?.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  // If origin is not in allowlist, no Access-Control-Allow-Origin header
  // is set, so the browser will block the response (CORS policy).
}

// ─── HTTP transport: Streamable HTTP server ──────────────────────

export interface HttpServerHandle {
  /** The underlying Node.js HTTP server */
  httpServer: Server;
  /** The MCP server instance */
  mcpServer: McpServer;
  /** The Streamable HTTP transport instance */
  transport: StreamableHTTPServerTransport;
  /** The rate limiter */
  rateLimiter: RateLimiter;
  /** Gracefully shut down the server */
  close: () => Promise<void>;
}

/**
 * SECURITY: Enforce TLS when binding to non-loopback interfaces.
 *
 * Plain HTTP is only acceptable for local development (localhost/127.0.0.1/::1).
 * Any non-loopback bind address MUST have TLS configured to prevent
 * credential exposure and MITM attacks on the network.
 *
 * Throws with a clear message if the configuration is insecure.
 */
export function validateTlsRequirement(config: ServerConfig): void {
  if (isLoopbackAddress(config.host)) {
    return;
  }

  if (!config.tls) {
    throw new Error(
      `[justfixit] SECURITY: Refusing to start HTTP server on non-loopback ` +
      `address "${config.host}" without TLS. Plain HTTP exposes MCP traffic ` +
      `(including API keys and tool calls) to network interception.\n\n` +
      `To fix this, either:\n` +
      `  1. Bind to localhost (set JUSTFIXIT_HOST=127.0.0.1)\n` +
      `  2. Configure TLS (set JUSTFIXIT_TLS_CERT and JUSTFIXIT_TLS_KEY)\n`,
    );
  }

  if (!config.tls.certPath.trim()) {
    throw new Error(
      `[justfixit] SECURITY: TLS cert path is empty. ` +
      `Set JUSTFIXIT_TLS_CERT to the path of your PEM certificate file.`,
    );
  }
  if (!config.tls.keyPath.trim()) {
    throw new Error(
      `[justfixit] SECURITY: TLS key path is empty. ` +
      `Set JUSTFIXIT_TLS_KEY to the path of your PEM private key file.`,
    );
  }
}

/** Hard cap on concurrent stateful MCP HTTP sessions. */
export const MAX_ACTIVE_SESSIONS = 1000;

/** A session with no request for this long is closed and evicted. */
export const MCP_SESSION_IDLE_TTL_MS = 15 * 60_000;

/** How often the idle-session sweep runs. */
export const MCP_SESSION_SWEEP_INTERVAL_MS = 60_000;

/**
 * At the session cap, the least-recently-used session may be evicted to admit a
 * new `initialize`, but only if it has been idle at least this long. A flood of
 * unused sessions therefore cannot lock out new clients for longer than this, and
 * a session that keeps sending requests is never the one evicted.
 */
export const MCP_SESSION_MIN_IDLE_BEFORE_EVICTION_MS = 60_000;

/**
 * Start the MCP server with Streamable HTTP transport.
 *
 * Creates a Node.js HTTP(S) server that routes `/mcp` to the MCP
 * StreamableHTTPServerTransport and handles CORS preflight.
 * Also provides a `/health` endpoint for liveness probes.
 *
 * SECURITY: When binding to a non-loopback address, TLS is mandatory.
 * The server refuses to start without valid JUSTFIXIT_TLS_CERT and
 * JUSTFIXIT_TLS_KEY configuration. For localhost development, plain
 * HTTP is permitted.
 */
export async function startHttpServer(
  config: ServerConfig = loadConfig(),
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<HttpServerHandle> {
  validateTlsRequirement(config);

  const { server: mcpServer, rateLimiter } = createServer(config, fetchFn);

  // Primary transport for stateless mode (enableSessions=false) and backward-compatible handle.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  if (!config.enableSessions) {
    await mcpServer.connect(transport);
  }

  // Per-session transports when enableSessions=true so concurrent and sequential
  // MCP clients each get an isolated StreamableHTTPServerTransport session.
  const sessions = new Map<
    string,
    { server: McpServer; transport: StreamableHTTPServerTransport; lastSeen: number }
  >();

  /** Removes a session from the table and closes its transport (best effort). */
  const evictSession = (sid: string): void => {
    const entry = sessions.get(sid);
    if (!entry) return;
    sessions.delete(sid);
    entry.transport.close().catch(() => {
      /* already closed */
    });
  };

  /** Evicts every session idle for longer than `MCP_SESSION_IDLE_TTL_MS`. */
  const sweepIdleSessions = (now: number = Date.now()): void => {
    for (const [sid, entry] of sessions) {
      if (now - entry.lastSeen > MCP_SESSION_IDLE_TTL_MS) {
        evictSession(sid);
      }
    }
  };

  /** Marks a session as active. */
  const touchSession = (sid: string): void => {
    const entry = sessions.get(sid);
    if (entry) entry.lastSeen = Date.now();
  };

  const sweepTimer = config.enableSessions
    ? setInterval(() => sweepIdleSessions(), MCP_SESSION_SWEEP_INTERVAL_MS)
    : undefined;
  sweepTimer?.unref?.();

  const useTls = !!config.tls;
  const protocol = useTls ? "https" : "http";

  const requestHandler = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", `${protocol}://${req.headers.host ?? "localhost"}`);

      // CORS preflight
      if (req.method === "OPTIONS") {
        setCorsHeaders(res, req);
        res.writeHead(204);
        res.end();
        return;
      }

      // Health check endpoint
      if (url.pathname === "/health") {
        setCorsHeaders(res, req);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            transport: protocol,
            sessionId: transport.sessionId ?? null,
            activeSessions: sessions.size,
          }),
        );
        return;
      }

      // MCP endpoint — delegate to StreamableHTTPServerTransport
      if (url.pathname === "/mcp") {
        setCorsHeaders(res, req);

        const rawSessionHeader = req.headers["mcp-session-id"];
        const sessionId =
          typeof rawSessionHeader === "string" ? rawSessionHeader.trim() : undefined;

        // Parse body for POST requests
        if (req.method === "POST") {
          // SECURITY: Limit request body to 1 MB to prevent memory exhaustion DoS.
          const MAX_BODY_BYTES = 1_048_576;
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let aborted = false;
          for await (const chunk of req) {
            const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
            totalBytes += buf.length;
            if (totalBytes > MAX_BODY_BYTES) {
              aborted = true;
              break;
            }
            chunks.push(buf);
          }
          if (aborted) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Request body too large (max 1 MB)" }));
            return;
          }
          const bodyStr = Buffer.concat(chunks).toString("utf-8");
          let parsedBody: unknown;
          try {
            parsedBody = JSON.parse(bodyStr);
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Invalid JSON" }));
            return;
          }

          if (!config.enableSessions) {
            await transport.handleRequest(req, res, parsedBody);
            return;
          }

          if (sessionId) {
            sweepIdleSessions();
            const existing = sessions.get(sessionId);
            if (!existing) {
              res.writeHead(404, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  error: { code: -32001, message: "Session not found" },
                  id: null,
                }),
              );
              return;
            }
            touchSession(sessionId);
            await existing.transport.handleRequest(req, res, parsedBody);
            touchSession(sessionId);
            return;
          }

          // New stateful session (e.g. initialize): enforce session cap and share
          // the server-wide rateLimiter (no per-session RateLimiter timer leaks).
          // Idle TTL sweep first; then, at the cap, evict the least-recently-used
          // session if it has been idle long enough (unused-session floods expire).
          const now = Date.now();
          sweepIdleSessions(now);
          if (sessions.size >= MAX_ACTIVE_SESSIONS) {
            let lruId: string | undefined;
            let lruSeen = Number.POSITIVE_INFINITY;
            for (const [sid, entry] of sessions) {
              if (entry.lastSeen < lruSeen) {
                lruSeen = entry.lastSeen;
                lruId = sid;
              }
            }
            if (lruId !== undefined && now - lruSeen >= MCP_SESSION_MIN_IDLE_BEFORE_EVICTION_MS) {
              evictSession(lruId);
            }
          }
          if (sessions.size >= MAX_ACTIVE_SESSIONS) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Maximum concurrent sessions reached" },
                id: null,
              }),
            );
            return;
          }

          const isInitRequest =
            parsedBody &&
            typeof parsedBody === "object" &&
            !Array.isArray(parsedBody) &&
            (parsedBody as Record<string, unknown>).method === "initialize";
          if (!isInitRequest) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Missing mcp-session-id header for non-initialize request" },
                id: null,
              }),
            );
            return;
          }

          const sessionServer = createServer(config, fetchFn, rateLimiter).server;
          const sessionTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sid) => {
              sessions.set(sid, {
                server: sessionServer,
                transport: sessionTransport,
                lastSeen: Date.now(),
              });
            },
          });
          sessionTransport.onclose = () => {
            if (sessionTransport.sessionId) {
              sessions.delete(sessionTransport.sessionId);
            }
          };
          await sessionServer.connect(sessionTransport);
          await sessionTransport.handleRequest(req, res, parsedBody);
          if (!sessionTransport.sessionId) {
            await sessionTransport.close();
          }
          return;
        }

        // GET and DELETE
        if (!config.enableSessions) {
          await transport.handleRequest(req, res);
          return;
        }

        if (!sessionId || !sessions.has(sessionId)) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32001, message: "Session not found" },
              id: null,
            }),
          );
          return;
        }

        const existing = sessions.get(sessionId)!;
        touchSession(sessionId);
        // A long-lived GET (SSE) stream counts as activity again when it closes.
        res.once("close", () => touchSession(sessionId));
        await existing.transport.handleRequest(req, res);
        if (req.method === "DELETE") {
          sessions.delete(sessionId);
        }
        return;
      }

      // 404 for all other paths
      setCorsHeaders(res, req);
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      captureMcpError(err, { path: req.url ?? "/", method: req.method ?? "UNKNOWN" });
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };

  let httpServer: Server;
  if (useTls) {
    const tlsOptions = {
      cert: readFileSync(config.tls!.certPath),
      key: readFileSync(config.tls!.keyPath),
    };
    httpServer = createHttpsServer(tlsOptions, requestHandler);
  } else {
    httpServer = createHttpServer(requestHandler);
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => {
      resolve();
    });
  });

  if (config.logLevel === "debug" || config.logLevel === "info") {
    console.error(
      `[justfixit] MCP server started (transport=${protocol}, host=${config.host}, port=${config.port}, ` +
        `sessions=${config.enableSessions}, mode=${config.mode}, api=${config.apiUrl})`,
    );
  }

  const close = async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    for (const { transport: sessionTransport } of sessions.values()) {
      await sessionTransport.close();
    }
    sessions.clear();
    rateLimiter.destroy();
    await transport.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return { httpServer, mcpServer, transport, rateLimiter, close };
}

// ─── Stdio transport: main entry point ───────────────────────────

/**
 * Start the MCP server over stdio using validated environment configuration.
 */
export async function startStdioServer(config: ServerConfig = loadConfig()): Promise<void> {
  const { server } = createServer(config);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  if (config.logLevel === "debug" || config.logLevel === "info") {
    console.error(`[justfixit] MCP server started (transport=stdio, mode=${config.mode}, api=${config.apiUrl})`);
  }
}

// Run when executed directly (not imported)
const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("/server.js") || process.argv[1].endsWith("/server.ts"));

if (isMain) {
  startStdioServer().catch((err) => {
    console.error("[justfixit] Fatal error:", err);
    process.exit(1);
  });
}
