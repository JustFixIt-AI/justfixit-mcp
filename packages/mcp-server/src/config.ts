/**
 * @justfixit/mcp-server — Server configuration
 *
 * Environment-based configuration supporting local, self-hosted, and hosted
 * cloud deployment modes with fail-closed API destination and inbound HTTP
 * transport validation.
 *
 * Security invariants:
 * - `JUSTFIXIT_API_URL` is required explicitly; unset config refuses to default
 *   silently to the hosted JustFixIt API unless `JUSTFIXIT_USE_HOSTED_API=true`
 * is explicitly set.
 * - Destination hostnames are validated against a strict allowlist plus optional
 *   operator-configured `JUSTFIXIT_ALLOWED_API_HOSTS`. Unspecified addresses
 *   (`0.0.0.0`, `::`), cloud metadata / link-local endpoints, wildcards, and
 *   embedded URL credentials (`user:pass@host`) are rejected fail-closed, and
 * all off-loopback hosts require `https:`.
 * - Streamable HTTP transport requires an inbound Bearer credential
 *   (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, minimum 32 characters, no whitespace),
 *   strict `Host` header validation (`JUSTFIXIT_MCP_ALLOWED_HOSTS`), and strict
 * `Origin` allowlisting (`JUSTFIXIT_MCP_ALLOWED_ORIGINS`).
 */

import * as path from "node:path";
import { MAX_AUTOMATIC_RETRIES } from "./retry.js";

export type DeploymentMode = "local" | "cloud";
export type LogLevel = "debug" | "info" | "warn" | "error";
export type TransportMode = "stdio" | "http";

/** Minimum required length (in characters) for `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`. */
export const MIN_HTTP_AUTH_TOKEN_LENGTH = 32;

/** Minimum number of distinct characters required in `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` to reject trivial low-entropy strings. */
export const MIN_HTTP_AUTH_TOKEN_UNIQUE_CHARS = 10;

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
  /**
   * Opt-in flag indicating TLS is terminated by a trusted reverse proxy in front
   * of the HTTP listener (`JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY=true`).
   * Default `false`. Only permits binding non-loopback interfaces without local
   * PEM files when both `httpAuthToken` and `httpAllowedHosts` are configured.
   */
  trustTlsTerminatingProxy?: boolean;
  /**
   * Inbound Bearer token required on every `/mcp` HTTP request.
   * Must be at least 32 characters (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`).
   */
  httpAuthToken?: string;
  /**
   * Optional additional hostnames allowed in the HTTP `Host` header to
   * prevent DNS rebinding (`JUSTFIXIT_MCP_ALLOWED_HOSTS`).
   */
  httpAllowedHosts?: string[];
  /**
   * Optional additional browser origins allowed in the HTTP `Origin` header
   * (`JUSTFIXIT_MCP_ALLOWED_ORIGINS`).
   */
  httpAllowedOrigins?: string[];
  /**
   * Opt-in flag enabling optional peer-credential local agent IPC proposal
   * (`JUSTFIXIT_LOCAL_AGENT_IPC=true|1`). Even when enabled, the MCP server
   * only sends `propose_fix` and never executes fixes without on-device human consent.
   */
  localAgentIpc?: boolean;
  /**
   * Optional explicit Unix domain socket path for `justfixit-agent` IPC
   * (`JUSTFIXIT_LOCAL_AGENT_SOCKET`, defaults to `~/.justfixit/agent.sock`).
   */
  localAgentSocketPath?: string;
}

/** Explicit opt-in hosted API origin used only when `JUSTFIXIT_USE_HOSTED_API=true`. */
export const HOSTED_API_URL = "https://api.justfixit.ai";

