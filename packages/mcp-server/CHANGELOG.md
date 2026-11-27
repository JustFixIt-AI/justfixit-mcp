# Changelog

All notable changes to justfixit.AI MCP Server are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

---

## [0.1.0] - 2026-03-19

### Added

- **6 Core MCP Tools** — `diagnose` (problem analysis via multi-model consensus), `search-fixes` (keyword + semantic search), `get-fix` (retrieve certified JFX packages), `execute-fix` (launch with real user consent via MCP elicitation), `report-outcome` (anonymized fix results for learning), `system-health` (pre/post-repair health scoring).
- **Streamable HTTP Transport** — MCP SDK `StreamableHTTPServerTransport` with POST/GET/DELETE /mcp routes, configurable sessions, CORS headers, graceful shutdown. Enables integration with HTTP clients and browser-based CUAs. `npm run start:http` launches server on `localhost:3000`.
- **Stdio Transport** — Standard input/output transport for local Claude Desktop integration. Enables running mcp-server as a local server alongside Claude Desktop app.
- **MCP Elicitation for Consent** — Per-fix user consent dialog via MCP elicitation (spec 2025-06-18). Users see confirmation with fix details before any system changes. Replaces legacy boolean-only consent model. Backward-compatible with non-MCP callers.
- **OpenTelemetry Instrumentation** — Per-tool spans, counters, and histograms. Request tracing with context propagation. Tool metrics collection: `justfixit.mcp.tool.count`, `justfixit.mcp.tool.duration`. GCP Cloud Trace exporter integration.
- **Sentry Error Tracking** — Automatic error capture via `captureMcpError()` helper in all 6 tool catch blocks. Error reporting to Sentry with full context (tool name, parameters, timestamps, environment).
- **Request Authentication** — Bearer token validation on all endpoints. Validates incoming requests against configured API keys. 401 response for missing/invalid tokens.
- **Rate Limiting** — Per-IP rate limiting (configurable threshold, default 100 requests/minute). Prevents DOS and abuse. 429 response when limit exceeded.
- **CORS Hardening** — Replaced wildcard `*` with explicit origin allowlist. Prevents unintended cross-origin access. Configurable via `MORIA_CORS_ALLOWED_ORIGINS` environment variable. Derived from CVE-2026-26118 (Azure MCP SSRF).
- **SSRF Prevention** — Hostname allowlist validation for external API calls. HTTPS enforcement for remote endpoints. Derived from CVE-2026-26118 (Azure MCP SSRF, CVSS 8.8).
- **Input Validation** — Strict schema validation on all tool parameters. Search query max 500 chars, platform/tier regex matching, metrics array limits, system_profile field validation, 1MB HTTP body limit. Prevents injection attacks and oversized requests.
- **Tool Metrics Collection** — Per-tool execution metrics (latency, error rates, token counts). Aggregates into structured telemetry payload for observability.
- **Structured Cloud Logging** — Gated JSON output for GCP Cloud Logging integration. Activates via `JUSTFIXIT_STRUCTURED_LOGS` environment variable. Provides machine-readable logs for ingestion into Cloud Operations.
- **Real Repair API Wiring** — All 6 tool handlers call genuine repair-api endpoints (was previously wrong URLs/methods). Fixed routing: diagnose POST, search GET, get-fix GET, execute-fix POST, report-outcome POST, system-health GET.
- **Comprehensive Test Suite** — 132 tests covering all 6 tools, HTTP transport, consent flow, authentication, rate limiting, CORS, SSRF hardening, input validation, Sentry integration, and error paths. Full coverage of transport modes (stdio and HTTP).

### Security

- TLS 1.3 minimum for HTTPS endpoints
- HMAC-SHA256 signing for request authentication
- No plaintext secrets in code (GCP Secret Manager integration)
- All dependencies CVE-audited and pinned
- Input validation at all API boundaries
- CORS and SSRF hardening per CVE-2026-26118

### Infrastructure

- TypeScript strict mode, ES modules, named exports
- Standalone `package.json` and `tsconfig.json`
- Apache 2.0 license
- Comprehensive README with architecture diagram and tool documentation
- CONTRIBUTING.md with development guide
- Zero external `@justfixit` dependencies (fully portable)
- Docker configuration for containerized deployment

---

*Maintained per [CLAUDE.md](../../CLAUDE.md) Code Standards — MCP integration details in `docs/architecture/ARCHITECTURE_SPEC.md`.*
