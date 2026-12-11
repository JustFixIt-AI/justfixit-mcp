/**
 * Deterministic contract tests for `packages/mcp-server/Dockerfile`.
 *
 * Ensures container builds stay pinned to Node >= 22 multi-stage slim images,
 * deterministic `--frozen-lockfile` installation, `--ignore-scripts` during
 * `--prod` pruning, and non-root `USER node` runtime execution.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mcpServerRoot = resolve(here, "..");
const dockerfilePath = resolve(mcpServerRoot, "Dockerfile");
const hasDockerfile = existsSync(dockerfilePath);

describe.skipIf(!hasDockerfile)("packages/mcp-server/Dockerfile contract", () => {
  const dockerfile = hasDockerfile ? readFileSync(dockerfilePath, "utf8") : "";
  const lines = dockerfile
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  it("uses Node >= 22 slim images across all FROM stages and runs as non-root USER node", () => {
    const fromLines = lines.filter((line) => /^FROM\s+/i.test(line));
    expect(fromLines.length, "Dockerfile must declare multi-stage FROM images").toBeGreaterThanOrEqual(2);
    for (const fromLine of fromLines) {
      const match = fromLine.match(/^FROM\s+node:(\d+)(?:\.\d+)*(?:-slim)\b/i);
      expect(match, `expected FROM node:<major>-slim, got '${fromLine}'`).not.toBeNull();
      expect(Number(match![1])).toBeGreaterThanOrEqual(22);
    }

    const lastFromIdx = lines.reduce(
      (last, line, idx) => (/^FROM\s+/i.test(line) ? idx : last),
      -1,
    );
    const runtimeLines = lines.slice(lastFromIdx + 1);
    const userNodeIdx = runtimeLines.findIndex((line) => /^USER\s+node$/i.test(line));
    const cmdIdx = runtimeLines.findIndex((line) => /^CMD\s+\["node",\s*"dist\/http\.js"\]$/.test(line));
    expect(userNodeIdx, "Runtime stage must drop privileges with USER node").toBeGreaterThan(-1);
    expect(cmdIdx, 'Runtime stage must end with CMD ["node", "dist/http.js"]').toBeGreaterThan(userNodeIdx);
  });

  it("installs pinned pnpm via npm (avoiding corepack) and uses --frozen-lockfile with --ignore-scripts on --prod prune", () => {
    expect(
      lines.some((line) => /\bcorepack\b/i.test(line)),
      "Dockerfile instructions must not invoke corepack",
    ).toBe(false);
    expect(
      lines.some((line) => line.includes("--no-frozen-lockfile")),
      "Dockerfile instructions must not pass --no-frozen-lockfile",
    ).toBe(false);

    const pnpmInstallToolLine = lines.find((line) =>
      /^RUN\s+npm\s+install\s+-g\s+pnpm@10\.34\.5$/.test(line),
    );
    expect(pnpmInstallToolLine, "Dockerfile must install pinned pnpm@10.34.5 via npm").toBeDefined();

    const frozenInstallLine = lines.find((line) =>
      /^RUN\s+pnpm\s+install\s+--frozen-lockfile\s+--filter\s+@justfixit\/mcp-server\.\.\.$/.test(line),
    );
    expect(frozenInstallLine, "Dockerfile must run pnpm install --frozen-lockfile for @justfixit/mcp-server...").toBeDefined();

    const prodPruneLine = lines.find((line) =>
      /^RUN\s+.*pnpm\s+install\b.*--prod\b/.test(line),
    );
    expect(prodPruneLine, "Dockerfile must prune devDependencies with pnpm install --prod").toBeDefined();
    expect(prodPruneLine).toContain("--frozen-lockfile");
    expect(prodPruneLine).toContain("--ignore-scripts");
  });

  it("builds @justfixit/shared-types before @justfixit/mcp-server and configures Cloud Run HTTP defaults", () => {
    const sharedBuildIdx = lines.findIndex((line) =>
      /^RUN\s+pnpm\s+--filter\s+@justfixit\/shared-types\s+build$/.test(line),
    );
    const mcpBuildIdx = lines.findIndex((line) =>
      /^RUN\s+pnpm\s+--filter\s+@justfixit\/mcp-server\s+build$/.test(line),
    );
    expect(sharedBuildIdx).toBeGreaterThan(-1);
    expect(mcpBuildIdx).toBeGreaterThan(sharedBuildIdx);

    const runtimeEnvLine = lines.find((line) => /^ENV\s+/.test(line));
    expect(runtimeEnvLine).toBeDefined();
    expect(runtimeEnvLine).toContain("PORT=8080");
    expect(runtimeEnvLine).toContain("NODE_ENV=production");
    expect(runtimeEnvLine).toContain("JUSTFIXIT_TRANSPORT=http");
    expect(runtimeEnvLine).toContain("JUSTFIXIT_HOST=0.0.0.0");

    expect(lines).toContain("EXPOSE 8080");
    expect(lines).toContain("WORKDIR /app/packages/mcp-server");
  });
});