const DEFAULTS: Omit<ServerConfig, "apiKey" | "apiUrl"> = {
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
 * SECURITY: Built-in allowlisted API URL hostnames to prevent SSRF (CVE-2026-26118 pattern).
 * The MCP server sends Bearer tokens to `config.apiUrl` — if an attacker controls
 * the URL, they receive the API key. Unspecified bind addresses (`0.0.0.0`, `::`)
 * are explicitly excluded; operators targeting self-hosted HTTPS backends add
 * hostnames via `JUSTFIXIT_ALLOWED_API_HOSTS`.
 */
const ALLOWED_API_HOSTS: readonly string[] = [
  "api.justfixit.ai",
  "api.staging.justfixit.ai",
  "api.dev.justfixit.ai",
  "localhost",
  "127.0.0.1",
  "::1",
];

const FORBIDDEN_API_HOSTNAMES = new Set<string>([
  "0.0.0.0",
  "::",
  "0:0:0:0:0:0:0:0",
  "::ffff:0:0",
  "::ffff:0.0.0.0",
  "169.254.169.254",
  "fd00:ec2::254",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.com",
  "instance-data",
]);

const IPV4_UNSPECIFIED_NET_RE = /^0\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const IPV4_LINK_LOCAL_RE = /^169\.254\.\d{1,3}\.\d{1,3}$/;
const IPV6_LINK_LOCAL_RE = /^fe[89ab][0-9a-f]:/i;
const IPV4_MAPPED_LINK_LOCAL_RE = /^::ffff:(?:169\.254\.\d{1,3}\.\d{1,3}|a9fe:[0-9a-f]{1,4})$/i;

function isAlibabaImdsIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  return (
    parts.length === 4 &&
    parts[0] === "100" &&
    parts[1] === "100" &&
    parts[2] === "100" &&
    parts[3] === "200"
  );
}

function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isForbiddenApiHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return (
    FORBIDDEN_API_HOSTNAMES.has(normalized) ||
    isAlibabaImdsIpv4(normalized) ||
    IPV4_UNSPECIFIED_NET_RE.test(normalized) ||
    IPV4_LINK_LOCAL_RE.test(normalized) ||
    IPV6_LINK_LOCAL_RE.test(normalized) ||
    IPV4_MAPPED_LINK_LOCAL_RE.test(normalized)
  );
}

function parseHostList(raw: string | undefined, envName: string): string[] {
  if (raw === undefined || raw.trim() === "") {
    return [];
  }

  const hosts: string[] = [];
  const seen = new Set<string>();

  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      throw new Error(
        `Invalid ${envName}: empty hostname entry in comma-separated list`,
      );
    }
    if (trimmed.includes("*")) {
      throw new Error(
        `Invalid ${envName}: wildcard hostnames are not permitted`,
      );
    }
    if (/[\s/@?#\\]/.test(trimmed)) {
      throw new Error(
        `Invalid ${envName}: expected bare hostnames without schemes, paths, or credentials`,
      );
    }

    const colonCount = (trimmed.match(/:/g) ?? []).length;
    let urlInput: string;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      urlInput = `https://${trimmed}`;
    } else if (colonCount >= 2) {
      urlInput = `https://[${trimmed}]`;
    } else if (colonCount === 1) {
      throw new Error(
        `Invalid ${envName}: hostnames must not include port numbers`,
      );
    } else {
      urlInput = `https://${trimmed}`;
    }

    let parsed: URL;
    try {
      parsed = new URL(urlInput);
    } catch {
      throw new Error(
        `Invalid ${envName}: contains a malformed hostname`,
      );
    }

    if (parsed.port !== "" || parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/") {
      throw new Error(
        `Invalid ${envName}: expected bare hostnames only`,
      );
    }

    const normalized = normalizeHostname(parsed.hostname);
    if (!normalized || normalized.endsWith(".")) {
      throw new Error(
        `Invalid ${envName}: contains a malformed hostname`,
      );
    }
    if (isForbiddenApiHost(normalized)) {
      throw new Error(
        `Invalid ${envName}: unspecified or private metadata hostnames are not permitted`,
      );
    }

    if (!seen.has(normalized)) {
      seen.add(normalized);
      hosts.push(normalized);
    }
  }

  return hosts;
}

