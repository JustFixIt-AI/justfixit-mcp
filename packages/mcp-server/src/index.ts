#!/usr/bin/env node
/**
 * @justfixit/mcp-server — Public API surface & `justfixit-mcp` CLI binary entrypoint.
 *
 * When imported as a library, exports server factories, config validators, and
 * tool handlers with zero side effects. When executed directly (for example via
 * `justfixit-mcp` or `node dist/index.js`), launches the stdio MCP server.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startStdioServer } from "./server.js";

// Server
export {
  createServer,
  startHttpServer,
  startStdioServer,
  validateTlsRequirement,
  validateHttpAuthRequirement,
  verifyBearerAuthorization,
  validateHostHeader,
  buildAllowedHostHeaderSet,
  type CreateServerOptions,
  type HttpServerHandle,
} from "./server.js";

// Config
export {
  HOSTED_API_URL,
  MIN_HTTP_AUTH_TOKEN_LENGTH,
  MIN_HTTP_AUTH_TOKEN_UNIQUE_CHARS,
  loadConfig,
  parseAllowedApiHosts,
  parseAllowedHttpHosts,
  parseAllowedOrigins,
  parseHttpAuthToken,
  validateApiUrl,
  isLoopbackAddress,
  type ServerConfig,
  type TlsConfig,
  type DeploymentMode,
  type LogLevel,
  type TransportMode,
} from "./config.js";

// Auth
export { validateApiKey, authHeaders, authHeadersSync, clearTokenCache, exchangeApiKeyForToken, RateLimiter, type AuthResult } from "./auth.js";

// Cache
export { LruCache, cacheKey, type CacheConfig } from "./cache.js";

// Retry
export { fetchWithRetry, type RetryConfig } from "./retry.js";

// Offline queue
export { OfflineQueue, type QueueConfig, type QueuedItem } from "./queue.js";

// Audit
export { AuditLog, maskApiKey, sanitizeInput, type AuditEntry, type AuditConfig } from "./audit.js";

// Tool handlers
export { handleDiagnose, DiagnoseInputSchema, SystemStateSchema } from "./tools/diagnose.js";
export { handleGetFix, GetFixInputSchema } from "./tools/get-fix.js";
export {
  handleExecuteFix,
  ExecuteFixInputSchema,
  buildExecuteFixElicitationRequest,
  type ElicitConsentFn,
  type ElicitResult,
  type OutOfBandApprovalResult,
  type OutOfBandApprovalVerifier,
  type ExecuteFixConsentOptions,
} from "./tools/execute-fix.js";
export { handleReportOutcome, ReportOutcomeInputSchema } from "./tools/report-outcome.js";
export { handleSearch, SearchInputSchema } from "./tools/search.js";
export { handleHealth, HealthInputSchema } from "./tools/health.js";

// Tool definitions (for programmatic registration)
export { diagnoseToolDefinition } from "./tools/diagnose.js";
export { getFixToolDefinition } from "./tools/get-fix.js";
export { executeFixToolDefinition } from "./tools/execute-fix.js";
export { reportOutcomeToolDefinition } from "./tools/report-outcome.js";
export { searchToolDefinition } from "./tools/search.js";
export { healthToolDefinition } from "./tools/health.js";

function isMainModule(argv1: string | undefined, metaUrl: string): boolean {
  if (!argv1) {
    return false;
  }
  const canonical = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  const a = canonical(argv1);
  const b = canonical(fileURLToPath(metaUrl));
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (typeof process !== "undefined" && isMainModule(process.argv[1], import.meta.url)) {
  startStdioServer().catch((err) => {
    console.error("[justfixit] Fatal error:", err);
    process.exit(1);
  });
}
