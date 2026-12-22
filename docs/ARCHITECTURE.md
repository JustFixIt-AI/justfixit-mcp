# Architecture: JustFixIt MCP server

This document explains how `justfixit-mcp` is built, how a request flows
through it, and where it sits in the wider JustFixIt system. Every statement
is taken from the code in this repository at export commit `4f81d496e42f`;
places the code cannot confirm are marked **TODO**.

## 1. Where this server sits

```mermaid
flowchart LR
  subgraph User machine
    C[MCP client<br/>Claude Desktop / IDE / custom]
    M[justfixit-mcp<br/>packages/mcp-server]
    A[justfixit-agent<br/>local agent + desktop app]
  end
  subgraph Hosted, not open source
    API[Repair API<br/>api.justfixit.ai]
    CAT[Signed fix catalog / CDN]
  end
  C -- MCP stdio or Streamable HTTP --> M
  M -- HTTPS, Bearer jfx_ key --> API
  CAT -- signed JFX packages --> A
  A -- verifies Ed25519 signature,<br/>snapshot, execute, rollback --> A
```

- The MCP server is a **thin, stateless client** of the Repair API.
- It never touches the local system. The separately invoked local agent
  (`justfixit-agent`) has its own signature, snapshot and execution gates.
- **Remote execution dispatch is incomplete.** `justfixit_execute_fix` accepts
  and forwards an optional `confirmation_token`, `consent_method`, and
  `consent_timestamp` to `POST /api/v1/fix/execute`, which returns approval
  metadata and an `execution_id`; it does not dispatch work directly to a
  local agent or run a local repair.

## 2. Components

```mermaid
flowchart TB
  subgraph packages/mcp-server/src
    S[server.ts<br/>createServer, startHttpServer, main]
    H[http.ts<br/>HTTP entry]
    CFG[config.ts<br/>loadConfig, validateApiUrl]
    AU[auth.ts<br/>validateApiKey, RateLimiter, authHeaders]
    R[retry.ts<br/>fetchWithRetry]
    T[tools/*.ts<br/>6 handlers + zod schemas]
    O[observability.ts<br/>Sentry + OTel]
    TM[tool-metrics.ts<br/>withToolSpan]
    CA[cache.ts LruCache]:::off
    Q[queue.ts OfflineQueue]:::off
    AL[audit.ts AuditLog]:::off
  end
  ST[packages/shared-types]
  H --> S
  S --> CFG
  S --> AU
  S --> T
  T --> AU
  T --> R
  T --> TM
  T --> O
  T -.optional, not passed.-> CA
  T -.optional, not passed.-> Q
  T -.optional, not passed.-> AL
  S -.types.-> ST
  classDef off stroke-dasharray: 5 5
```

| Module | Responsibility |
| --- | --- |
| `server.ts` | Builds an `McpServer` (`@modelcontextprotocol/sdk`), registers the six tools with zod input shapes, wires elicitation for `execute_fix`, and provides both transports. `main()` runs stdio when the file is executed directly. |
| `http.ts` | Entry point for `node dist/http.js`: loads config, forces `transport: "http"`, starts the HTTP(S) server, handles SIGINT/SIGTERM. Imports `observability.ts` first. |
| `config.ts` | Reads environment variables into `ServerConfig`. Enforces the API host allowlist, HTTPS for remote hosts, no URL credentials, valid port. |
| `auth.ts` | `validateApiKey` (shape only), a sliding-window `RateLimiter` (per key, 60 s window), `authHeaders` (Bearer raw key + `X-JustFixIt-Mode`). `exchangeApiKeyForToken` exists for a token flow but is deliberately **not** used for data calls. |
| `retry.ts` | `fetchWithRetry`: per-attempt timeout, retries on 429/5xx/network errors, exponential backoff with jitter, hard ceiling of 10 retries. |
| `tools/*.ts` | One handler per tool: key check → rate limit → zod parse → API call → result. Each is wrapped in an OTel span (`withToolSpan`). |
| `observability.ts` | Initialises Sentry only if `SENTRY_DSN` is set, and OTel (Google Cloud exporters) only if `GCP_PROJECT_ID` is set. Both can be forced off. |
| `cache.ts`, `queue.ts`, `audit.ts` | Library pieces that handlers accept as optional arguments. `server.ts` does not create them, so they are inactive in the running server (**TODO**). |
| `index.ts` | Library exports for embedding the server or its handlers in another program. |
| `shared-types` | Interfaces shared across JustFixIt (`SystemState`, `JfxPackage`, `ExecutionResult`, `OutcomeReport`, …) and `DEFAULT_COLLECTION_MANIFEST`, which classifies system-state fields as `transmit`, `local_only` or `redact`. Types only; the manifest is not enforced here. |

## 3. Package map

| Package | npm name | Published? | Depends on |
| --- | --- | --- | --- |
| `packages/mcp-server` | `@justfixit/mcp-server` 0.1.0 | publishable (`private: false`, bin `justfixit-mcp` → `dist/index.js`); not on npm yet | `@modelcontextprotocol/sdk`, `zod`, `@sentry/node`, OpenTelemetry SDK + Google Cloud exporters, `@justfixit/shared-types` |
| `packages/shared-types` | `@justfixit/shared-types` 0.1.0 | publishable (`private: false`); not on npm yet | none (types + one constant) |

