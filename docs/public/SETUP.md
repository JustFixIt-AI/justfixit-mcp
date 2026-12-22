# Build `justfixit-mcp` from source

Anyone can clone, build, and test `justfixit-mcp` on their own machine. No
maintainer credential, cloud account, API key, signing key, or worker-farm
access is needed. See [release status](RELEASE_STATUS.md#how-changes-are-checked)
for how public CI checks this repository.

> The maintainers' worker farm and hardware labs are private and are not part of
> the open-source release. See
> [the guide hub](README.md#worker-farm-and-labs-are-not-part-of-the-open-source-release).

What was verified on which platform is recorded in
[release status](RELEASE_STATUS.md#what-the-build-guide-was-verified-on).

## Components in this repository

| Package | Path | What you get |
| --- | --- | --- |
| `@justfixit/shared-types` | `packages/shared-types` | Shared protocol TypeScript types |
| `@justfixit/mcp-server` | `packages/mcp-server` | Model Context Protocol server (`stdio` + Streamable HTTP) with zod validation, SSRF allowlist, and fail-closed consent gating |

## Supported build machines

- **Node.js:** **Node 22–26** (`engines`: `node >= 22`).
- **Package manager:** Standalone **`pnpm` 10** (`packageManager`: `pnpm@10.34.5`).
  Corepack was removed in Node 25+; install standalone `pnpm` once with
  `npm install -g pnpm@10` (standalone `pnpm` honors `packageManager`
  automatically).
- **RAM / Disk:** 4 GB RAM, ~1 GB free disk.

| Platform | Status |
| --- | --- |
| macOS arm64 | **Verified** |
| Linux x86_64 | **Verified** (CI) |
| Windows x86_64 | Unverified locally (standard Node/pnpm commands) |

## 1. Install prerequisites

Install Git and **Node 22–26** from [nodejs.org](https://nodejs.org) (or your
OS package manager), then install standalone `pnpm`:

```sh
npm install -g pnpm@10
node --version   # v22.x through v26.x
pnpm --version   # 10.34.5
```

## 2. Clone, build, and test

```sh
git clone https://github.com/JustFixIt-AI/justfixit-mcp.git
cd justfixit-mcp
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

All unit and transport tests run offline with zero external network calls or
API credentials.

## 3. Run the MCP server locally

`justfixit-mcp` fails closed at startup unless you explicitly point it at an API
endpoint (`JUSTFIXIT_API_URL`) or explicitly opt in to the hosted API
(`JUSTFIXIT_USE_HOSTED_API=true`). To connect to a local `justfixit-cloud-ce`
instance over stdio (`CLOUD_CE_API_KEY` is the key that instance was started
with, generated as `jfx_$(openssl rand -hex 24)`; the `jfx_` prefix is required):

```sh
JUSTFIXIT_API_URL="http://127.0.0.1:8080" \
JUSTFIXIT_API_KEY="$CLOUD_CE_API_KEY" \
node packages/mcp-server/dist/index.js
```

For custom off-loopback HTTPS API hosts, list the hostname explicitly in
`JUSTFIXIT_ALLOWED_API_HOSTS`. For Streamable HTTP transport, configure inbound
authentication and TLS (for non-loopback binds) per the root `README.md`.

See [Keys and credentials](README.md#keys-and-credentials-you-may-need-to-create)
and [release status](RELEASE_STATUS.md).

## Troubleshooting

- `env: corepack: No such file or directory`: Node 25+ removed Corepack. Run
  `npm install -g pnpm@10` instead.
- `Missing JUSTFIXIT_API_URL`: set `JUSTFIXIT_API_URL` (for example
  `http://127.0.0.1:8080` for local Cloud CE) or `JUSTFIXIT_USE_HOSTED_API=true`.
- Do not hand-edit `pnpm-lock.yaml` to make setup pass; open an issue with the
  full command output.
