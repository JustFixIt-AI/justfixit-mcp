# Release status (`justfixit-mcp`)

This is the public release status for **`JustFixIt-AI/justfixit-mcp`**
(`@justfixit/mcp-server` and `@justfixit/shared-types`). Public Terms of
Service, Privacy Policy, and Legal FAQ are published at
[legal.justfixit.ai](https://legal.justfixit.ai).

## Wave 1 Public Preview (live) & Wave 2 GA roadmap

- **Source preview live:** `JustFixIt-AI/justfixit-mcp` is published as an
  Apache-2.0 curated snapshot with fork-safe public CI, automated secret
  scanning, private-reference checks, and CycloneDX SBOM / third-party notices.
- **Release tags:** `v0.1.0` was the initial Wave 1 preview tag; security fixes
  (fail-closed consent gate, explicit `JUSTFIXIT_API_URL`, origin allowlist,
  and HTTP transport authentication) landed on `main` afterwards. Build from
  `main` until the updated Wave 10 preview tag publishes.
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

npm package publication remains pending until the Wave 10 release cycle; install
and run from source per [SETUP.md](SETUP.md).
