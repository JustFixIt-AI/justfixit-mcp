/** Regression: the stdio entrypoints start only when their module is executed directly. */

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { loadConfig } = vi.hoisted(() => ({
  loadConfig: vi.fn(() => { throw new Error("Integration must not start stdio"); }),
}));
vi.mock("../src/config.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/config.js")>(),
  loadConfig,
}));

const originalArgv = process.argv.slice();
let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "justfixit-entrypoint-"));
});

afterEach(() => {
  process.argv.splice(0, process.argv.length, ...originalArgv);
  vi.restoreAllMocks();
  loadConfig.mockClear();
  vi.resetModules();
  rmSync(temp, { recursive: true, force: true });
});

describe("library entrypoint detection", () => {
  it("does not start stdio when imported by an unrelated server.js", async () => {
    const other = join(temp, "server.js");
    writeFileSync(other, "// unrelated entrypoint\n");
    process.argv[1] = other.replaceAll("\\", "/");
    const processExit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const module = await import("../src/server.js");
    expect(module.startStdioServer).toBeTypeOf("function");
    expect(loadConfig).not.toHaveBeenCalled();
    expect(processExit).not.toHaveBeenCalled();
  });

  it("starts stdio when invoked through an entrypoint alias", async () => {
    const target = fileURLToPath(new URL("../src/server.ts", import.meta.url));
    const alias = join(temp, "run-entrypoint");
    if (process.platform === "win32") {
      // Junctions resolve the same target path without requiring Windows's
      // optional privilege for creating file symbolic links.
      symlinkSync(dirname(target), alias, "junction");
      process.argv[1] = join(alias, "server.ts");
    } else {
      symlinkSync(target, alias, "file");
      process.argv[1] = alias;
    }
    const processExit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../src/server.js");
    expect(loadConfig).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledWith(1);
  });

  it("keeps the public index side-effect-free when imported", async () => {
    const other = join(temp, "server.js");
    writeFileSync(other, "// unrelated entrypoint\n");
    process.argv[1] = other.replaceAll("\\", "/");
    const processExit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const module = await import("../src/index.js");
    expect(module.startStdioServer).toBeTypeOf("function");
    expect(loadConfig).not.toHaveBeenCalled();
    expect(processExit).not.toHaveBeenCalled();
  });

  it("starts stdio once through the public index entrypoint", async () => {
    const target = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    if (process.platform === "win32") {
      const alias = join(temp, "entrypoint");
      symlinkSync(dirname(target), alias, "junction");
      process.argv[1] = join(alias, "index.ts");
    } else {
      const alias = join(temp, "server.js");
      symlinkSync(target, alias, "file");
      process.argv[1] = alias;
    }
    const processExit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../src/index.js");
    expect(loadConfig).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledOnce();
    expect(processExit).toHaveBeenCalledWith(1);
  });
});
