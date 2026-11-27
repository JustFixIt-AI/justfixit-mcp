# Contributing to justfixit-mcp

Thank you for helping. This file is the short, practical version. The full
rules, including what each kind of contribution must include, are in
[docs/public/CONTRIBUTING.md](docs/public/CONTRIBUTING.md).

You never need a maintainer account, a signing key, a paid AI account or
access to the maintainers' private infrastructure to contribute.

## 1. Before you start

- Search the GitHub issues. If nothing covers your change, open an issue that
  says what is wrong, how to reproduce it, what you plan to change and how you
  will prove it works.
- For anything larger than a small fix, wait for a maintainer to agree with
  the approach before writing a lot of code.
- Security problems: do **not** open a public issue. See
  [Security reporting](README.md#security-reporting).

## 2. Set up

Install Node 24 and enable Corepack (pnpm 10.34.5 is pinned), then:

```sh
git clone https://github.com/<you>/justfixit-mcp.git
cd justfixit-mcp
pnpm install --frozen-lockfile
pnpm build
```

## 3. Make the change

- One coherent change per pull request.
- Follow the existing style of the file you touch. TypeScript is strict ES modules (`tsconfig.base.json`); validate every tool input with zod.
- Add or update tests. Tests must not need the network, a real API key, a paid
  model or a real repair on your machine.
- Update the affected `CHANGELOG.md` (where the package has one) and any docs
  your change makes wrong.
- Never commit keys, tokens, `.env` files, private data or real personal
  paths. Use clearly fake test values.
- Do not hand-edit lockfiles to make an install pass. Open an issue with the
  full error instead.

## 4. Check it locally

```sh
pnpm build
pnpm --filter @justfixit/mcp-server exec vitest run --pool=forks
```

Security-sensitive areas need extra care and tests: the API host allowlist
(`config.ts`), TLS enforcement and CORS (`server.ts`), the consent gate
(`tools/execute-fix.ts`) and anything that handles the API key.

Write down exactly what you ran, on which OS, and the result. If you could
not run something (for example a platform you do not have), say so.

## 5. Open the pull request

1. Fork the repository and push a branch.
2. Open a pull request against `main` that references the issue
   (`Fixes #<number>`).
3. Describe what changed, why, how you tested it and any risk (especially
   anything that can change a user's machine).
4. A maintainer reviews it. Changes merge only after maintainer review.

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
own. Maintainers check every commit for this certification during review;
automated checking is not yet provided. Never add someone else's certification
without their authorization.

**TODO (maintainers):** add CODEOWNERS and the public pull-request CI workflow.

## Fix packages (JFX)

Fix packages are not authored in this repository. Use `justfixit-jfx` and its [DEVELOP_JFX guide](docs/public/DEVELOP_JFX.md).

## License of contributions

Unless you say otherwise, code you contribute is licensed under the
[Apache License 2.0](LICENSE), the same as the project (Apache-2.0
section 5). Do not contribute brand artwork; the JustFixIt name, logo and
mascot are reserved (see [TRADEMARKS.md](TRADEMARKS.md)).

## Code of conduct

Be respectful and assume good faith. **TODO (maintainers):** adopt and link a
code of conduct before the repository becomes public.
