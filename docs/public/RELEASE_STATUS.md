# Release status (`justfixit-mcp`)

This is the public release status for **`JustFixIt-AI/justfixit-mcp`**
(`@justfixit/mcp-server` and `@justfixit/shared-types`). Public Terms of
Service, Privacy Policy, and Legal FAQ are published at
[legal.justfixit.ai](https://legal.justfixit.ai).

## Public Preview (live) & GA roadmap

- **Canonical public-first repository:** `JustFixIt-AI/justfixit-mcp` is the
  canonical Apache-2.0 open-source repository for `@justfixit/mcp-server` and
  `@justfixit/shared-types`, with public pull-request development, DCO
  sign-off, fork-safe public CI, automated secret scanning, attested tagged
  releases, and CycloneDX SBOM / third-party notices. See
  [GOVERNANCE.md](../../GOVERNANCE.md), [MAINTAINERS.md](../../MAINTAINERS.md),
  and [legal.justfixit.ai](https://legal.justfixit.ai).
- **Release tags:** `v0.3.0-preview` is the current preview tag (superseding
  `v0.2.0-preview`). Check out that tag or build from `main`.
- **Security note — do not use historical `v0.1.0` snapshots.** Those
  pre-cutover tags have been retired and replaced by `v0.2.0-preview` and later
  (`v0.3.0-preview`), which fix unsafe defaults from `v0.1.0`:
  - `justfixit-jfx` `v0.1.0`: the JFX CLI executed packages by default and did
    not verify signatures.
  - `justfixit-mcp` `v0.1.0`: the Streamable HTTP transport had no inbound
    authentication, and `justfixit_execute_fix` accepted caller-asserted consent.
  - `justfixit-cloud-ce` `v0.1.0`: the server served a catalog without verifying
    its signature.
  In this repository `v0.2.0-preview` adds mandatory inbound Bearer
  authentication, `Host`/`Origin` checks, a fail-closed consent gate and an
  explicit `JUSTFIXIT_API_URL`.
- **Safety defaults active:** startup fails closed unless `JUSTFIXIT_API_URL`
  (or explicit `JUSTFIXIT_USE_HOSTED_API=true`) is configured, non-loopback
  HTTP requires TLS, and `justfixit_execute_fix` refuses caller-asserted
  consent fallbacks.

## How changes are checked

- **Public CI (active):** fork-safe GitHub Actions workflows run with zero
  secrets on pull requests and `main` pushes, checking DCO sign-off,
  `pnpm install --frozen-lockfile`, `pnpm build`, and `pnpm test` for
  `@justfixit/mcp-server`. See
  [justfixit-mcp Actions](https://github.com/JustFixIt-AI/justfixit-mcp/actions)
  for live run status and current test counts.
- **Not in public CI:** hosted backend integration and real-device repairs are
  not executed in public CI. The maintainers' worker farm and hardware labs are
  not part of the open-source release (see the
  [guide hub](README.md#worker-farm-and-labs-are-not-part-of-the-open-source-release)).

## What the build guide was verified on

For current test counts on any commit, inspect the live workflow logs in
[justfixit-mcp Actions](https://github.com/JustFixIt-AI/justfixit-mcp/actions).

Dated functional-readiness baseline observed on **2026-12-09** (macOS arm64,
Node 26.8, standalone pnpm 10.34.5; Linux x86_64 verified in CI):

| Package in `justfixit-mcp` | Verification Scope | Platforms |
| --- | --- | --- |
| `@justfixit/mcp-server` | Vitest suite (stdio & Streamable HTTP transports, SSRF/origin allowlist, TLS enforcement, bounded sessions, fail-closed consent gate, retry policy) | macOS arm64, Linux x86_64 CI |
| `@justfixit/shared-types` | Strict TypeScript compilation (`tsc`) | macOS arm64, Linux x86_64 CI |

Package versions in this repository are `0.2.0-preview`. The packages are not
published to npm; install and run from source per [SETUP.md](SETUP.md).
