/**
 * @justfixit/mcp-server — Public API surface
 */

// Server
export { createServer, startHttpServer, validateTlsRequirement, type HttpServerHandle } from "./server.js";

// Config
export { loadConfig, validateApiUrl, isLoopbackAddress, type ServerConfig, type TlsConfig, type DeploymentMode, type LogLevel, type TransportMode } from "./config.js";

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
export { handleExecuteFix, ExecuteFixInputSchema, type ElicitConsentFn, type ElicitResult } from "./tools/execute-fix.js";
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
