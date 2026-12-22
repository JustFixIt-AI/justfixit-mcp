/**
 * Tests for HTTPS enforcement on non-loopback interfaces.
 *
 * Validates that:
 * - Localhost binding works without TLS (dev mode)
 * - Non-localhost binding without TLS is rejected
 * - TLS config validation catches empty paths
 * - loadConfig reads JUSTFIXIT_TLS_CERT and JUSTFIXIT_TLS_KEY
 * - isLoopbackAddress correctly identifies loopback vs non-loopback
 * - HTTPS server starts when TLS is configured with valid cert/key
 */

import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createSign, generateKeyPairSync } from "node:crypto";
import {
  startHttpServer,
  validateHostHeader,
  validateTlsRequirement,
  type HttpServerHandle,
} from "../src/server.js";
import { loadConfig, isLoopbackAddress } from "../src/config.js";
import { testConfig, TEST_HTTP_AUTH_TOKEN } from "./helpers.js";
import http from "node:http";
import type { AddressInfo } from "node:net";

let handle: HttpServerHandle | undefined;

afterEach(async () => {
  if (handle) {
    await handle.close();
    handle = undefined;
  }
});

// ─── isLoopbackAddress ─────────────────────────────────────────

describe("isLoopbackAddress", () => {
  it("returns true for 127.0.0.1", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
  });

  it("returns true for localhost", () => {
    expect(isLoopbackAddress("localhost")).toBe(true);
  });

  it("returns true for ::1 (IPv6 loopback)", () => {
    expect(isLoopbackAddress("::1")).toBe(true);
  });

  it("returns true for LOCALHOST (case-insensitive)", () => {
    expect(isLoopbackAddress("LOCALHOST")).toBe(true);
  });

  it("returns true for localhost with whitespace", () => {
    expect(isLoopbackAddress("  localhost  ")).toBe(true);
  });

  it("returns false for 0.0.0.0", () => {
    expect(isLoopbackAddress("0.0.0.0")).toBe(false);
  });

  it("returns false for a LAN IP", () => {
    expect(isLoopbackAddress("192.168.1.100")).toBe(false);
  });

  it("returns false for a public IP", () => {
    expect(isLoopbackAddress("8.8.8.8")).toBe(false);
  });

  it("returns false for a hostname", () => {
    expect(isLoopbackAddress("mcp.justfixit.ai")).toBe(false);
  });

  it("returns false for empty string", () => {
    expect(isLoopbackAddress("")).toBe(false);
  });
});

// ─── validateTlsRequirement ────────────────────────────────────

