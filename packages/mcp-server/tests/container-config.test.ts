/**
 * Static checks that the container files agree with what the server reads.
 *
 * The Dockerfile and the root Compose file live only in the monorepo, so the
 * suite skips itself where they are absent. Nothing here runs Docker.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dockerfilePath = join(packageRoot, "Dockerfile");
const composePath = join(packageRoot, "..", "..", "docker-compose.yml");

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function composeService(compose: string, name: string): string {
  const lines = normalizeNewlines(compose).split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {0,2}\S/.test(l));
  return rest.slice(0, end < 0 ? undefined : end).join("\n");
}

describe.skipIf(!existsSync(dockerfilePath))("mcp-server Dockerfile layout and port contract", () => {
  const dockerfile = existsSync(dockerfilePath)
    ? normalizeNewlines(readFileSync(dockerfilePath, "utf8"))
    : "";

  it("sets a port variable the server reads (JUSTFIXIT_PORT or PORT) and exposes the same port", () => {
    const portMatch = dockerfile.match(/^ENV\b[^\n]*\b(?:JUSTFIXIT_PORT|PORT)=(\d+)\b/m);
    expect(portMatch).not.toBeNull();
    const port = portMatch![1];
    expect(dockerfile).toMatch(new RegExp(`^EXPOSE ${port}$`, "m"));
  });

  it("runs from the package directory with workspace packages preserved so pnpm node_modules resolve", () => {
    const copiesWorkspacePackages =
      /^COPY --from=\S+(?: --chown=\S+)? \/app\/packages \.\/packages$/m.test(dockerfile) ||
      (/^COPY --from=\S+(?: --chown=\S+)? \/app\/packages\/mcp-server \.\/packages\/mcp-server$/m.test(dockerfile) &&
        /^COPY --from=\S+(?: --chown=\S+)? \/app\/packages\/shared-types \.\/packages\/shared-types$/m.test(dockerfile));
    expect(copiesWorkspacePackages).toBe(true);
    expect(dockerfile).toMatch(/^COPY --from=\S+(?: --chown=\S+)? \/app\/node_modules \.\/node_modules$/m);
    const lastWorkdir = [...dockerfile.matchAll(/^WORKDIR\s+(\S+)$/gm)].pop()?.[1];
    expect(lastWorkdir).toBe("/app/packages/mcp-server");
    expect(dockerfile).toMatch(/^CMD \["node", "dist\/http\.js"\]$/m);
  });
});

describe.skipIf(!existsSync(composePath))("root docker-compose mcp-server service", () => {
  const service = existsSync(composePath)
    ? composeService(readFileSync(composePath, "utf8"), "mcp-server")
    : "";

  it("publishes the port the server listens on under the same number", () => {
    expect(service).not.toMatch(/^\s*- PORT=/m);
    const port = service.match(/^\s*- JUSTFIXIT_PORT=(\d+)$/m)?.[1];
    expect(port).toBeDefined();
    // The Host header check requires the port the client dials to equal the bound port.
    expect(service).toContain(`- "${port}:${port}"`);
  });
});
