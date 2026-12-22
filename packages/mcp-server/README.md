# `@justfixit/mcp-server`

Model Context Protocol (MCP) server for JustFixIt.AI (`justfixit-mcp`).

Exposes six MCP tools that validate caller input with `zod` and forward authenticated HTTP(S) requests to an explicitly configured JustFixIt Repair API (such as self-hosted [`justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce) or an opted-in hosted endpoint).

> **Publish status:** `packages/mcp-server/package.json` is `"private": false` with a `justfixit-mcp` binary (`dist/index.js`), **but it is not published to npm yet.** Build and run it from source (do not run `npm install -g @justfixit/mcp-server` or `npx @justfixit/mcp-server`).

---

## What This Server Does (and Does Not Do)

- **Does:**
  - Registers 6 MCP tools over **stdio** (default) or **Streamable HTTP** (`/mcp` + `/health`).
  - Validates all tool inputs strictly with `zod`.
  - Fails closed on startup unless `JUSTFIXIT_API_URL` is explicitly configured (or `JUSTFIXIT_USE_HOSTED_API=true` is explicitly set).
  - Enforces an outbound SSRF hostname allowlist (`JUSTFIXIT_ALLOWED_API_HOSTS` for self-hosted HTTPS hosts; `0.0.0.0`, `::`, metadata IPs, wildcards, and URL credentials are rejected).
  - Enforces per-API-key sliding-window rate limiting and bounded exponential-backoff retries (`0`–`10`).
  - Enforces fail-closed consent on `justfixit_execute_fix` (never trusts caller-asserted `user_confirmed: true`):
    - **stdio transport:** requires interactive human confirmation via MCP elicitation (`elicitInput`).
    - **Streamable HTTP transport:** disables in-band MCP elicitation so an HTTP caller cannot approve its own request; fails closed unless a server-side out-of-band human approval verifier (`verifyOutOfBandApproval`) explicitly approves the request.
  - Enforces inbound Streamable HTTP security: mandatory Bearer authentication (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, >= 32 characters, validated via `crypto.timingSafeEqual` on every `POST`/`GET`/`DELETE /mcp` request, returning `401 Unauthorized` + `WWW-Authenticate: Bearer`), strict `Host` header validation (`403 Forbidden` against DNS rebinding), strict `Origin` allowlist enforcement (`403 Forbidden` when a non-allowlisted `Origin` is sent), and mandatory TLS for non-loopback bind hosts.
- **Does NOT:**
  - Execute repairs locally on the user's machine.
  - Verify JFX cryptographic signatures, create system snapshots, or monitor local system health (those protections belong to the downstream Repair API and/or local repair agent `justfixit-agent`).
  - Run a SQLite cache or automatic offline sync queue in the default server (`LruCache`, `OfflineQueue`, and `AuditLog` are exported library utilities not wired into `server.ts` by default).

---

## Build & Run from Source

Requires **Node.js 22–26** (Node 24 LTS recommended) and standalone **pnpm 10.34.5+**.

> **Note for Node 25+:** Node 25+ no longer bundles Corepack, so do not rely on a bare `corepack enable`. Install standalone `pnpm` (for example `npm install -g pnpm` or your OS package manager); standalone `pnpm` honors the workspace `packageManager` pin automatically.

```bash
pnpm install --frozen-lockfile
pnpm --filter @justfixit/shared-types --filter @justfixit/mcp-server build
pnpm --filter @justfixit/mcp-server test
```

### Stdio Transport (Default)

```bash
JUSTFIXIT_API_URL=http://127.0.0.1:8080 \
JUSTFIXIT_API_KEY=jfx_your_local_key \
node packages/mcp-server/dist/index.js
```

Example MCP client configuration (Claude Desktop / Cursor):

```json
{
  "mcpServers": {
    "justfixit": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp-server/dist/index.js"],
      "env": {
        "JUSTFIXIT_API_URL": "http://127.0.0.1:8080",
        "JUSTFIXIT_API_KEY": "jfx_your_local_key"
      }
    }
  }
}
```

### Streamable HTTP Transport

Streamable HTTP requires an inbound Bearer credential (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, at least 32 characters) and listens on `127.0.0.1:3001` by default:

```bash
# 1. Generate the inbound token once and keep it in this shell.
export JUSTFIXIT_MCP_HTTP_AUTH_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"

# 2. Start the server in the background and wait for the
#    "[justfixit] MCP server started (transport=http, ... port=3001 ...)" line.
JUSTFIXIT_API_URL=http://127.0.0.1:8080 \
JUSTFIXIT_API_KEY="$CLOUD_CE_API_KEY" \
node packages/mcp-server/dist/http.js &

# 3. Call it with the same token (without the header the answer is 401).
curl -sS http://127.0.0.1:3001/mcp \
  -H "Authorization: Bearer $JUSTFIXIT_MCP_HTTP_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'

# 4. Stop the server when done.
kill %1
```

The server never prints the token. Generating it inline on the `node` command line
leaves no copy for the client, so every request gets `401`. To configure an MCP
client in another terminal, print the value once with
`echo "$JUSTFIXIT_MCP_HTTP_AUTH_TOKEN"` and set it as that client's
`Authorization: Bearer <token>` header. Do not commit it.

Endpoints:
- `POST /mcp` — MCP JSON-RPC requests (`Authorization: Bearer <token>` required)
- `GET /mcp` — SSE stream for server-initiated notifications (`Authorization: Bearer <token>` required)
- `DELETE /mcp` — Terminate stateful session (`Authorization: Bearer <token>` required)
- `GET /health` — Liveness probe (`Host` and `Origin` still validated)
- `OPTIONS *` — CORS preflight (`Host` and `Origin` validated; disallowed origins receive `403 Forbidden`)

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `JUSTFIXIT_API_URL` | *required* | Explicit Repair API base URL (e.g. `http://127.0.0.1:8080` or `https://api.example.com`). Startup fails closed if unset unless `JUSTFIXIT_USE_HOSTED_API=true`. Loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) allow `http:`/`https:`; off-loopback hosts require `https:`. `0.0.0.0`, `::`, metadata IPs, and URL credentials are rejected. |
| `JUSTFIXIT_USE_HOSTED_API` | unset | Set to exact string `true` to opt in to `https://api.justfixit.ai` when `JUSTFIXIT_API_URL` is unset. |
| `JUSTFIXIT_ALLOWED_API_HOSTS` | unset | Comma-separated bare hostnames added to the outbound HTTPS API allowlist (no wildcards, ports, schemes, paths, `0.0.0.0`, or metadata hosts). |
| `JUSTFIXIT_API_KEY` | empty | Outbound `jfx_...` Bearer credential sent to the Repair API. |
| `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` | *required for HTTP* | Inbound Bearer credential (minimum 32 characters, no whitespace) verified with `crypto.timingSafeEqual` on every `/mcp` HTTP request. |
| `JUSTFIXIT_MCP_ALLOWED_HOSTS` | unset | Optional comma-separated extra hostnames allowed in the HTTP `Host` header (DNS-rebinding protection). |
| `JUSTFIXIT_MCP_ALLOWED_ORIGINS` | unset | Optional comma-separated extra browser origins (`https://...` or loopback `http://...`) allowed in the HTTP `Origin` header. Any `Origin` not in the allowlist is rejected with `403 Forbidden`. |
| `JUSTFIXIT_TRANSPORT` | `stdio` | `stdio` or `http` (`dist/http.js` forces `http`). |
| `JUSTFIXIT_HOST` | `127.0.0.1` | HTTP bind host. Non-loopback hosts require `JUSTFIXIT_TLS_CERT` and `JUSTFIXIT_TLS_KEY`, unless `JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY=true` is paired with `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` and `JUSTFIXIT_MCP_ALLOWED_HOSTS`. |
| `JUSTFIXIT_PORT` / `PORT` | `3001` | HTTP listen port (`1`–`65535`, decimal digits only; `JUSTFIXIT_PORT` takes precedence over `PORT`; invalid values fail startup). |
| `JUSTFIXIT_ENABLE_SESSIONS` | `true` | Enable stateful `mcp-session-id` sessions (`true`/`1`/`false`/`0`). With `false`, every `POST /mcp` is handled on its own and `GET`/`DELETE /mcp` return `405`; auth and `Host`/`Origin` checks still apply. |
| `JUSTFIXIT_TLS_CERT`, `JUSTFIXIT_TLS_KEY` | unset | Paths to PEM TLS certificate and key (required for non-loopback HTTP listeners unless `JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY=true`). |
| `JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY` | `false` | Opt-in (`true`) for deployments behind a TLS-terminating reverse proxy (e.g. Cloud Run). Still fails closed unless both `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` and `JUSTFIXIT_MCP_ALLOWED_HOSTS` are configured. |
| `JUSTFIXIT_MODE` | `local` | `local` or `cloud` (sent as `X-JustFixIt-Mode` and selects `agent_id`). |
| `JUSTFIXIT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
| `JUSTFIXIT_REQUEST_TIMEOUT_MS` | `30000` | Per-attempt outbound HTTP timeout in milliseconds. |
| `JUSTFIXIT_RATE_LIMIT` | `100` | Sliding-window tool calls per minute per API key. |
| `JUSTFIXIT_MAX_RETRIES` | `3` | Additional outbound attempts after the initial request (`0`–`10` hard ceiling). |
| `JUSTFIXIT_RETRY_BASE_DELAY_MS` | `1000` | Base exponential backoff delay in milliseconds. |

---

## MCP Tools

| Tool | Required Inputs | Optional Inputs | Outbound Endpoint |
| --- | --- | --- | --- |
| `justfixit_diagnose` | `system_state` | — | `POST /api/v1/diagnose` |
| `justfixit_get_fix` | `problem_id` | `system_profile`, `tier_preference` | `GET /api/v1/fix/{problem_id}` |
| `justfixit_execute_fix` | `package_id`, `package_version` | `confirmation_token` (`user_confirmed` is ignored) | `POST /api/v1/fix/execute` |
| `justfixit_report_outcome` | `fix_id`, `execution_id`, `outcome`, `health_delta` | `problem_id`, `execution_time_seconds` (omitted if absent) | `POST /api/v1/outcome` |
| `justfixit_search` | `query` | `platform`, `tier`, `min_score`, `limit` | `GET /api/v1/search` |
| `justfixit_get_system_health` | — | `metrics` | `GET /health` |

### Consent Boundary (`justfixit_execute_fix`)

- **Stdio transport:** Displays an interactive MCP elicitation dialog clearly stating that this MCP server only forwards an authenticated approval request to `JUSTFIXIT_API_URL` and does **not** execute fixes, create snapshots, verify signatures, or monitor system health locally. Caller-supplied `user_confirmed: true` is always ignored.
- **Streamable HTTP transport:** In-band MCP elicitation is disabled because the HTTP caller could answer its own prompt. Requests fail closed unless the embedding server supplies an explicit server-verified `verifyOutOfBandApproval` callback in `startHttpServer(config, fetchFn, { verifyOutOfBandApproval })`.

### Outcome Reporting (`justfixit_report_outcome`)

`execution_id` is required (missing IDs are rejected with a validation error instead of inventing `exec_<fix_id>`). Optional `problem_id` and `execution_time_seconds` are forwarded only when explicitly supplied by the caller; both the Repair API and Cloud CE accept outcomes with those optional fields omitted without fabricating problem IDs or zero durations.

---

## Source Layout

```text
packages/mcp-server/
├── src/
│   ├── index.ts          # Public exports & justfixit-mcp stdio CLI entrypoint
│   ├── server.ts         # McpServer tool registration, stdio & Streamable HTTP server, auth/Host/Origin guards
│   ├── http.ts           # Streamable HTTP CLI entrypoint (dist/http.js)
│   ├── config.ts         # Fail-closed env parsing & URL/host/origin/token validators
│   ├── auth.ts           # API-key format validation, auth headers, sliding-window RateLimiter
│   ├── retry.ts          # Bounded fetchWithRetry (0..10 retries)
│   ├── cache.ts          # Exported LruCache utility (not wired by default)
│   ├── queue.ts          # Exported OfflineQueue utility (not wired by default)
│   ├── audit.ts          # Exported AuditLog & key redaction utilities (not wired by default)
│   ├── observability.ts  # Opt-in Sentry & OpenTelemetry setup
│   ├── tool-metrics.ts   # Per-tool OTel span wrapper
│   └── tools/            # Individual tool handlers & zod schemas
└── tests/                # Deterministic Vitest suites (mocked fetch, zero network)
```