/**
 * Parse and validate the comma-separated `JUSTFIXIT_ALLOWED_API_HOSTS` operator
 * allowlist.
 *
 * Normalizes hostnames to lowercase and fails closed on empty tokens, wildcards
 * (`*`), URLs/paths/ports/userinfo, unspecified addresses (`0.0.0.0`, `::`), and
 * cloud metadata / link-local hosts.
 *
 * @param raw Raw value of `JUSTFIXIT_ALLOWED_API_HOSTS`.
 * @returns Deduplicated array of normalized lowercase hostnames.
 * @throws Error without echoing secret-bearing values when any entry is invalid.
 */
export function parseAllowedApiHosts(raw: string | undefined): string[] {
  return parseHostList(raw, "JUSTFIXIT_ALLOWED_API_HOSTS");
}

/**
 * Parse and validate the comma-separated `JUSTFIXIT_MCP_ALLOWED_HOSTS` allowlist
 * for inbound HTTP `Host` header validation (DNS-rebinding protection).
 */
export function parseAllowedHttpHosts(raw: string | undefined): string[] {
  return parseHostList(raw, "JUSTFIXIT_MCP_ALLOWED_HOSTS");
}

/**
 * Parse and validate the comma-separated `JUSTFIXIT_MCP_ALLOWED_ORIGINS` list
 * for inbound HTTP `Origin` header validation.
 *
 * Security invariants:
 * - Rejects wildcards (`*`), empty entries, credentials, paths/queries/fragments,
 *   and forbidden/metadata hostnames.
 * - Requires `https:` for non-loopback origins (`http:` is permitted only for
 *   loopback `localhost`, `127.0.0.1`, or `[::1]`).
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === "") {
    return [];
  }

  const origins: string[] = [];
  const seen = new Set<string>();

  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: empty origin entry in comma-separated list",
      );
    }
    if (trimmed.includes("*")) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: wildcard origins are not permitted",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: expected absolute http(s) origin without path",
      );
    }
    if (parsed.username || parsed.password) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: origins must not include credentials",
      );
    }
    if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "" || trimmed.endsWith("/")) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: expected bare origin (scheme://host[:port]) without path, query, or trailing slash",
      );
    }
    const hostname = normalizeHostname(parsed.hostname);
    if (!hostname || isForbiddenApiHost(hostname)) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: unspecified or metadata hostnames are not permitted",
      );
    }
    const isLocal = isLoopbackAddress(hostname);
    if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
      throw new Error(
        "Invalid JUSTFIXIT_MCP_ALLOWED_ORIGINS: off-loopback origins require HTTPS",
      );
    }

    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      origins.push(parsed.origin);
    }
  }

  return origins;
}

/**
 * Validate `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` fail-closed without echoing the token.
 *
 * Security invariants:
 * - Rejects any whitespace (including leading/trailing spaces, tabs, or newlines)
 *   BEFORE trimming so subtle whitespace corruption cannot silently weaken auth.
 * - Requires at least {@link MIN_HTTP_AUTH_TOKEN_LENGTH} (32) characters.
 * - Rejects trivially low-entropy tokens (fewer than
 *   {@link MIN_HTTP_AUTH_TOKEN_UNIQUE_CHARS} distinct characters, such as
 *   repeated-character placeholders).
 */
export function parseHttpAuthToken(
  raw: string | undefined,
  required: boolean,
): string | undefined {
  if (raw === undefined) {
    if (required) {
      throw new Error(
        `Missing JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: Streamable HTTP transport requires an inbound Bearer credential of at least ${MIN_HTTP_AUTH_TOKEN_LENGTH} characters.`,
      );
    }
    return undefined;
  }

  if (/\s/.test(raw)) {
    throw new Error(
      "Invalid JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: inbound HTTP Bearer credential must not contain leading, trailing, or embedded whitespace.",
    );
  }
  if (raw.length < MIN_HTTP_AUTH_TOKEN_LENGTH) {
    throw new Error(
      `Invalid JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: inbound HTTP Bearer credential must be at least ${MIN_HTTP_AUTH_TOKEN_LENGTH} characters.`,
    );
  }
  if (new Set(raw).size < MIN_HTTP_AUTH_TOKEN_UNIQUE_CHARS) {
    throw new Error(
      `Invalid JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: inbound HTTP Bearer credential has insufficient entropy (requires at least ${MIN_HTTP_AUTH_TOKEN_UNIQUE_CHARS} distinct characters; use a randomly generated token).`,
    );
  }

  return raw;
}

