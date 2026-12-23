<div align="center">

<h1>JustFixIt MCP Server</h1>

<p><strong>A security-hardened <a href="https://modelcontextprotocol.io">Model Context Protocol</a> server for diagnosing and repairing computer problems with human-in-the-loop consent.</strong></p>

<p>
  <a href="https://github.com/JustFixIt-AI/justfixit-mcp/actions/workflows/ci.yml"><img src="https://github.com/JustFixIt-AI/justfixit-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache-2.0" /></a>
  <a href="https://github.com/JustFixIt-AI/justfixit-mcp/releases/tag/v0.3.0-preview"><img src="https://img.shields.io/badge/Release-v0.3.0--preview-orange.svg" alt="Release v0.3.0-preview" /></a>
  <a href="#the-six-mcp-tools"><img src="https://img.shields.io/badge/MCP_Tools-6-6366f1.svg" alt="MCP Tools: 6" /></a>
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/Protocol-Model_Context_Protocol-0f766e.svg" alt="Model Context Protocol" /></a>
  <a href="#requirements-per-os"><img src="https://img.shields.io/badge/TypeScript-5.7-3178c6.svg?logo=typescript&logoColor=white" alt="TypeScript 5.7" /></a>
  <a href="https://justfixit.ai/support"><img src="https://img.shields.io/badge/Support-Ad--Free-10b981.svg" alt="Ad-Free Support" /></a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> ·
  <a href="#running-the-server">Client Config</a> ·
  <a href="#the-six-mcp-tools">Tools</a> ·
  <a href="#signing-and-trust-model">Safety</a> ·
  <a href="#contributing">How to Contribute</a> ·
  <a href="#license">Licenses</a> ·
  <a href="#security-reporting">Security</a>
</p>

</div>

---