Exact versions are pinned in `pnpm-lock.yaml`; licenses are in
`THIRD_PARTY_NOTICES.md` and `sbom.cdx.json`. `pnpm-workspace.yaml` carries
security `overrides` from the upstream monorepo; keep them.

## 4. Request flow

### 4.1 Generic tool call

```mermaid
sequenceDiagram
  participant C as MCP client
  participant S as McpServer (server.ts)
  participant T as tool handler
  participant API as Repair API
  C->>S: tools/call {name, arguments}
  S->>T: handleX(args, config, rateLimiter, fetch)
  T->>T: validateApiKey (jfx_ prefix, length)
  alt key missing or malformed
    T-->>C: isError: API key is required / invalid format
  end
  T->>T: rateLimiter.check(key)
  T->>T: zod safeParse(args)
  T->>API: fetchWithRetry(url, Bearer key, X-JustFixIt-Mode)
  alt 401
    API-->>T: 401
    T-->>C: isError: Authentication failed
  else 429 / 5xx / network
    T->>API: retry up to maxRetries with backoff
  else 2xx
    API-->>T: JSON
    T-->>C: content: [{type: text, text: JSON}]
  end
```

### 4.2 Diagnose → recommendation → consent → API approval boundary

This is the current client/API boundary, not an end-to-end local repair
sequence. `justfixit_execute_fix` forwards `confirmation_token` (when supplied),
`consent_method`, and `consent_timestamp` to `POST /api/v1/fix/execute`, which
returns approval metadata and an `execution_id` rather than dispatching work
directly to a local agent. Over **stdio**, human consent is obtained via MCP
elicitation; over **Streamable HTTP**, in-band elicitation is disabled and
requires a server-verified out-of-band approval verifier.

```mermaid
sequenceDiagram
  participant U as User
  participant C as MCP client
  participant M as justfixit-mcp
  participant API as Repair API
  C->>M: justfixit_diagnose {system_state}
  M->>API: POST /api/v1/diagnose
  API-->>C: problems[] with problem_id, confidence
  C->>M: justfixit_get_fix {problem_id}
  M->>API: GET /api/v1/fix/{problem_id}?agent_id=...
  API-->>C: JFX package summary, risk, success rate, confirmation_token, alternatives
  C->>M: justfixit_execute_fix {package_id, package_version, confirmation_token}
  M->>C: elicitInput (confirmation form)
  C->>U: "Do you approve this fix?"
  U-->>C: accept + confirm_execution=true
  C-->>M: ElicitResult accept
  M->>API: POST /api/v1/fix/execute {user_confirmed, consent_method, consent_timestamp, confirmation_token, agent_id}
  API-->>M: approval + execution_id (no remote agent dispatch yet)
  M-->>C: approval JSON; repair still requires local agent execution
```

`justfixit_report_outcome` can separately submit a caller-provided outcome to
`POST /api/v1/outcome`; it is not proof that this execution request ran. A
local agent may independently execute a verified catalog package through its
own gates. **TODO:** implement and verify an end-to-end remote agent dispatch
and outcome association flow before advertising remote execution.

```text
Separate local path: signed catalog → agent verification/consent/backup → repair
```

Signing happens before any of this: official packages are signed by the
maintainers with the official Ed25519 key, offline, as part of the catalog
release. The MCP server never sees or needs a key.

## 5. Trust boundaries

```mermaid
flowchart LR
  subgraph TB1 [Boundary 1: MCP client - untrusted input]
    C[MCP client / model output]
  end
  subgraph TB2 [Boundary 2: this server]
    M[justfixit-mcp]
  end
  subgraph TB3 [Boundary 3: network]
    API[Repair API]
  end
  subgraph TB4 [Boundary 4: local agent - enforces trust]
    AG[agent: signature, safety pipeline, snapshot]
  end
  C -- zod-validated args --> M
  M -- allowlisted host, HTTPS, Bearer key --> API
```

| Boundary | What is trusted | Controls in this repo |
| --- | --- | --- |
| Client → server (stdio) | Nothing. Tool arguments may come straight from a language model. | `zod` schemas; `package_id`/`package_version` restricted to safe characters; caller-asserted `user_confirmed` is ignored; interactive MCP elicitation required for `justfixit_execute_fix`. |
| Client / Browser → HTTP transport | Authenticated callers with valid `Host` and (if present) allowlisted `Origin`. | Mandatory inbound Bearer auth (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, ≥ 32 chars, `crypto.timingSafeEqual`, `401` + `WWW-Authenticate: Bearer`); `Host` allowlist (`403` against DNS rebinding); strict `Origin` rejection (`403`); in-band elicitation disabled on HTTP (out-of-band verifier required); loopback bind by default; TLS required off-loopback. |
| Server → API | Only explicitly configured allowlisted hosts. | Fail-closed unset `JUSTFIXIT_API_URL` (explicit URL or `JUSTFIXIT_USE_HOSTED_API=true`); `validateApiUrl` + `JUSTFIXIT_ALLOWED_API_HOSTS` (HTTPS off-loopback, no `0.0.0.0`/metadata/credentials) protects the outbound bearer key from SSRF. |
| Secrets | Outbound API key and inbound HTTP Bearer token. | Read from env only; never echoed in validation errors; masked in audit entries; never placed in URLs. |
| API → machine | No implemented dispatch path in this integration. | API approval is not execution. The separately invoked agent has its own signature/snapshot/rollback gates; this MCP server cannot establish that they ran. |