/**
 * Validate the explicit API destination before sending authentication tokens.
 * Invalid configuration throws instead of silently selecting another origin.
 *
 * Security invariants:
 * - Rejects embedded URL credentials (`user:pass@host`).
 * - Unconditionally rejects `0.0.0.0`, `::`, and cloud metadata / link-local hosts.
 * - Off-loopback hosts (including custom hosts in `extraAllowedHosts`) MUST use `https:`.
 * - Loopback hosts (`localhost`, `127.0.0.1`, `::1`) allow `http:` or `https:`.
 *
 * @param url Explicit API endpoint URL.
 * @param extraAllowedHosts Optional validated operator allowlist hostnames.
 * @returns Normalized URL with trailing slashes removed.
 */
export function validateApiUrl(
  url: string,
  extraAllowedHosts: readonly string[] = [],
): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid JUSTFIXIT_API_URL: expected an absolute HTTP(S) URL");
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      "Invalid JUSTFIXIT_API_URL: URL credentials are not supported; configure authentication separately",
    );
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (isForbiddenApiHost(hostname)) {
    throw new Error(
      "Invalid JUSTFIXIT_API_URL: unspecified or metadata hostnames are not allowed",
    );
  }

  const isLocal = isLoopbackAddress(hostname);
  if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
    throw new Error(
      "Invalid JUSTFIXIT_API_URL: off-loopback hosts require HTTPS; loopback hosts support HTTP or HTTPS",
    );
  }

  const allowedSet = new Set<string>(ALLOWED_API_HOSTS);
  for (const extra of extraAllowedHosts) {
    const normalizedExtra = normalizeHostname(extra);
    if (normalizedExtra && !normalizedExtra.includes("*") && !isForbiddenApiHost(normalizedExtra)) {
      allowedSet.add(normalizedExtra);
    }
  }

  if (!allowedSet.has(hostname)) {
    throw new Error(
      "Invalid JUSTFIXIT_API_URL: hostname is not allowed; configure JUSTFIXIT_ALLOWED_API_HOSTS or use an approved host or loopback API",
    );
  }

  return url.replace(/\/+$/, "");
}

/**
 * Returns true if the given host is a loopback address (`localhost`, `127.0.0.1`, `::1`).
 * Plain HTTP is only allowed on loopback — non-loopback requires TLS.
 */