describe("validateTlsRequirement", () => {
  it("allows localhost without TLS", () => {
    const config = testConfig({ host: "127.0.0.1", transport: "http" });
    expect(() => validateTlsRequirement(config)).not.toThrow();
  });

  it("allows localhost (hostname) without TLS", () => {
    const config = testConfig({ host: "localhost", transport: "http" });
    expect(() => validateTlsRequirement(config)).not.toThrow();
  });

  it("allows ::1 without TLS", () => {
    const config = testConfig({ host: "::1", transport: "http" });
    expect(() => validateTlsRequirement(config)).not.toThrow();
  });

  it("rejects 0.0.0.0 without TLS", () => {
    const config = testConfig({ host: "0.0.0.0", transport: "http" });
    expect(() => validateTlsRequirement(config)).toThrow(
      /Refusing to start HTTP server on non-loopback/,
    );
  });

  it("rejects a LAN IP without TLS", () => {
    const config = testConfig({ host: "192.168.1.100", transport: "http" });
    expect(() => validateTlsRequirement(config)).toThrow(
      /Refusing to start HTTP server on non-loopback/,
    );
  });

  it("rejects a public hostname without TLS", () => {
    const config = testConfig({ host: "mcp.justfixit.ai", transport: "http" });
    expect(() => validateTlsRequirement(config)).toThrow(
      /Refusing to start HTTP server on non-loopback/,
    );
  });

  it("error message suggests setting JUSTFIXIT_HOST or TLS vars", () => {
    const config = testConfig({ host: "0.0.0.0", transport: "http" });
    expect(() => validateTlsRequirement(config)).toThrow(/JUSTFIXIT_HOST/);
    expect(() => validateTlsRequirement(config)).toThrow(/JUSTFIXIT_TLS_CERT/);
  });

  it("allows non-loopback with valid TLS config", () => {
    const config = testConfig({
      host: "0.0.0.0",
      transport: "http",
      tls: { certPath: "/path/to/cert.pem", keyPath: "/path/to/key.pem" },
    });
    expect(() => validateTlsRequirement(config)).not.toThrow();
  });

  it("rejects non-loopback with empty cert path", () => {
    const config = testConfig({
      host: "0.0.0.0",
      transport: "http",
      tls: { certPath: "", keyPath: "/path/to/key.pem" },
    });
    expect(() => validateTlsRequirement(config)).toThrow(/TLS cert path is empty/);
  });

  it("rejects non-loopback with empty key path", () => {
    const config = testConfig({
      host: "0.0.0.0",
      transport: "http",
      tls: { certPath: "/path/to/cert.pem", keyPath: "   " },
    });
    expect(() => validateTlsRequirement(config)).toThrow(/TLS key path is empty/);
  });

  it("allows 0.0.0.0 without local PEM files when trustTlsTerminatingProxy=true with httpAuthToken and httpAllowedHosts", () => {
    const config = testConfig({
      host: "0.0.0.0",
      transport: "http",
      trustTlsTerminatingProxy: true,
      httpAuthToken: TEST_HTTP_AUTH_TOKEN,
      httpAllowedHosts: ["mcp.justfixit.ai"],
    });
    expect(() => validateTlsRequirement(config)).not.toThrow();
  });

  it("still fails closed when trustTlsTerminatingProxy=true without httpAllowedHosts", () => {
    const configMissingHosts = testConfig({
      host: "0.0.0.0",
      transport: "http",
      trustTlsTerminatingProxy: true,
      httpAuthToken: TEST_HTTP_AUTH_TOKEN,
    });
    expect(() => validateTlsRequirement(configMissingHosts)).toThrow(
      /JUSTFIXIT_MCP_ALLOWED_HOSTS/,
    );

    const configEmptyHosts = testConfig({
      host: "0.0.0.0",
      transport: "http",
      trustTlsTerminatingProxy: true,
      httpAuthToken: TEST_HTTP_AUTH_TOKEN,
      httpAllowedHosts: [],
    });
    expect(() => validateTlsRequirement(configEmptyHosts)).toThrow(
      /JUSTFIXIT_MCP_ALLOWED_HOSTS/,
    );
  });

  it("still fails closed when trustTlsTerminatingProxy=true without a valid httpAuthToken", () => {
    const configMissingToken = testConfig({
      host: "0.0.0.0",
      transport: "http",
      trustTlsTerminatingProxy: true,
      httpAllowedHosts: ["mcp.justfixit.ai"],
    });
    expect(() => validateTlsRequirement(configMissingToken)).toThrow(
      /JUSTFIXIT_MCP_HTTP_AUTH_TOKEN/,
    );

    const configShortToken = testConfig({
      host: "0.0.0.0",
      transport: "http",
      trustTlsTerminatingProxy: true,
      httpAuthToken: "too-short",
      httpAllowedHosts: ["mcp.justfixit.ai"],
    });
    expect(() => validateTlsRequirement(configShortToken)).toThrow(
      /JUSTFIXIT_MCP_HTTP_AUTH_TOKEN/,
    );
  });
});

// ─── loadConfig TLS env vars ───────────────────────────────────

describe("loadConfig TLS environment variables", () => {
  it("defaults trustTlsTerminatingProxy to false and only enables it for exact 'true'", () => {
    const base = {
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_API_KEY: "test",
    };
    expect(loadConfig(base).trustTlsTerminatingProxy).toBe(false);
    expect(loadConfig({ ...base, JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY: "1" }).trustTlsTerminatingProxy).toBe(false);
    expect(loadConfig({ ...base, JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY: "TRUE" }).trustTlsTerminatingProxy).toBe(false);
    expect(loadConfig({ ...base, JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY: "true" }).trustTlsTerminatingProxy).toBe(true);
  });
  it("returns no TLS config when env vars are unset", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_API_KEY: "test",
    });
    expect(config.tls).toBeUndefined();
  });

  it("returns no TLS config when only cert is set", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_API_KEY: "test",
      JUSTFIXIT_TLS_CERT: "/path/to/cert.pem",
    });
    expect(config.tls).toBeUndefined();
  });

  it("returns no TLS config when only key is set", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_API_KEY: "test",
      JUSTFIXIT_TLS_KEY: "/path/to/key.pem",
    });
    expect(config.tls).toBeUndefined();
  });

  it("returns TLS config when both cert and key are set", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_API_KEY: "test",
      JUSTFIXIT_TLS_CERT: "/path/to/cert.pem",
      JUSTFIXIT_TLS_KEY: "/path/to/key.pem",
    });
    expect(config.tls).toEqual({
      certPath: "/path/to/cert.pem",
      keyPath: "/path/to/key.pem",
    });
  });
});

