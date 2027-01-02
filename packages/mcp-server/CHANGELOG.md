# Changelog

All notable changes to `@justfixit/mcp-server` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Fixed

- Stdio entrypoints now use shared canonical path detection, including Windows paths and symlinked entrypoints, without starting the server when imported by an unrelated script of the same name.

---

## [0.2.0-preview] - 2026-12-09

### Security

- **Streamable HTTP Inbound Bearer Authentication:** Streamable HTTP transport (`/mcp`) now requires `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` (minimum 32 characters, no whitespace), failing closed at HTTP startup when missing or too short. Every `POST`, `GET`, and `DELETE` `/mcp` request is validated in constant time (`crypto.timingSafeEqual`) before body parsing or session handling, returning `401 Unauthorized` with `WWW-Authenticate: Bearer` when missing or invalid.
- **HTTP `Host` and `Origin` Enforcement:** Every inbound HTTP request validates `Host` against the bound host/port allowlist (plus optional `JUSTFIXIT_MCP_ALLOWED_HOSTS`) to prevent DNS rebinding, and rejects any `Origin` header not explicitly present in the origin allowlist (built-in origins plus optional `JUSTFIXIT_MCP_ALLOWED_ORIGINS`) with `403 Forbidden`.
- **HTTP Consent Separation:** In-band MCP elicitation is now disabled on Streamable HTTP transport so an HTTP caller cannot self-approve `justfixit_execute_fix`. Interactive human elicitation remains available on `stdio` transport; over HTTP, `justfixit_execute_fix` fails closed unless an explicit server-side out-of-band human approval verifier (`verifyOutOfBandApproval`) approves the request.
- **Fail-Closed Consent & Outbound API Origin Allowlist:** Removed caller-asserted `user_confirmed: true` authorization fallback, required explicit `JUSTFIXIT_API_URL` (or `JUSTFIXIT_USE_HOSTED_API=true`), removed `0.0.0.0` from allowed API hosts, blocked unspecified/metadata/userinfo URLs, and added `JUSTFIXIT_ALLOWED_API_HOSTS` for self-hosted HTTPS APIs.

### Fixed

- **Stateless HTTP Mode (`JUSTFIXIT_ENABLE_SESSIONS=false`):** Every `POST /mcp` now gets its own MCP server and transport, as the MCP SDK requires for stateless operation. Previously one shared stateless transport answered `initialize` and then returned `500` for every later request. `GET`/`DELETE /mcp` return `405` in stateless mode. Bearer auth, `Host`/`Origin` checks and the HTTP consent refusal are unchanged.

### Changed

- **Honest Consent Dialog & Outcome Identifiers:** Rewrote `justfixit_execute_fix` elicitation copy and tool description to state only what this MCP server guarantees (forwarding an authenticated approval request to `config.apiUrl`) while attributing snapshot creation, cryptographic signature verification, and health monitoring to the downstream Repair API / local agent (`justfixit-agent`). Updated `justfixit_report_outcome` to require explicit `execution_id` and omit absent optional `problem_id` and `execution_time_seconds` rather than fabricating synthetic IDs or zero durations.
- **Documentation Accuracy:** Corrected stale changelog and README claims (removed nonexistent `MORIA_CORS_ALLOWED_ORIGINS`, SQLite cache, offline sync, and port 3000 references; aligned package metadata `"private": false` + `justfixit-mcp` bin and from-source setup).

---

## [0.1.0] - 2026-03-19

### Added

- **6 Core MCP Tools** — `justfixit_diagnose`, `justfixit_search`, `justfixit_get_fix`, `justfixit_execute_fix`, `justfixit_report_outcome`, and `justfixit_get_system_health`.
- **Streamable HTTP Transport** — MCP SDK `StreamableHTTPServerTransport` with `POST`/`GET`/`DELETE /mcp` and `GET /health` routes on `127.0.0.1:3001` by default, stateful sessions (`mcp-session-id`), idle session TTL eviction, non-loopback TLS enforcement (`JUSTFIXIT_TLS_CERT` + `JUSTFIXIT_TLS_KEY`), and graceful shutdown.
- **Stdio Transport** — Standard input/output transport (`justfixit-mcp` / `node dist/index.js` / `node dist/server.js`) for local MCP hosts such as Claude Desktop and IDE agents.
- **MCP Elicitation for Consent** — Interactive human consent dialog via MCP elicitation (`elicitInput`) on stdio transport before forwarding execution approval requests.
- **OpenTelemetry & Sentry Instrumentation (Opt-In)** — Per-tool spans (`withToolSpan`) and optional GCP Cloud Trace / Cloud Monitoring and Sentry reporting (disabled unless `GCP_PROJECT_ID` / `SENTRY_DSN` are configured).
- **Rate Limiting & Retries** — In-memory sliding-window per-API-key rate limiter (`JUSTFIXIT_RATE_LIMIT`, default 100 calls/minute) and bounded exponential-backoff retries (`JUSTFIXIT_MAX_RETRIES`, default 3, hard ceiling 10).
- **Input Validation & SSRF Prevention** — Strict `zod` schemas on all tool parameters, 1 MB HTTP body limit, and outbound API hostname/HTTPS allowlist validation.
- **Library Utilities** — Exported `LruCache`, `OfflineQueue`, and `AuditLog` modules for embedding callers (note: not automatically wired into the default standalone server).
- **Automated Test Suite** — Vitest unit and integration tests using mocked `fetch` (no network or live keys required).

### Infrastructure

- TypeScript strict mode, ES modules, named exports, Apache-2.0 license
- Depends on `@justfixit/shared-types`, `@modelcontextprotocol/sdk`, `zod`, OpenTelemetry SDK, and `@sentry/node`
- Docker configuration for containerized deployment