export function isLoopbackAddress(host: string): boolean {
  const normalized = normalizeHostname(host);
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

const WINDOWS_NAMED_PIPE_RE = /^\\\\\.\\pipe\\[A-Za-z0-9._-]+$/;

/**
 * Validate `JUSTFIXIT_LOCAL_AGENT_SOCKET`: rejects control characters, `..`
 * traversal segments, and non-absolute/malformed paths (allowing either an
 * absolute filesystem socket path or a Windows named pipe `\\.\pipe\<name>`).
 */
export function parseLocalAgentSocketPath(raw?: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if ([...trimmed].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    throw new Error("Invalid JUSTFIXIT_LOCAL_AGENT_SOCKET: control characters are not allowed");
  }
  if (trimmed.split(/[\\/]+/).includes("..")) {
    throw new Error("Invalid JUSTFIXIT_LOCAL_AGENT_SOCKET: path traversal segments ('..') are not allowed");
  }
  if (!WINDOWS_NAMED_PIPE_RE.test(trimmed) && !path.isAbsolute(trimmed)) {
    throw new Error(
      "Invalid JUSTFIXIT_LOCAL_AGENT_SOCKET: must be an absolute path or Windows named pipe (\\\\.\\pipe\\<name>)",
    );
  }
  return trimmed;
}

/**
 * Load configuration from environment variables with fail-closed API origin
 * resolution.
 *
 * `JUSTFIXIT_API_URL` must be configured explicitly unless the operator opts
 * into the hosted JustFixIt API with `JUSTFIXIT_USE_HOSTED_API=true`.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const allowedApiHosts = parseAllowedApiHosts(env.JUSTFIXIT_ALLOWED_API_HOSTS);

  let rawApiUrl: string;
  if (env.JUSTFIXIT_API_URL !== undefined) {
    rawApiUrl = env.JUSTFIXIT_API_URL;
  } else if (env.JUSTFIXIT_USE_HOSTED_API?.trim() === "true") {
    rawApiUrl = HOSTED_API_URL;
  } else {
    throw new Error(
      "Missing JUSTFIXIT_API_URL: refusing to default silently to the hosted JustFixIt API. Set JUSTFIXIT_API_URL explicitly (for example http://127.0.0.1:8080 or your self-hosted HTTPS URL with JUSTFIXIT_ALLOWED_API_HOSTS), or set JUSTFIXIT_USE_HOSTED_API=true to explicitly use https://api.justfixit.ai.",
    );
  }

  const tlsCert = env.JUSTFIXIT_TLS_CERT;
  const tlsKey = env.JUSTFIXIT_TLS_KEY;
  const tls: TlsConfig | undefined =
    tlsCert && tlsKey ? { certPath: tlsCert, keyPath: tlsKey } : undefined;

  const transport = parseTransport(env.JUSTFIXIT_TRANSPORT);
  const httpAuthToken = parseHttpAuthToken(
    env.JUSTFIXIT_MCP_HTTP_AUTH_TOKEN,
    transport === "http",
  );
  const httpAllowedHosts = parseAllowedHttpHosts(env.JUSTFIXIT_MCP_ALLOWED_HOSTS);
  const httpAllowedOrigins = parseAllowedOrigins(env.JUSTFIXIT_MCP_ALLOWED_ORIGINS);
  const trustTlsTerminatingProxy = env.JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY === "true";
  const localAgentIpc = parseBool(env.JUSTFIXIT_LOCAL_AGENT_IPC, false);
  const localAgentSocketPath = parseLocalAgentSocketPath(env.JUSTFIXIT_LOCAL_AGENT_SOCKET);

  return {
    apiUrl: validateApiUrl(rawApiUrl, allowedApiHosts),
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
    transport,
    port: parsePort(
      env.JUSTFIXIT_PORT ?? env.PORT,
      env.JUSTFIXIT_PORT !== undefined ? "JUSTFIXIT_PORT" : "PORT",
    ),
    host: env.JUSTFIXIT_HOST ?? DEFAULTS.host,
    enableSessions: parseBool(env.JUSTFIXIT_ENABLE_SESSIONS, DEFAULTS.enableSessions),
    tls,
    trustTlsTerminatingProxy,
    ...(httpAuthToken !== undefined ? { httpAuthToken } : {}),
    ...(httpAllowedHosts.length > 0 ? { httpAllowedHosts } : {}),
    ...(httpAllowedOrigins.length > 0 ? { httpAllowedOrigins } : {}),
    ...(localAgentIpc ? { localAgentIpc } : {}),
    ...(localAgentSocketPath ? { localAgentSocketPath } : {}),
  };
}

function parsePort(value: string | undefined, envName = "JUSTFIXIT_PORT"): number {
  if (value === undefined) return DEFAULTS.port;
  const normalized = value.trim();
  const port = /^\d+$/.test(normalized) ? Number(normalized) : NaN;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid ${envName}: expected decimal digits for a port from 1 to 65535`);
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