## 6. Configuration and startup

1. `loadConfig(process.env)` builds `ServerConfig`; a missing or invalid API
   URL, invalid port, invalid allowlist entry, or missing/short
   `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` (on HTTP transport) throws so the process
   exits fail-closed.
2. stdio: `createServer(config)` → `StdioServerTransport` → `server.connect`.
3. HTTP: `validateTlsRequirement(config)` → `validateHttpAuthRequirement(config)` →
   `createServer` (with in-band elicitation disabled) →
   `StreamableHTTPServerTransport` (session ids from `randomUUID` when
   sessions are on) → Node `http` or `https` server bound to
   `JUSTFIXIT_HOST:JUSTFIXIT_PORT`.

The full variable list is in the [README](../README.md#configuration-environment-variables).

## 7. Update and release flow

- **Today:** build from source; `@justfixit/mcp-server` is `"private": false`
  with a `justfixit-mcp` bin, not published to npm yet.
- Pull requests are checked by GitHub Actions CI on GitHub-hosted runners with
  no secrets; see [docs/public/RELEASE_STATUS.md](public/RELEASE_STATUS.md).
- `JustFixIt-AI/justfixit-mcp` is the canonical public-first open-source
  repository; changes land directly via public pull requests, DCO sign-off,
  maintainer review, and green CI (see
  [GOVERNANCE.md](../GOVERNANCE.md) and
  [MAINTAINERS.md](../MAINTAINERS.md)).
- Tagged releases (`v*`) are built, checksummed, and attested on GitHub-hosted
  runners by `.github/workflows/release.yml`.

## 8. Extension points

| You want to | Do this |
| --- | --- |
| Add a tool | Add `src/tools/<name>.ts` with a zod schema, a `…ToolDefinition` and a `handle…` function that follows the existing order (key → rate limit → parse → fetch). Register it in `createServer` in `server.ts`, export it from `index.ts`, add tests in `tests/tools/` with a fake `fetch`. |
| Point at your own API | Run it on `localhost`/`127.0.0.1` and set `JUSTFIXIT_API_URL`, or for a self-hosted HTTPS backend set both `JUSTFIXIT_API_URL` and `JUSTFIXIT_ALLOWED_API_HOSTS`. |
| Embed the server | Import `createServer` / `startHttpServer` from `@justfixit/mcp-server` and pass your own `ServerConfig`, `fetch`, and (for HTTP execution) `verifyOutOfBandApproval`. |
| Turn on caching / offline queue / audit | Construct `LruCache`, `OfflineQueue`, `AuditLog` in `createServer` and pass them to the handlers (they already accept them). Add a drain trigger for the queue. **TODO** for maintainers. |
| Add observability | Set `SENTRY_DSN` and/or `GCP_PROJECT_ID` for your own projects. |

## 9. Testing

`packages/mcp-server/tests/` (vitest, run with `vitest run`; contributors are
asked to use `--pool=forks`) covers config parsing, port parsing, TLS
enforcement, HTTP transport, auth, retry, cache, queue, audit, SSRF
validation and every tool, including search edge cases. All network access
goes through an injected fake `fetch`.

## 10. Glossary

| Term | Meaning |
| --- | --- |
| **MCP** | Model Context Protocol: JSON-RPC protocol that lets AI clients discover and call tools. |
| **Elicitation** | MCP feature that lets a server ask the human a question through the client UI. Used here for consent. |
| **Streamable HTTP** | MCP transport over HTTP POST plus server-sent events. |
| **Repair API** | The JustFixIt HTTP API (`/api/v1/...`) that diagnoses, serves fixes and collects outcomes. Hosted by the maintainers; not open source. |
| **JFX** | JustFixIt's JSON fix-package format (see `justfixit-jfx`). |
| **JFX package** | One fix: metadata, diagnostics, prerequisites, steps, rollback, verification, signatures. |
| **Tier** | Package trust class: `vendor`, `community`, `experimental`. |
| **content_hash** | `sha256:` of the RFC 8785 canonical JSON of a package without `signatures`. |
| **Platform signature** | Ed25519 signature by the JustFixIt maintainers over the `content_hash` string. |
| **Local agent** | The Rust program in `justfixit-agent` that actually runs fixes. |
| **`jfx_` key** | API key format accepted by the Repair API. |
| **SSRF** | Server-side request forgery; here, tricking the server into sending its key to another host. |
