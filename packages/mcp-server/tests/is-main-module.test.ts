/** Tests for canonical entrypoint identity, including platform path semantics. */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMainModule } from "../src/is-main-module.js";

let temp: string;
beforeEach(() => { temp = mkdtempSync(join(tmpdir(), "jfx-main-module-")); });
afterEach(() => { rmSync(temp, { recursive: true, force: true }); });

describe("isMainModule", () => {
  it("identifies absolute and relative native paths with escaped URL characters", () => {
    const entry = join(temp, "server with spaces.js");
    writeFileSync(entry, "");
    const url = pathToFileURL(entry).href;
    expect(isMainModule(entry, url)).toBe(true);
    expect(isMainModule(relative(process.cwd(), entry), url)).toBe(true);
  });

  it("rejects another file with the same name and missing argv", () => {
    const entry = join(temp, "server.js");
    const otherDir = join(temp, "other");
    mkdirSync(otherDir);
    const other = join(otherDir, "server.js");
    writeFileSync(entry, "");
    writeFileSync(other, "");
    const url = pathToFileURL(entry).href;
    expect(isMainModule(other, url)).toBe(false);
    expect(isMainModule(undefined, url)).toBe(false);
    expect(isMainModule("", url)).toBe(false);
  });

  it("resolves an existing symlink or Windows directory junction to the same file", () => {
    const dir = join(temp, "target");
    mkdirSync(dir);
    const entry = join(dir, "server.js");
    writeFileSync(entry, "");
    const alias = join(temp, "alias");
    if (process.platform === "win32") {
      symlinkSync(dir, alias, "junction");
      expect(isMainModule(join(alias, "server.js"), pathToFileURL(entry).href)).toBe(true);
    } else {
      symlinkSync(entry, alias, "file");
      expect(isMainModule(alias, pathToFileURL(entry).href)).toBe(true);
    }
  });

  it("uses resolved path comparison if a canonical filesystem entry is unavailable", () => {
    const entry = join(temp, "not-created.js");
    const other = join(temp, "another.js");
    expect(isMainModule(entry, pathToFileURL(entry).href)).toBe(true);
    expect(isMainModule(other, pathToFileURL(entry).href)).toBe(false);
  });

  it("rejects a non-file module URL without treating it as an entrypoint", () => {
    expect(() => isMainModule(join(temp, "server.js"), "https://example.invalid/server.js")).toThrow(TypeError);
  });

  it.runIf(process.platform === "win32")("accepts actual Windows backslashes and case variants", () => {
    const entry = join(temp, "server.js");
    writeFileSync(entry, "");
    expect(entry).toContain("\\");
    const url = pathToFileURL(entry).href;
    expect(isMainModule(entry, url)).toBe(true);
    expect(isMainModule(entry.toUpperCase(), url)).toBe(true);
    expect(isMainModule(entry.replaceAll("\\", "/"), url)).toBe(true);
  });

  it("exercises Windows-style drive paths and case comparison on any host", async () => {
    // Windows CI exercises the real filesystem above. Use Node's actual win32
    // path/URL conversions and a missing-realpath substitute for this portable
    // check, because C:\\ paths cannot be opened on a Linux host.
    vi.resetModules();
    vi.doMock("node:fs", () => ({ realpathSync: () => { throw new Error("Not on this host"); } }));
    vi.doMock("node:path", () => ({ resolve: win32.resolve }));
    vi.doMock("node:url", () => ({
      fileURLToPath: (url: string) => fileURLToPath(url, { windows: true }),
    }));
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      const mod = await import("../src/is-main-module.js");
      Object.defineProperty(process, "platform", { ...originalPlatform, value: "win32" });
      expect(mod.isMainModule("C:\\Program Files\\JFX\\SERVER.JS", "file:///c:/program%20files/jfx/server.js")).toBe(true);
      expect(mod.isMainModule("C:\\Other\\server.js", "file:///c:/program%20files/jfx/server.js")).toBe(false);
    } finally {
      Object.defineProperty(process, "platform", originalPlatform);
      vi.doUnmock("node:fs");
      vi.doUnmock("node:path");
      vi.doUnmock("node:url");
      vi.resetModules();
    }
  });
});
