# Contributing to justfixit-mcp

Thank you for helping. This file is the short, practical version. The full
rules, including what each kind of contribution must include, are in
[docs/public/CONTRIBUTING.md](docs/public/CONTRIBUTING.md).

You never need a maintainer account, a signing key, a paid AI account, or
access to the maintainers' private infrastructure to contribute.

## 1. Before you start

- Search the GitHub issues. If nothing covers your change, open an issue that
  says what is wrong, how to reproduce it, what you plan to change, and how you
  will prove it works.
- For anything larger than a small fix, wait for a maintainer to agree with
  the approach before writing a lot of code.
- Security problems: do **not** open a public issue. Follow
  [SECURITY.md](SECURITY.md) to use GitHub Private Vulnerability Reporting or
  email `security@justfixit.ai`.

## 2. Set up

Install **Node 22–26** and standalone **`pnpm@10`** (`npm install -g pnpm@10`;
Corepack was removed in Node 25+, and standalone `pnpm` honors the pinned
`packageManager` automatically). Then:

```sh
git clone https://github.com/<you>/justfixit-mcp.git
cd justfixit-mcp
pnpm install --frozen-lockfile
pnpm build
```

## 3. Make the change

- One coherent change per pull request.
- Follow the existing style of the file you touch. TypeScript is strict ES
  modules (`tsconfig.base.json`); validate every tool input with zod.
- Add or update tests. Tests must not need the network, a real API key, a paid
  model, or a real repair on your machine.
- Update the affected `CHANGELOG.md` (where the package has one) and any docs
  your change makes wrong.
- Never commit keys, tokens, `.env` files, private data, or real personal
  paths. Use clearly fake test values.
- Do not hand-edit lockfiles to make an install pass. Open an issue with the
  full error instead.

## 4. Check it locally

```sh
pnpm build
pnpm test
```

Standalone ESLint is not configured in this repository; `pnpm build` runs
strict TypeScript typechecking (`tsc`).

Security-sensitive areas need extra care and tests: the API host allowlist
(`config.ts`), HTTP authentication, Host/Origin validation, TLS enforcement and
CORS (`server.ts`, `http.ts`), the fail-closed consent gate
(`tools/execute-fix.ts`), and anything that handles credentials.

Write down exactly what you ran, on which OS, and the result. If you could
not run something (for example a platform you do not have), say so.

## 5. Open the pull request

1. Fork the repository and push a branch.
2. Open a pull request against `main` that references the issue
   (`Fixes #<number>`).
3. Describe what changed, why, how you tested it, and any risk (especially
   anything that can change a user's machine).
4. Fork-safe public CI checks DCO sign-off and runs build/test gates; a human
   maintainer reviews and merges the PR.

## Developer Certificate of Origin (DCO)

Every commit in a pull request requires a [DCO 1.1](https://developercertificate.org/)
sign-off. By signing off, you certify that you wrote the change or otherwise
have the right to submit it under the project's open-source license.

This is a rights-to-submit certification in the commit message, not a
cryptographic package signature. It requires no maintainer signing key.

Use your real name and an email address where you can be reached. Add your
sign-off when committing with `git commit -s` (or `--signoff`):

```text
Signed-off-by: Your Name <you@example.com>
```

Keep existing contributors' sign-offs when submitting their work and add your
own. Public pull-request CI enforces valid `Signed-off-by:` trailers. Never add
someone else's certification without their authorization.

## Fix packages (JFX)

Fix packages are not authored in this repository. Use `justfixit-jfx` and its
[DEVELOP_JFX guide](docs/public/DEVELOP_JFX.md).

## License of contributions

Unless you say otherwise, code you contribute is licensed under the
[Apache License 2.0](LICENSE), the same as the project (Apache-2.0 section 5).
Do not contribute brand artwork; the JustFixIt name, logo, and mascot are
reserved (see [TRADEMARKS.md](TRADEMARKS.md)).

## Code of conduct

This repository follows the Contributor Covenant Code of Conduct. Please read
and follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