// ─── startHttpServer TLS enforcement integration ───────────────

describe("startHttpServer TLS enforcement", () => {
  it("starts on localhost without TLS", async () => {
    handle = await startHttpServer(
      testConfig({ transport: "http", host: "127.0.0.1", httpAuthToken: TEST_HTTP_AUTH_TOKEN }),
    );
    const addr = handle.httpServer.address() as AddressInfo;
    expect(addr.port).toBeGreaterThan(0);
  });

  it("refuses to start on 0.0.0.0 without TLS", async () => {
    await expect(
      startHttpServer(
        testConfig({ transport: "http", host: "0.0.0.0", httpAuthToken: TEST_HTTP_AUTH_TOKEN }),
      ),
    ).rejects.toThrow(/Refusing to start HTTP server on non-loopback/);
  });

  it("reports http transport on health endpoint without TLS", async () => {
    handle = await startHttpServer(
      testConfig({ transport: "http", host: "127.0.0.1", httpAuthToken: TEST_HTTP_AUTH_TOKEN }),
    );
    const addr = handle.httpServer.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${addr.port}/health`);
    const body = await res.json();
    expect(body.transport).toBe("http");
  });

  it("starts on 0.0.0.0 behind a TLS-terminating proxy when httpAuthToken and httpAllowedHosts are set, and enforces Host allowlist", async () => {
    const cfg = loadConfig({
      JUSTFIXIT_API_URL: "http://127.0.0.1:8080",
      JUSTFIXIT_TRANSPORT: "http",
      JUSTFIXIT_HOST: "0.0.0.0",
      JUSTFIXIT_TRUST_TLS_TERMINATING_PROXY: "true",
      JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: TEST_HTTP_AUTH_TOKEN,
      JUSTFIXIT_MCP_ALLOWED_HOSTS: "mcp.justfixit.ai",
    });
    handle = await startHttpServer({ ...cfg, port: 0 });
    const addr = handle.httpServer.address() as AddressInfo;
    expect(addr.port).toBeGreaterThan(0);

    const requestWithHost = (hostHeader: string) =>
      new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: addr.port,
            path: "/health",
            method: "GET",
            headers: { Host: hostHeader },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                statusCode: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });

    // External HTTPS proxy forwards Host without explicit port (implicit 443) or :443
    const proxyRes = await requestWithHost("mcp.justfixit.ai");
    expect(proxyRes.statusCode).toBe(200);
    const proxy443Res = await requestWithHost("mcp.justfixit.ai:443");
    expect(proxy443Res.statusCode).toBe(200);

    // Direct container probe on bound port succeeds
    const probeRes = await requestWithHost(`127.0.0.1:${addr.port}`);
    expect(probeRes.statusCode).toBe(200);

    // DNS rebinding host and spoofed plain HTTP port 80 remain rejected with 403
    const evilRes = await requestWithHost("evil.example");
    expect(evilRes.statusCode).toBe(403);
    const port80Res = await requestWithHost("mcp.justfixit.ai:80");
    expect(port80Res.statusCode).toBe(403);

    // Direct validateHostHeader unit check for proxy mode vs direct mode
    const allowed = new Set(["mcp.justfixit.ai", "127.0.0.1"]);
    expect(validateHostHeader("mcp.justfixit.ai", allowed, 8080, false, true)).toBe(true);
    expect(validateHostHeader("mcp.justfixit.ai", allowed, 8080, false, false)).toBe(false);
  });

  it("refuses to start on 0.0.0.0 with trustTlsTerminatingProxy=true when httpAllowedHosts is unset", async () => {
    await expect(
      startHttpServer(
        testConfig({
          transport: "http",
          host: "0.0.0.0",
          trustTlsTerminatingProxy: true,
          httpAuthToken: TEST_HTTP_AUTH_TOKEN,
        }),
      ),
    ).rejects.toThrow(/JUSTFIXIT_MCP_ALLOWED_HOSTS/);
  });
});

// ─── HTTPS server with real TLS cert/key ───────────────────────

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(value.length), value]);
}

function encodeAsn1Time(date: Date): Buffer {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  if (yyyy >= 2050) {
    return derTlv(0x18, Buffer.from(`${yyyy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
  }
  return derTlv(0x17, Buffer.from(`${String(yyyy % 100).padStart(2, "0")}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function createSelfSignedLocalhostPem(): { certPem: string; keyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const sha256WithRsaAlg = Buffer.from("300d06092a864886f70d01010b0500", "hex");
  const cnAttr = derTlv(
    0x30,
    Buffer.concat([
      Buffer.from("0603550403", "hex"),
      derTlv(0x0c, Buffer.from("localhost", "utf8")),
    ]),
  );
  const name = derTlv(0x30, derTlv(0x31, cnAttr));
  const nowMs = Date.now();
  const notBefore = encodeAsn1Time(new Date(nowMs - 60_000));
  const notAfter = encodeAsn1Time(new Date(nowMs + 2 * 86_400_000));
  const validity = derTlv(0x30, Buffer.concat([notBefore, notAfter]));
  const serial = derTlv(0x02, Buffer.from([0x01]));
  const tbsCert = derTlv(
    0x30,
    Buffer.concat([serial, sha256WithRsaAlg, name, validity, name, spkiDer]),
  );
  const sig = createSign("RSA-SHA256").update(tbsCert).sign(privateKey);
  const certDer = derTlv(
    0x30,
    Buffer.concat([tbsCert, sha256WithRsaAlg, derTlv(0x03, Buffer.concat([Buffer.from([0x00]), sig]))]),
  );
  const b64 = certDer.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    keyPem: String(privateKey.export({ type: "pkcs8", format: "pem" })),
  };
}

describe("startHttpServer with TLS", () => {
  let tmpDir: string;

  function generateSelfSignedCert(dir: string): { certPath: string; keyPath: string } {
    const certPath = join(dir, "cert.pem");
    const keyPath = join(dir, "key.pem");
    const { certPem, keyPem } = createSelfSignedLocalhostPem();
    writeFileSync(certPath, certPem, "utf8");
    writeFileSync(keyPath, keyPem, "utf8");
    return { certPath, keyPath };
  }

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("starts an HTTPS server when TLS is configured on localhost", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "jfx-tls-"));
    const tls = generateSelfSignedCert(tmpDir);

    handle = await startHttpServer(
      testConfig({ transport: "http", host: "127.0.0.1", tls, httpAuthToken: TEST_HTTP_AUTH_TOKEN }),
    );

    const addr = handle.httpServer.address() as AddressInfo;
    expect(addr.port).toBeGreaterThan(0);

    // Fetch over HTTPS with self-signed cert (rejection is expected for an untrusted self-signed cert)
    const res = await fetch(`https://127.0.0.1:${addr.port}/health`).catch(() => null);

    // If fetch rejects due to self-signed cert, that's expected —
    // the point is the server started and is listening on HTTPS
    if (res) {
      const body = await res.json();
      expect(body.transport).toBe("https");
    }
  });

  it("reports https transport on health endpoint when TLS is configured", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "jfx-tls-"));
    const tls = generateSelfSignedCert(tmpDir);

    handle = await startHttpServer(
      testConfig({ transport: "http", host: "127.0.0.1", tls, httpAuthToken: TEST_HTTP_AUTH_TOKEN }),
    );

    const addr = handle.httpServer.address() as AddressInfo;

    // Use Node.js https module to make request with rejectUnauthorized=false
    const { request } = await import("node:https");
    const body = await new Promise<string>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path: "/health",
          method: "GET",
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve(Buffer.concat(chunks).toString()));
        },
      );
      req.on("error", reject);
      req.end();
    });

    const parsed = JSON.parse(body);
    expect(parsed.status).toBe("ok");
    expect(parsed.transport).toBe("https");
  });

  it("throws when TLS cert file does not exist", async () => {
    await expect(
      startHttpServer(
        testConfig({
          transport: "http",
          host: "127.0.0.1",
          httpAuthToken: TEST_HTTP_AUTH_TOKEN,
          tls: { certPath: "/nonexistent/cert.pem", keyPath: "/nonexistent/key.pem" },
        }),
      ),
    ).rejects.toThrow();
  });
});
