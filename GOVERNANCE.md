# Governance

This document describes how **`JustFixIt-AI/justfixit-mcp`** is governed, how
changes are reviewed and merged, and how releases are managed.

`JustFixIt-AI/justfixit-mcp` is the canonical public-first open-source
repository for the JustFixIt MCP server (`@justfixit/mcp-server`) and shared
types (`@justfixit/shared-types`).

## License and Contribution Terms

- Source code, schemas, documentation, and tests in this repository are licensed
  under the [Apache License 2.0](LICENSE) (see also [NOTICE](NOTICE)).
- Every commit in a pull request requires a
  [Developer Certificate of Origin (DCO 1.1)](https://developercertificate.org/)
  `Signed-off-by:` trailer (`git commit -s`). **No Contributor License
  Agreement (CLA) is required.**
- Brand names, logos, and mascot artwork are reserved and not licensed under
  Apache-2.0; see [TRADEMARKS.md](TRADEMARKS.md).
- Terms of Service, Privacy Policy, and Legal FAQ are published at
  [legal.justfixit.ai](https://legal.justfixit.ai).

## Roles

- **Contributors:** anyone who opens issues, reports bugs, submits pull
  requests, reviews changes, or improves documentation.
- **Maintainers:** listed in [MAINTAINERS.md](MAINTAINERS.md). Maintainers
  triage issues, review pull requests, approve and merge changes, coordinate
  security advisories, and cut releases.
- **Project owner:** Scott Carlson (`@IAmScottCarlson`), responsible for
  organization-level governance, licensing, trademark policy, and final
  tie-breaking decisions.

## Decision-Making and Pull Request Workflow

1. **Open-first discussion:** Significant features, breaking changes, and
   security-boundary modifications should start with a public GitHub issue or
   pull request so design trade-offs are visible.
2. **Pull requests only:** Changes land on `main` through pull requests. Direct
   pushes to `main` are not used for normal development.
3. **Required gates before merge:**
   - Valid DCO `Signed-off-by:` trailer on every commit.
   - Green public CI checks (build, test suite, secret scan, docs link check,
     and dependency review).
   - Review and approval by a maintainer listed in
     [MAINTAINERS.md](MAINTAINERS.md) (with extra care for security-sensitive
     paths such as authentication, TLS, Host/Origin validation, SSRF allowlists,
     and the fail-closed consent gate).
4. **Consensus:** Routine decisions are made by lazy consensus among active
   maintainers. If maintainers cannot reach agreement, the project owner makes
   and documents the final decision publicly on the relevant issue or PR.

## Releases

- Tagged releases (`v*`) are built and attested from `main` by GitHub Actions
  ([`.github/workflows/release.yml`](.github/workflows/release.yml)) using
  GitHub-hosted runners, SHA-256 checksums, and build provenance attestations.
- Pre-release tags (`-beta`, `-rc`, `-alpha`, `-preview`) are marked as GitHub
  prereleases.
- See [docs/public/RELEASE_STATUS.md](docs/public/RELEASE_STATUS.md) for
  current release status and verification details.

## Security and Code of Conduct

- **Security vulnerabilities:** Do **not** open public issues. Report privately
  per [SECURITY.md](SECURITY.md) via GitHub Private Vulnerability Reporting or
  **[security@justfixit.ai](mailto:security@justfixit.ai)**.
- **Code of Conduct:** All participants are expected to follow
  [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Becoming a Maintainer

Sustained, high-quality contributions — code, security hardening, reviews,
testing, and documentation — are the path to maintainership. Current
maintainers nominate candidates publicly or privately, and additions are
recorded in [MAINTAINERS.md](MAINTAINERS.md) and `.github/CODEOWNERS` by pull
request.