`justfixit-mcp` lets an AI assistant (Claude Desktop, Claude Code, Cursor, or any MCP client) ask a JustFixIt Repair API to diagnose a computer problem, look up a signed [JFX](https://github.com/JustFixIt-AI/justfixit-jfx) fix package, forward a human-approved execution request, and report the outcome — with **strict Zod validation**, **SSRF host allowlisting**, **mandatory inbound HTTP authentication**, and **fail-closed consent gating**.

> **Status: canonical open-source repository (public preview).**
> `JustFixIt-AI/justfixit-mcp` is the **canonical public-first open-source repository** for `@justfixit/mcp-server` and `@justfixit/shared-types`. Development happens directly here via pull requests, DCO sign-off, and public CI (see [GOVERNANCE.md](GOVERNANCE.md) and [MAINTAINERS.md](MAINTAINERS.md)). There is no npm release and no public installer yet, and the hosted JustFixIt API is **not open to community users** yet (no public API-key sign-up). See [docs/public/RELEASE_STATUS.md](docs/public/RELEASE_STATUS.md) and [legal.justfixit.ai](https://legal.justfixit.ai).

---

## Why `justfixit-mcp`?

- **Fail-closed by design:** Refuses to start without an explicit `JUSTFIXIT_API_URL` (or `JUSTFIXIT_USE_HOSTED_API=true`). Rejects `0.0.0.0`, `::`, cloud metadata IPs, wildcards, and URL credentials.
- **No self-approved execution:** Caller-asserted `user_confirmed: true` is always ignored. Over `stdio`, interactive MCP elicitation is required; over Streamable HTTP, in-band elicitation is disabled and execution fails closed without a server-verified out-of-band approval verifier.
- **Hardened Streamable HTTP transport:** Mandatory Bearer token (`>= 32` chars, constant-time `crypto.timingSafeEqual`), strict `Host` validation (DNS-rebinding protection), strict `Origin` allowlisting, and mandatory TLS for non-loopback binds.
- **Zero local shell execution:** This server is a thin, strictly typed MCP client. It never executes arbitrary shell commands or reads machine state on its own.
- **Self-hostable end-to-end:** Works locally against Apache-2.0 [`justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce) on `http://127.0.0.1:8080`.

## Contents

- [What JustFixIt is](#what-justfixit-is)
- [How to download and use](#how-to-download-and-use)
- [How you can help](#how-you-can-help)
- [What this repository is](#what-this-repository-is)
- [Who it is for](#who-it-is-for)
- [Status and known gaps](#status-and-known-gaps)
- [Quick start](#quick-start)
- [Requirements per OS](#requirements-per-os)
- [Repository layout](#repository-layout)
- [Build and test](#build-and-test)
- [Running the server](#running-the-server)
- [Configuration (environment variables)](#configuration-environment-variables)
- [The six MCP tools](#the-six-mcp-tools)
- [How it talks to the rest of JustFixIt](#how-it-talks-to-the-rest-of-justfixit)
- [JFX in one page](#jfx-in-one-page)
- [Writing and submitting a JFX fix](#writing-and-submitting-a-jfx-fix)
- [Signing and trust model](#signing-and-trust-model)
- [Contributing](#contributing)
- [Security reporting](#security-reporting)
- [Which licenses you submit under](#which-licenses-you-submit-under)
- [Open source](#open-source)
- [License](#license)

## What JustFixIt is

JustFixIt diagnoses and repairs problems on **Windows 10/11 (primary), macOS, and Linux**. Four public Apache-2.0 GitHub repositories plus an optional managed cloud service:

| Piece | Repository | What it does |
| --- | --- | --- |
| Local agent and desktop app | [`JustFixIt-AI/justfixit-agent`](https://github.com/JustFixIt-AI/justfixit-agent) | Rust engine that scans the machine, picks a signed JFX fix first, verifies its signature, backs up, runs pure-Rust native actions, and rolls back on failure. |
| JFX language toolkit | [`JustFixIt-AI/justfixit-jfx`](https://github.com/JustFixIt-AI/justfixit-jfx) | TypeScript parser, validator, `--dry-run` planner and signing helpers for **JFX**, the JSON format every fix is written in. |
| MCP server (this repo) | [`JustFixIt-AI/justfixit-mcp`](https://github.com/JustFixIt-AI/justfixit-mcp) | Exposes JustFixIt to AI assistants over MCP with strict Zod schemas, SSRF protection, and `confirmation_token` consent gating. |
| Self-hostable Cloud CE & SDKs | [`JustFixIt-AI/justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce) | Single-tenant Apache-2.0 `/api/v1/*` server (Docker & BYO-GCP Free Tier), BYO Ed25519 signing tools, and JS/TS & Python SDKs. |
| Managed Repair API & Console | not open source | Optional commercial cloud (`api.justfixit.ai`, `console.justfixit.ai`, `justfixit.ai/downloads`). |

![JustFixIt.AI Open-Core Ecosystem Architecture](docs/public/images/justfixit-ecosystem-architecture.jpg)

```mermaid
flowchart LR
  classDef device fill:#0f2922,stroke:#10b981,stroke-width:1.5px,color:#ecfdf5
  classDef boundary fill:#0c2238,stroke:#38bdf8,stroke-width:2px,color:#e0f2fe
  classDef cloud fill:#2c1e0c,stroke:#f59e0b,stroke-width:1.5px,color:#fef3c7

  Client["AI Assistant (Claude · Cursor · Custom MCP)"]:::device
  MCP["justfixit-mcp (Zod + SSRF Guard + Consent Token)"]:::boundary
  API["repair-api (GCP Cloud Run) or justfixit-cloud-ce"]:::cloud
  DB[("Firestore / Signed JFX Catalog")]:::cloud

  Client <-->|"MCP (stdio / HTTP)"| MCP
  MCP <-->|"HTTPS REST /api/v1/* (Caller-Supplied Input)"| API
  API <--> DB
```

A "fix" is a **JFX package**: a JSON document that lists, step by step, a small set of allowed operations (`FLUSH_DNS`, `RESTART_SERVICE`, `BACKUP_FILE`, …), how to tell whether the fix applies, how to undo it, and how to check that it worked. Official packages are signed with an Ed25519 key, and the local agent refuses to run a package whose signature it cannot verify.

## How to download and use

Requires **Node.js 22–26** (Node 24 LTS recommended) and standalone **pnpm 10.34.5+**.
(Node 25+ no longer ships Corepack; install standalone `pnpm` via `npm install -g pnpm@10.34.5` or your OS package manager — it honors `packageManager` automatically.)

```bash
git clone https://github.com/JustFixIt-AI/justfixit-mcp.git
cd justfixit-mcp
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

## How you can help

1. **Test MCP clients** (Claude Desktop, Claude Code, Cursor, custom MCP hosts) against stdio and Streamable HTTP transports and file GitHub Issues for edge cases.
2. **Submit JFX fix packages** to [`JustFixIt-AI/justfixit-jfx`](https://github.com/JustFixIt-AI/justfixit-jfx) (see [Writing and submitting a JFX fix](#writing-and-submitting-a-jfx-fix)).
3. **Harden schemas, rate limits, redaction, and transport tests** in `packages/mcp-server`.
4. **Report security issues privately** — see [Security reporting](#security-reporting).

## What this repository is

`packages/mcp-server` is a focused TypeScript MCP server. It registers **six** MCP tools and turns each tool call into one HTTPS request to a JustFixIt Repair API. It does **not** repair anything itself, does not run shell commands, and does not read the local machine's state. Its jobs are:

- input validation (strict [zod](https://zod.dev) schemas for every tool),
- authentication (sends your `jfx_…` API key as a bearer token),
- an SSRF guard (only a short allowlist of API hosts is accepted),
- a consent gate for `justfixit_execute_fix` (asks the human through MCP elicitation on stdio, or requires a server-verified out-of-band approval verifier on HTTP),
- rate limiting, retries with backoff, and optional Sentry / OpenTelemetry.

`packages/shared-types` holds the TypeScript interfaces (`SystemState`, `JfxPackage`, `DiagnosisResult`, …) shared across the JustFixIt ecosystem.

## Who it is for

- People building or testing an MCP client who want to call JustFixIt tools.
- Contributors who want to improve the MCP surface (schemas, consent, auth, transports).
- Anyone who runs their own compatible Repair API (such as [`justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce)) on `localhost`.

It is **not** yet useful to end users on its own: without access to a Repair API (hosted or self-hosted) every tool returns an error.

## Status and known gaps

What works today, as read from the code:

- **stdio transport** (default, via `justfixit-mcp` / `node packages/mcp-server/dist/index.js`) and **Streamable HTTP transport** (`/mcp` + `/health`, via `node packages/mcp-server/dist/http.js`).
- **Fail-closed API origin configuration:** startup refuses to run unless `JUSTFIXIT_API_URL` is set explicitly (or `JUSTFIXIT_USE_HOSTED_API=true` is explicitly opted in). Self-hosted HTTPS hosts are configured via `JUSTFIXIT_ALLOWED_API_HOSTS`; `0.0.0.0`, `::`, metadata IPs, wildcards, and URL credentials are rejected.
- **Streamable HTTP inbound hardening:** mandatory Bearer authentication (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, minimum 32 chars, constant-time `crypto.timingSafeEqual`, `401 Unauthorized` + `WWW-Authenticate: Bearer` on every `/mcp` request), strict `Host` validation (`403 Forbidden` against DNS rebinding), strict `Origin` rejection (`403 Forbidden` for any non-allowlisted `Origin`), and mandatory TLS for non-loopback bind hosts.
- **Fail-closed transport-separated consent:** caller-asserted `user_confirmed: true` is always ignored. Stdio requires interactive MCP elicitation; Streamable HTTP disables in-band elicitation so an HTTP caller cannot approve its own request, requiring an explicit server-verified out-of-band approval verifier (`verifyOutOfBandApproval`).
- All six tool handlers are registered, with `zod` input validation, rate limiting, and bounded retries. Handler coverage does not prove compatibility with a live Repair API.

Known gaps (each is a TODO for maintainers, not a promise):

- **TODO:** `src/cache.ts` (LRU cache), `src/queue.ts` (offline queue), and `src/audit.ts` (audit log) are exported library pieces, but `server.ts` does not create or pass them to the tool handlers. So the running server does not cache diagnose/search results, does not queue outcome reports while offline, and does not keep an audit log.
- **TODO:** remote MCP-to-agent execution dispatch is not implemented. `justfixit_execute_fix` forwards an authenticated approval request (`POST /api/v1/fix/execute`) to the configured Repair API; signature verification, snapshots, rollback, and health monitoring belong to the downstream Repair API and/or separately invoked local agent (`justfixit-agent`).
- **Publish status:** `packages/mcp-server/package.json` is `"private": false` (version `0.2.0-preview`) with `publishConfig.access: "public"`, the `justfixit-mcp` bin (`dist/index.js`), and an automated [npm publish workflow](.github/workflows/npm-publish.yml) (`--provenance`). Until the first npm publish runs, build and run from source.
- **Contribute a fix in 30 seconds:** Convert PowerShell or Bash scripts right in your browser at **[justfixit.ai/convert](https://justfixit.ai/convert)** or pick a [Good First Fix issue](https://github.com/JustFixIt-AI/justfixit-jfx/issues?q=is%3Aopen+label%3Afix-request) in `justfixit-jfx`.
- **TODO:** there is no public API-key issuance for the hosted API yet.

## Quick start

Clone, build, and run the offline test suite in four commands — no accounts, keys, or paid services required:

```sh
git clone https://github.com/JustFixIt-AI/justfixit-mcp.git
cd justfixit-mcp
pnpm install --frozen-lockfile
pnpm build                         # builds shared-types, then mcp-server
pnpm test                          # vitest, no network, no keys
```

Start the stdio MCP server against a local Repair API (for example, [`justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce)):

```sh
JUSTFIXIT_API_URL=http://127.0.0.1:8080 \
JUSTFIXIT_API_KEY=jfx_your_key_here \
node packages/mcp-server/dist/index.js
```

To wire it into Claude Desktop, Claude Code, or Cursor, jump to [Running the server](#running-the-server).

## Requirements per OS

| | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Node.js | 22–26 (24 LTS recommended; root `package.json` requires >= 22) | same | same |
| pnpm | 10.34.5+ (standalone `pnpm`; Node 25+ no longer bundles Corepack) | same | same |
| Git | any recent | any recent | Git for Windows |
| Native toolchain | none (pure TypeScript) | none | none |
| Disk / RAM | about 1 GB for `node_modules`; 4 GB RAM | same | same |
| Verified | yes (macOS arm64) | yes (Linux x86_64 CI) | CI matrix configured (`windows-latest`) |

Verification details are in [docs/public/RELEASE_STATUS.md](docs/public/RELEASE_STATUS.md).
Prerequisite install steps are in [docs/public/SETUP.md](docs/public/SETUP.md); this repository needs only Node.js and pnpm, not Rust, CMake, or protoc.

## Repository layout

```text
justfixit-mcp/
├── README.md                 this file
├── CONTRIBUTING.md           how to propose changes
├── GOVERNANCE.md             project governance, PR review, DCO, and release rules
├── MAINTAINERS.md            active maintainers and security/legal contacts
├── SECURITY.md               private vulnerability reporting and response SLAs
├── CODE_OF_CONDUCT.md        Contributor Covenant Code of Conduct
├── LICENSE, NOTICE           Apache License 2.0 and attribution notice
├── TRADEMARKS.md             what you may and may not do with the name/logo
├── THIRD_PARTY_NOTICES.md    licenses of every resolved npm dependency
├── sbom.cdx.json             CycloneDX 1.5 software bill of materials
├── package.json              workspace root: build/test scripts, engines, pnpm pin
├── pnpm-workspace.yaml       workspace members + security overrides
├── pnpm-lock.yaml            pinned dependency graph (do not hand-edit)
├── tsconfig.base.json        shared TypeScript compiler settings (ES2022, ESNext)
├── docs/
│   ├── ARCHITECTURE.md       how the server is put together (start here for code)
│   └── public/               project-wide guides shared across the ecosystem
│       ├── README.md         guide hub, keys you might need
│       ├── SETUP.md          build-from-source guide (all components)
│       ├── INSTALL.md        installer status
│       ├── USER_GUIDE.md     preview vs repair boundary
│       ├── DEVELOP_JFX.md    write and preview a JFX package
│       ├── CONTRIBUTING.md   long-form contribution rules
│       ├── RELEASE_STATUS.md what is verified, what is not
│       └── examples/         preview.jfx.json + check-jfx-example.mjs
└── packages/
    ├── mcp-server/           the MCP server (@justfixit/mcp-server)
    │   ├── src/
    │   │   ├── server.ts     tool registration, stdio + HTTP transports, CORS, TLS gate
    │   │   ├── http.ts       HTTP entry point (forces transport=http)
    │   │   ├── config.ts     environment parsing, API host allowlist
    │   │   ├── auth.ts       API-key check, rate limiter, auth headers
    │   │   ├── retry.ts      fetch with exponential backoff
    │   │   ├── cache.ts      LRU cache (not wired yet)
    │   │   ├── queue.ts      offline queue (not wired yet)
    │   │   ├── audit.ts      audit log + structured logs (not wired yet)
    │   │   ├── observability.ts  Sentry + OpenTelemetry, off unless configured
    │   │   ├── tool-metrics.ts   per-tool OTel spans
    │   │   ├── index.ts      public library exports & cross-platform stdio bin
    │   │   └── tools/        one file per MCP tool
    │   └── tests/            vitest suites (all HTTP is mocked)
    └── shared-types/         @justfixit/shared-types (interfaces only)
        └── src/
            ├── index.ts      SystemState, JfxPackage, DiagnosisResult, …
            └── collection-manifest.ts  which system fields may leave the machine
```

`docs/public/` is shared across the four repositories, so a few of its commands refer to packages that live in `justfixit-jfx`, `justfixit-agent`, or `justfixit-cloud-ce` (for example `@justfixit/jfx-lang`). In this repository use the commands in [Build and test](#build-and-test).

## Build and test

These are the documented commands; they come from `package.json` scripts.

```sh
pnpm install --frozen-lockfile     # never edit the lockfile to make it pass
pnpm build                         # pnpm -r --workspace-concurrency=1 build (tsc)
pnpm test                          # pnpm -r test  ->  vitest run in mcp-server
```

Useful variants:

```sh
pnpm --filter @justfixit/shared-types build
pnpm --filter @justfixit/mcp-server build
pnpm --filter @justfixit/mcp-server exec vitest run --pool=forks
pnpm --filter @justfixit/mcp-server exec vitest run tests/tools/execute-fix.test.ts
pnpm --filter @justfixit/mcp-server dev        # tsx watch, stdio
pnpm --filter @justfixit/mcp-server dev:http   # tsx watch, HTTP
pnpm --filter @justfixit/mcp-server lint       # needs an ESLint config; TODO: none is exported
```

The tests use a fake `fetch`, so they never call the network and need no key. `tests/helpers.ts` contains a fake `jfx_…` key that secret scanners may flag; it is test data.

## Running the server

### stdio (for Claude Desktop, Claude Code, Cursor, and IDE MCP clients)

Start a local [`justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce) server on `http://127.0.0.1:8080` first, with a key generated as `export CLOUD_CE_API_KEY="jfx_$(openssl rand -hex 24)"`, or point at your own Repair API. Use that same value as `JUSTFIXIT_API_KEY` below; a key without the `jfx_` prefix is refused by this server.

Replace `/absolute/path/to/justfixit-mcp` with the path to your local clone.

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows, `~/.config/Claude/claude_desktop_config.json` on Linux):

```json
{
  "mcpServers": {
    "justfixit": {
      "command": "node",
      "args": ["/absolute/path/to/justfixit-mcp/packages/mcp-server/dist/index.js"],
      "env": {
        "JUSTFIXIT_API_URL": "http://127.0.0.1:8080",
        "JUSTFIXIT_API_KEY": "jfx_replace_with_your_cloud_ce_api_key"
      }
    }
  }
}
```

**Claude Code** (CLI):

```bash
claude mcp add justfixit \
  -e JUSTFIXIT_API_URL=http://127.0.0.1:8080 \
  -e JUSTFIXIT_API_KEY="$CLOUD_CE_API_KEY" \
  -- node /absolute/path/to/justfixit-mcp/packages/mcp-server/dist/index.js
```

**Cursor** (`.cursor/mcp.json` in your workspace, or `~/.cursor/mcp.json` globally):

```json
{
  "mcpServers": {
    "justfixit": {
      "command": "node",
      "args": ["/absolute/path/to/justfixit-mcp/packages/mcp-server/dist/index.js"],
      "env": {
        "JUSTFIXIT_API_URL": "http://127.0.0.1:8080",
        "JUSTFIXIT_API_KEY": "jfx_replace_with_your_cloud_ce_api_key"
      }
    }
  }
}
```

Log lines go to stderr (`[justfixit] MCP server started (transport=stdio, …)`), so they never corrupt the protocol stream on stdout.

### Streamable HTTP

Streamable HTTP requires an inbound Bearer credential (`JUSTFIXIT_MCP_HTTP_AUTH_TOKEN`, minimum 32 characters):

```sh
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

The server never prints the token. Generating it inline on the `node` command line leaves no copy for the client, so every request gets `401`. To configure an MCP client in another terminal, print the value once with `echo "$JUSTFIXIT_MCP_HTTP_AUTH_TOKEN"` and set it as that client's `Authorization: Bearer <token>` header. Do not commit it.

| Method and path | Purpose |
| --- | --- |
| `POST /mcp` | MCP JSON-RPC requests (`Authorization: Bearer <token>` required) |
| `GET /mcp` | server-sent events stream for server-initiated messages (`Authorization: Bearer <token>` required) |
| `DELETE /mcp` | end a session (`Authorization: Bearer <token>` required) |
| `GET /health` | liveness probe (`Host` and `Origin` validated) |
| `OPTIONS *` | CORS preflight (`Host` and `Origin` validated) |

Rules enforced in `server.ts`:

- **Inbound Bearer auth:** `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` (minimum 32 chars, no whitespace) is mandatory at HTTP startup. Every `POST`, `GET`, and `DELETE` to `/mcp` is verified via `crypto.timingSafeEqual`; missing or invalid credentials receive `401 Unauthorized` with `WWW-Authenticate: Bearer`.
- **Host validation:** Every HTTP request must supply a `Host` header matching the bound host/port (plus any bare hostnames listed in `JUSTFIXIT_MCP_ALLOWED_HOSTS`); unexpected hosts receive `403 Forbidden` (DNS-rebinding protection).
- **Strict Origin validation:** Whenever an `Origin` header is present, it must match the built-in origin allowlist (`https://app.justfixit.ai`, `https://dashboard.justfixit.ai`, `https://staging.justfixit.ai`, and `localhost`/`127.0.0.1` on ports 3000, 3001, and 5173) or `JUSTFIXIT_MCP_ALLOWED_ORIGINS`. Any other `Origin` receives `403 Forbidden` with no `Access-Control-Allow-Origin` header.
- **Consent separation:** In-band MCP elicitation is disabled on Streamable HTTP transport so an HTTP caller cannot approve its own `justfixit_execute_fix` call. Execution over HTTP fails closed unless an embedding server configures an explicit server-side `verifyOutOfBandApproval` verifier.
- **Non-loopback TLS:** Binding to anything other than `localhost`, `127.0.0.1`, or `::1` without `JUSTFIXIT_TLS_CERT` **and** `JUSTFIXIT_TLS_KEY` makes the server refuse to start.
- **Sessions:** Stateful `mcp-session-id` sessions are on by default; set `JUSTFIXIT_ENABLE_SESSIONS=false` for stateless mode. In stateless mode every `POST /mcp` is handled on its own (no `mcp-session-id` is issued) and `GET`/`DELETE /mcp` return `405`; Bearer auth, `Host`/`Origin` checks, and the HTTP consent refusal apply to every request.

## Configuration (environment variables)

All configuration is read in `src/config.ts` (`loadConfig`) and `src/observability.ts`. Nothing is read from files.

| Variable | Default | Meaning |
| --- | --- | --- |
| `JUSTFIXIT_API_URL` | *required* | Explicit Repair API base URL. Startup fails closed when unset unless `JUSTFIXIT_USE_HOSTED_API=true`. Off-loopback hosts require `https://`; loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) allow `http://` or `https://`. `0.0.0.0`, `::`, cloud metadata IPs, wildcards, and URL credentials are rejected. |
| `JUSTFIXIT_USE_HOSTED_API` | unset | Set to exact string `true` to explicitly opt into `https://api.justfixit.ai` when `JUSTFIXIT_API_URL` is unset. |
| `JUSTFIXIT_ALLOWED_API_HOSTS` | unset | Optional comma-separated bare hostnames added to the outbound HTTPS API allowlist for self-hosted deployments (wildcards, ports, paths, `0.0.0.0`, and metadata hosts are rejected). |
| `JUSTFIXIT_API_KEY` | empty | Your `jfx_…` key. Checked for shape only (`jfx_` prefix, length >= 8); the API does the real check. Empty means every tool returns "API key is required". |
| `JUSTFIXIT_MCP_HTTP_AUTH_TOKEN` | *required for HTTP* | Inbound Bearer credential (>= 32 chars, no whitespace) verified via `crypto.timingSafeEqual` on every `/mcp` HTTP request. Startup fails closed on HTTP transport if missing or too short. |
| `JUSTFIXIT_MCP_ALLOWED_HOSTS` | unset | Optional comma-separated extra hostnames allowed in the HTTP `Host` header (DNS-rebinding protection). |
| `JUSTFIXIT_MCP_ALLOWED_ORIGINS` | unset | Optional comma-separated extra browser origins (`https://...` or loopback `http://...`) allowed in the HTTP `Origin` header. Any unlisted `Origin` is rejected with `403 Forbidden`. |
| `JUSTFIXIT_MODE` | `local` | `local` or `cloud`. Sent as the `X-JustFixIt-Mode` header; `execute_fix` sends `agent_id` `local-agent` or `cloud-agent` accordingly. |
| `JUSTFIXIT_TRANSPORT` | `stdio` | `stdio` or `http`. `dist/http.js` forces `http`. |
| `JUSTFIXIT_HOST` | `127.0.0.1` | HTTP bind address. Non-loopback needs TLS. |
| `JUSTFIXIT_PORT` | `3001` | HTTP port (1–65535, digits only; anything else stops startup). |
| `JUSTFIXIT_ENABLE_SESSIONS` | `true` | Stateful HTTP sessions (`true`/`1`/`false`/`0`). |
| `JUSTFIXIT_TLS_CERT`, `JUSTFIXIT_TLS_KEY` | unset | Paths to PEM certificate and key for HTTPS. |
| `JUSTFIXIT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `JUSTFIXIT_REQUEST_TIMEOUT_MS` | `30000` | Per-attempt timeout. |
| `JUSTFIXIT_RATE_LIMIT` | `100` | Tool calls per minute per API key (sliding window). |
| `JUSTFIXIT_MAX_RETRIES` | `3` | Extra attempts after the first (0–10). Invalid values fall back to 3 with a warning. |
| `JUSTFIXIT_RETRY_BASE_DELAY_MS` | `1000` | Backoff base: `base × 2^attempt + jitter`. Retries only on 429, 5xx, network errors, and timeouts. |
| `JUSTFIXIT_CACHE_MAX_ENTRIES`, `JUSTFIXIT_CACHE_TTL_MS`, `JUSTFIXIT_QUEUE_MAX_SIZE` | 100, 300000, 50 | Parsed, but the cache and queue are not wired in yet (see [Status and known gaps](#status-and-known-gaps)). |
| `JUSTFIXIT_STRUCTURED_LOGS` | unset | `true` writes JSON log lines from the audit module (not wired yet). |
| `SENTRY_DSN` | unset | Crash/error reporting to **your** Sentry project. Without it Sentry is never initialised. |
| `JUSTFIXIT_SENTRY_ENABLED` | `true` | Set `false` to keep Sentry off even with a DSN. |
| `SENTRY_RELEASE`, `NODE_ENV` | — | Sentry release and environment labels. |
| `GCP_PROJECT_ID` | unset | Turns on OpenTelemetry export to Google Cloud Trace/Monitoring for that project. Without it OTel is off. |
| `JUSTFIXIT_OTEL_ENABLED` | `true` | Set `false` to keep OTel off. |
| `OTEL_SERVICE_NAME`, `OTEL_SERVICE_VERSION` | `mcp-server`, `0.2.0-preview` | OTel resource labels. |

No official DSN, project, or key is built in. Never commit real values.

## The six MCP tools

Registered in `src/server.ts`; handlers in `src/tools/`.

| Tool | Input (main fields) | API call |
| --- | --- | --- |
| `justfixit_diagnose` | `system_state`: `os`, `hardware`, `software[]`, `services[]`, `processes[]`, `errors[]`, `network`, `disk[]`, `symptoms[]` | `POST /api/v1/diagnose` |
| `justfixit_get_fix` | `problem_id`, optional `system_profile {platform, arch}`, `tier_preference` (`vendor_only`, `community`, `experimental`) | `GET /api/v1/fix/{problem_id}` |
| `justfixit_execute_fix` | `package_id`, `package_version` (safe characters only), optional `confirmation_token` (from `justfixit_get_fix`), optional `problem_id`; `user_confirmed` is ignored | `POST /api/v1/fix/execute` after transport-appropriate consent |
| `justfixit_report_outcome` | `fix_id`, `execution_id` (required), `outcome` (`success`, `failure`, `partial`, `rollback`), `health_delta`, optional `problem_id`, `execution_time_seconds` (omitted when absent) | `POST /api/v1/outcome` |
| `justfixit_search` | `query`, optional `platform`, `tier`, `min_score` (0–1), `limit` (<= 100, default 10) | `GET /api/v1/search?…` |
| `justfixit_get_system_health` | optional `metrics[]` | `GET /health` (not under `/api/v1`) |

Every handler checks the API key shape → checks the rate limit → validates input with Zod → calls the API with `Authorization: Bearer <key>` → returns JSON text content, or `isError: true` with a message.

### `justfixit_execute_fix`

1. **Stdio transport (interactive human elicitation):** The server shows the user an MCP elicitation confirmation form stating clearly that this MCP server only forwards an authenticated approval request to `JUSTFIXIT_API_URL` and does not execute repairs, create snapshots, verify signatures, or monitor health locally. Only an `accept` with `confirm_execution: true` continues (`consent_method: "elicitation"`). If elicitation is unavailable, declines, cancels, or throws, execution fails closed — caller-asserted `user_confirmed: true` is **never** trusted for authorization.
2. **Streamable HTTP transport (out-of-band human approval only):** In-band MCP elicitation is disabled because an HTTP client could answer its own prompt. Execution fails closed unless the embedding server supplies a server-verified `verifyOutOfBandApproval` callback (`consent_method: "out_of_band"`).
3. The forwarded request to the API carries `confirmation_token` (when supplied), `consent_method`, and `consent_timestamp`.

**Remote dispatch boundary:** `POST /api/v1/fix/execute` validates the `confirmation_token`, user consent, and risk metadata and returns approval and an execution ID; it does **not** dispatch work directly to a local agent or return a completed repair outcome. Snapshot creation, signature verification, rollback, and health monitoring belong to the downstream Repair API and/or separately invoked local agent (`justfixit-agent`).

## How it talks to the rest of JustFixIt

```text
MCP client (Claude Desktop, Claude Code, Cursor, custom agent)
      │  MCP over stdio or Streamable HTTP
      ▼
justfixit-mcp  ──HTTPS + Bearer jfx_… key──▶  Repair API (hosted, or yours on localhost)

Separate local-agent execution: signed catalog → agent safety gates → repair
(No implemented Repair API → local-agent dispatch in this flow.)
```

- **The hosted API is optional, but remote tools require some API.** The server is a thin client. If `JUSTFIXIT_API_URL` points at nothing, every tool returns a network error after retries. If the key is missing, every tool returns an auth error immediately (no request is made).
- **Offline behaviour:** there is none today beyond error messages. The offline queue exists in `queue.ts` but is not connected.
- **What leaves your machine:** exactly the tool arguments the MCP client sends (for `diagnose`, the whole `system_state` it built), plus the API key. The server does not add machine data. The agent's privacy filter (in `justfixit-agent`) is not applied here, so an MCP client that sends raw hostnames or paths sends them as-is. **TODO:** decide whether `shared-types/src/collection-manifest.ts` should be enforced in this server.
- **Self-hosting the API:** use the Apache-2.0 [`JustFixIt-AI/justfixit-cloud-ce`](https://github.com/JustFixIt-AI/justfixit-cloud-ce) Community Edition server (`packages/cloud-ce`, Docker Compose & BYO-GCP Cloud Run starter) for single-tenant self-hosting against the `/api/v1/*` contract. The commercial multi-tenant managed cloud (`api.justfixit.ai`) remains closed source.
- **The agent has its own MCP server too.** `justfixit-agent` contains a native Rust MCP server (`crates/justfixit-agent/src/mcp/`) with the same tool names except `justfixit_health` instead of `justfixit_get_system_health`. That native execution handler still forwards an API approval request without `confirmation_token` (currently 403); it does not call the agent's gated executor. Native MCP diagnosis forwards supplied system state without the typed privacy sanitizer. Neither MCP adapter establishes local execution or anonymized/offline diagnosis. Separately invoked local catalog/IPC or CLI execution has its own gates.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## JFX in one page

JFX is the fix format. A package is JSON with these required top-level keys (`packages/jfx-lang/src/schema/jfx-package.schema.json` in `justfixit-jfx`):

| Key | Purpose |
| --- | --- |
| `jfx_version` | Language version, currently `"1.0"`. |
| `package_id` | Reverse-DNS id, for example `com.generic.dns-cache.flush`. |
| `version` | Package version (semver). |
| `metadata` | Name, description, author, `platform` (`windows`/`macos`/`linux`), category, `risk_level`, time estimate, reboot flag, tags. |
| `signatures` | `content_hash` (`sha256:` over the canonical package minus `signatures`) and, for official packages, an Ed25519 `platform` or `vendor` signature. |
| `diagnostics` | `detection_rules` plus `applies_when` (`ALL`/`ANY`). |
| `prerequisites` | Checks that must pass before running. |
| `execution` | `steps[]` (and optional `pre_flight[]`), each `{ step, op, on_fail, timeout_seconds }`. |
| `rollback` | Steps that undo the change. |
| `verification` | `success_criteria` that prove it worked. |
| `provenance` (optional) | Who or what produced it (`generated_by`: for community packages `"human"`). |

Each `op` is one line from a fixed vocabulary of 52 operations, such as `FLUSH_DNS`, `RESTART_SERVICE 'name'`, `BACKUP_FILE '/path'`, `GET_OS_VERSION → $os_version`. `on_fail` is one of `CONTINUE`, `ROLLBACK`, `LOG_WARNING`, `ABORT`, `RETRY`. There is no free-form shell: system tools are limited to an allowlist (`sfc`, `dism`, `diskutil`, …) and sensitive paths are denied.

A minimal read-only example lives in [docs/public/examples/preview.jfx.json](docs/public/examples/preview.jfx.json).

## Writing and submitting a JFX fix

Fixes are authored and checked with the toolkit in **`justfixit-jfx`**, not in this repository. The short path:

1. Clone `justfixit-jfx` and follow its README (`pnpm install --frozen-lockfile`, `pnpm build`).
2. Copy `docs/public/examples/preview.jfx.json`, change `package_id`, `metadata`, the steps, rollback, and verification.
3. Preview it with the CLI (dry-run is the default):
   `pnpm --filter @justfixit/jfx-lang cli --dry-run my-fix.jfx.json`
4. Open a pull request in `justfixit-jfx` with the package, what problem it fixes, which OS you previewed it on, and how rollback works. Do not sign it with a key you call official, and do not invent signatures.
5. Maintainers review it. Only they can sign a package with the official key.

Full walkthrough: [docs/public/DEVELOP_JFX.md](docs/public/DEVELOP_JFX.md).

## Signing and trust model

- Official fix packages carry an **Ed25519** signature over the UTF-8 bytes of their `content_hash` string. The hash is SHA-256 over the RFC 8785 (JCS) canonical JSON of the package without its `signatures` block.
- The **local agent** decides what to trust: it compiles in the official public key (`config/trust/jfx-production-public-key.hex` in `justfixit-agent`) and refuses unsigned or tampered packages before they are cached or executed. Forks can build an agent that trusts their own key.
- **This MCP server holds no keys and verifies nothing.** It forwards the request; trust is enforced where the code runs.
- Your `jfx_…` API key is a credential. The server never logs it in full (`maskApiKey` keeps the last four characters) and refuses API hosts outside the allowlist so a misconfigured URL cannot leak it.

Details: the `justfixit-jfx` and `justfixit-agent` READMEs and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#5-trust-boundaries).

## Contributing

**How to contribute & submit a PR:**

1. **Fork & branch:** Fork `JustFixIt-AI/justfixit-mcp`, create a focused branch off `main` (one coherent change per PR), and search existing GitHub issues first (open an issue for larger changes).
2. **Build & test locally:** Run `pnpm install --frozen-lockfile && pnpm build && pnpm test` (no network, API keys, or paid accounts required). Add or update unit tests covering any behavioral or security-boundary change.
3. **Commit with DCO sign-off:** Every commit must include a [Developer Certificate of Origin (DCO 1.1)](https://developercertificate.org/) `Signed-off-by:` trailer (`git commit -s`). **No CLA is required.**
   ```sh
   git commit -s -m "fix(server): describe your change"
   ```
4. **Open a pull request against `main`:** Reference the related issue (`Fixes #<number>`), summarize what changed and how you tested it (OS, Node/pnpm versions, pass/fail counts), and wait for fork-safe public CI (build, tests, secret scan, docs link check, dependency review, DCO) and maintainer review.

Full guides: [CONTRIBUTING.md](CONTRIBUTING.md) (short version), [docs/public/CONTRIBUTING.md](docs/public/CONTRIBUTING.md) (full rules), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [GOVERNANCE.md](GOVERNANCE.md), and [MAINTAINERS.md](MAINTAINERS.md).

## Security reporting

Please do **not** open a public GitHub issue for a security vulnerability. Follow [SECURITY.md](SECURITY.md): use GitHub's Private Vulnerability Reporting (**Security** tab → **Report a vulnerability**) or email `security@justfixit.ai`. Include the version or commit, steps to reproduce, and impact.

## Which licenses you submit under

Every pull request must include a [Developer Certificate of Origin (DCO 1.1)](https://developercertificate.org/) `Signed-off-by:` trailer (`git commit -s`). **No Contributor License Agreement (CLA) is required.**

| What you contribute | License you submit under | Notes |
| --- | --- | --- |
| MCP server source code (`packages/*`), schemas, docs, and tests in this repo | **Apache License 2.0** | See [LICENSE](LICENSE) and [NOTICE](NOTICE). |
| Community JFX fix packages submitted for the published fix catalog | **CC BY-SA 4.0** | Submitted unsigned via PR to [`JustFixIt-AI/justfixit-jfx`](https://github.com/JustFixIt-AI/justfixit-jfx); maintainers review, test, and sign with the official Ed25519 key. |
| Brand names, logos, and mascot artwork | **Reserved** ([TRADEMARKS.md](TRADEMARKS.md)) | Not licensed under Apache-2.0; forks must replace brand assets. |

## Open source

| Component | Path | License |
| --- | --- | --- |
| MCP server | `packages/mcp-server` | Apache-2.0 |
| Shared types | `packages/shared-types` | Apache-2.0 |
| Guides and examples | `docs/` | Apache-2.0 |

Nothing else is included in this repository. The hosted Repair API and the maintainers' build and test infrastructure are not open source.

## License

### Published Licenses & Governance

| Document / Resource | Purpose |
| --- | --- |
| [LICENSE](LICENSE) | Apache License 2.0 covering all code, schemas, docs, and tests in this repository |
| [NOTICE](NOTICE) | Attribution notice for JustFixIt.AI LLC |
| [TRADEMARKS.md](TRADEMARKS.md) | Rules for the JustFixIt name, logo, and mascot artwork (not Apache-2.0) |
| [GOVERNANCE.md](GOVERNANCE.md) | Decision-making, PR review gates, DCO policy, and release process |
| [MAINTAINERS.md](MAINTAINERS.md) | Active maintainers and security/legal contacts |
| [SECURITY.md](SECURITY.md) | Private vulnerability reporting channels, scope, and response timelines |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) / [sbom.cdx.json](sbom.cdx.json) | Third-party dependency licenses and CycloneDX 1.5 SBOM |
| [justfixit.ai/support](https://justfixit.ai/support) | Ad-free support resources |
| [legal.justfixit.ai](https://legal.justfixit.ai) | Published Terms of Service, Privacy Policy, and Legal FAQ |

- **Fix catalog:** the official JFX fix catalog is published separately under **CC BY-SA 4.0** (see [LICENSE-CC-BY-SA-4.0](LICENSE-CC-BY-SA-4.0)). It is not part of this repository.

Copyright 2026 JustFixIt.AI LLC.
