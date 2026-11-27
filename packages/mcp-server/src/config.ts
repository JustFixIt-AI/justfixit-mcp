/**
 * @justfixit/mcp-server — Server configuration
 *
 * Environment-based configuration supporting local and cloud deployment modes.
 */

import { MAX_AUTOMATIC_RETRIES } from "./retry.js";

export type DeploymentMode = "local" | "cloud";
export type LogLevel = "debug" | "info" | "warn" | "error";
export type TransportMode = "stdio" | "http";

export interface TlsConfig {
  /** Path to TLS certificate file (PEM) */
  certPath: string;
  /** Path to TLS private key file (PEM) */
  keyPath: string;
}

export interface ServerConfig {
  apiUrl: string;
  apiKey: string;
  mode: DeploymentMode;
  logLevel: LogLevel;
  requestTimeoutMs: number;
  rateLimitPerMinute: number;
  /** Additional attempts after the initial request; 0 disables retries, maximum 10 (default 3). */
  maxRetries: number;
  /** Base delay in ms for retry backoff (default 1000) */
  retryBaseDelayMs: number;
  /** Max entries in diagnostic/search cache (default 100) */
  cacheMaxEntries: number;
  /** Cache TTL in ms (default 300000 = 5 min) */
  cacheTtlMs: number;
  /** Max items in offline queue (default 50) */
  queueMaxSize: number;
  /** Transport mode: "stdio" for subprocess usage, "http" for Streamable HTTP (default: "stdio") */
  transport: TransportMode;
  /** Port for HTTP transport (default: 3001) */
  port: number;
  /** Host to bind HTTP transport to (default: "127.0.0.1") */
  host: string;
  /** Enable stateful sessions for HTTP transport (default: true) */
  enableSessions: boolean;
  /** TLS configuration for HTTPS. Required when binding to non-loopback interfaces. */
  tls?: TlsConfig;
}

const DEFAULTS: Omit<ServerConfig, "apiKey"> = {
  apiUrl: "https://api.justfixit.ai",
  mode: "local",
  logLevel: "info",
  requestTimeoutMs: 30_000,
  rateLimitPerMinute: 100,
  maxRetries: 3,
  retryBaseDelayMs: 1_000,
  cacheMaxEntries: 100,
  cacheTtlMs: 5 * 60 * 1_000,
  queueMaxSize: 50,
  transport: "stdio",
  port: 3001,
  host: "127.0.0.1",
  enableSessions: true,
};

/**
 * SECURITY: Allowlisted API URL hostnames to prevent SSRF (CVE-2026-26118 pattern).
 * The MCP server sends Bearer tokens to config.apiUrl — if an attacker controls
 * the URL, they receive the API key. Only trusted hostnames are permitted.
 */
const ALLOWED_API_HOSTS = [
  "api.justfixit.ai",
  "api.staging.justfixit.ai",
  "api.dev.justfixit.ai",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
];

/**
 * Validate the explicit API destination before sending authentication tokens.
 * Invalid configuration throws instead of silently selecting another origin.
 */
export function validateApiUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid JUSTFIXIT_API_URL: expected an absolute HTTP(S) URL");
  }

  const hostname = parsed.hostname;
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0";
  if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
    throw new Error("Invalid JUSTFIXIT_API_URL: remote hosts require HTTPS; local hosts support HTTP or HTTPS");
  }
  if (!ALLOWED_API_HOSTS.includes(hostname)) {
    throw new Error("Invalid JUSTFIXIT_API_URL: hostname is not allowed; use an approved JustFixIt host or local API");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Invalid JUSTFIXIT_API_URL: URL credentials are not supported; configure authentication separately");
  }

  return url.replace(/\/+$/, "");
}

/**
 * Returns true if the given host is a loopback address (localhost, 127.0.0.1, ::1).
 * Plain HTTP is only allowed on loopback — non-loopback requires TLS.
 */
export function isLoopbackAddress(host: string): boolean {
  const normalized = host.toLowerCase().trim();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

/**
 * Load configuration from environment variables with sensible defaults.
 * The only truly required value at startup is the API key, but the server
 * can start without one and reject requests later via the auth layer.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const rawApiUrl = env.JUSTFIXIT_API_URL ?? DEFAULTS.apiUrl;

  const tlsCert = env.JUSTFIXIT_TLS_CERT;
  const tlsKey = env.JUSTFIXIT_TLS_KEY;
  const tls: TlsConfig | undefined =
    tlsCert && tlsKey ? { certPath: tlsCert, keyPath: tlsKey } : undefined;

  return {
    apiUrl: validateApiUrl(rawApiUrl),
    apiKey: env.JUSTFIXIT_API_KEY ?? "",
    mode: parseMode(env.JUSTFIXIT_MODE),
    logLevel: parseLogLevel(env.JUSTFIXIT_LOG_LEVEL),
    requestTimeoutMs: parsePositiveInt(env.JUSTFIXIT_REQUEST_TIMEOUT_MS, DEFAULTS.requestTimeoutMs),
    rateLimitPerMinute: parsePositiveInt(env.JUSTFIXIT_RATE_LIMIT, DEFAULTS.rateLimitPerMinute),
    maxRetries: parseRetryCount(env.JUSTFIXIT_MAX_RETRIES),
    retryBaseDelayMs: parsePositiveInt(env.JUSTFIXIT_RETRY_BASE_DELAY_MS, DEFAULTS.retryBaseDelayMs),
    cacheMaxEntries: parsePositiveInt(env.JUSTFIXIT_CACHE_MAX_ENTRIES, DEFAULTS.cacheMaxEntries),
    cacheTtlMs: parsePositiveInt(env.JUSTFIXIT_CACHE_TTL_MS, DEFAULTS.cacheTtlMs),
    queueMaxSize: parsePositiveInt(env.JUSTFIXIT_QUEUE_MAX_SIZE, DEFAULTS.queueMaxSize),
    transport: parseTransport(env.JUSTFIXIT_TRANSPORT),
    port: parsePort(env.JUSTFIXIT_PORT),
    host: env.JUSTFIXIT_HOST ?? DEFAULTS.host,
    enableSessions: parseBool(env.JUSTFIXIT_ENABLE_SESSIONS, DEFAULTS.enableSessions),
    tls,
  };
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULTS.port;
  const normalized = value.trim();
  const port = /^\d+$/.test(normalized) ? Number(normalized) : NaN;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid JUSTFIXIT_PORT: expected decimal digits for a port from 1 to 65535");
  }
  return port;
}

function parseMode(value: string | undefined): DeploymentMode {
  if (value === "local" || value === "cloud") return value;
  return DEFAULTS.mode;
}

function parseLogLevel(value: string | undefined): LogLevel {
  if (value === "debug" || value === "info" || value === "warn" || value === "error") return value;
  return DEFAULTS.logLevel;
}

function parseTransport(value: string | undefined): TransportMode {
  if (value === "stdio" || value === "http") return value;
  return DEFAULTS.transport;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseRetryCount(value: string | undefined): number {
  if (value === undefined) return DEFAULTS.maxRetries;
  const normalized = value.trim();
  const n = Number(normalized);
  if (/^\d+$/.test(normalized) && Number.isSafeInteger(n) && n <= MAX_AUTOMATIC_RETRIES) return n;
  console.error(`[justfixit] Invalid JUSTFIXIT_MAX_RETRIES; expected 0 through ${MAX_AUTOMATIC_RETRIES}. Using default ${DEFAULTS.maxRetries} retries.`);
  return DEFAULTS.maxRetries;
}
