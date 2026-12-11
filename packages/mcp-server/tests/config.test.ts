import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOSTED_API_URL,
  MIN_HTTP_AUTH_TOKEN_LENGTH,
  loadConfig,
  parseAllowedApiHosts,
  parseAllowedHttpHosts,
  parseAllowedOrigins,
  parseHttpAuthToken,
  validateApiUrl,
} from "../src/config.js";
import { fetchWithRetry } from "../src/retry.js";
import { handleDiagnose } from "../src/tools/diagnose.js";
import { handleExecuteFix, type ElicitConsentFn } from "../src/tools/execute-fix.js";
import { testConfig, testRateLimiter, validSystemState } from "./helpers.js";

const LOCAL_API_ENV = { JUSTFIXIT_API_URL: "http://127.0.0.1:8080" };

const acceptConsent: ElicitConsentFn = async () => ({
  action: "accept",
  content: { confirm_execution: true },
});

describe("API URL allowlist and explicit origin configuration (#92, #93)", () => {
  it("fails closed when JUSTFIXIT_API_URL is unset and JUSTFIXIT_USE_HOSTED_API is not true", () => {
    expect(() => loadConfig({})).toThrow(/Missing JUSTFIXIT_API_URL/);
    expect(() => loadConfig({ JUSTFIXIT_API_KEY: "jfx_test_key" })).toThrow(
      /Missing JUSTFIXIT_API_URL/,
    );
    expect(() => loadConfig({ JUSTFIXIT_USE_HOSTED_API: "false" })).toThrow(
      /Missing JUSTFIXIT_API_URL/,
    );
  });

  it("uses the hosted API only when JUSTFIXIT_USE_HOSTED_API=true is explicitly set", () => {
    const config = loadConfig({ JUSTFIXIT_USE_HOSTED_API: "true" });
    expect(config.apiUrl).toBe(HOSTED_API_URL);
  });

  it("uses an explicitly configured URL verbatim (stripping trailing slashes)", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "https://repair.corp.example:8443/v1///",
      JUSTFIXIT_ALLOWED_API_HOSTS: "REPAIR.CORP.EXAMPLE, api.other.example",
    });
    expect(config.apiUrl).toBe("https://repair.corp.example:8443/v1");
  });

  it("allows an explicit custom HTTPS host via JUSTFIXIT_ALLOWED_API_HOSTS", () => {
    const config = loadConfig({
      JUSTFIXIT_API_URL: "https://selfhosted.example.org/api",
      JUSTFIXIT_ALLOWED_API_HOSTS: "selfhosted.example.org",
    });
    expect(config.apiUrl).toBe("https://selfhosted.example.org/api");
  });

  it("rejects an unlisted custom HTTPS host when not in JUSTFIXIT_ALLOWED_API_HOSTS", () => {
    expect(() =>
      loadConfig({
        JUSTFIXIT_API_URL: "https://unlisted.example.org",
        JUSTFIXIT_ALLOWED_API_HOSTS: "allowed.example.org",
      }),
    ).toThrow(/JUSTFIXIT_API_URL/);
  });

  it("rejects plain http:// for off-loopback custom hosts even when allowlisted", () => {
    expect(() =>
      loadConfig({
        JUSTFIXIT_API_URL: "http://selfhosted.example.org:8080",
        JUSTFIXIT_ALLOWED_API_HOSTS: "selfhosted.example.org",
      }),
    ).toThrow(/off-loopback hosts require HTTPS/);
  });

  it.each([
    "http://0.0.0.0:8080",
    "https://0.0.0.0:8443",
    "http://[::]:8080",
    "https://[::]:8443",
    "https://[::ffff:0.0.0.0]:8443",
  ])("explicitly rejects unspecified bind address destination %s", (url) => {
    expect(() => validateApiUrl(url)).toThrow(/JUSTFIXIT_API_URL/);
    expect(() => loadConfig({ JUSTFIXIT_API_URL: url })).toThrow(/JUSTFIXIT_API_URL/);
  });

  it.each([
    "https://user:pass@api.justfixit.ai",
    "http://user:pass@127.0.0.1:8080",
    "https://token@selfhosted.example.org",
  ])("rejects URLs containing embedded userinfo credentials %s", (url) => {
    expect(() =>
      validateApiUrl(url, ["selfhosted.example.org"]),
    ).toThrow(/URL credentials are not supported/);
  });

  it.each([
    "*.example.com",
    "*",
    "0.0.0.0",
    "::",
    "169.254.169.254",
    "169.254.1.2",
    "metadata.google.internal",
    "metadata.goog",
    "fe80::1",
    "fd00:ec2::254",
    "https://selfhosted.example.org",
    "selfhosted.example.org:8443",
    "selfhosted.example.org/path",
    "allowed.example.org,",
    ",allowed.example.org",
  ])("rejects unsafe or malformed JUSTFIXIT_ALLOWED_API_HOSTS entry %j", (entry) => {
    expect(() => parseAllowedApiHosts(entry)).toThrow(/JUSTFIXIT_ALLOWED_API_HOSTS/);
  });

  it("normalizes and deduplicates valid JUSTFIXIT_ALLOWED_API_HOSTS entries", () => {
    expect(parseAllowedApiHosts(" Repair.Corp.Example , repair.corp.example , api.internal.test ")).toEqual([
      "repair.corp.example",
      "api.internal.test",
    ]);
  });

  it("allows loopback IPv6 [::1] over HTTP and HTTPS", () => {
    expect(validateApiUrl("http://[::1]:8080")).toBe("http://[::1]:8080");
    expect(validateApiUrl("https://[::1]:8443")).toBe("https://[::1]:8443");
  });
});

describe("Streamable HTTP inbound auth, Host & Origin config (#114)", () => {
  const validToken = "mcp-http-cfg-test-token-9876543210";

  it("fails closed when JUSTFIXIT_TRANSPORT=http and JUSTFIXIT_MCP_HTTP_AUTH_TOKEN is unset", () => {
    expect(() =>
      loadConfig({
        ...LOCAL_API_ENV,
        JUSTFIXIT_TRANSPORT: "http",
      }),
    ).toThrow(/Missing JUSTFIXIT_MCP_HTTP_AUTH_TOKEN/);
  });

  it("rejects short, whitespace-padded, or low-entropy JUSTFIXIT_MCP_HTTP_AUTH_TOKEN without echoing value", () => {
    const shortVal = "short-token-value-must-not-echo";
    expect(shortVal.length).toBeLessThan(MIN_HTTP_AUTH_TOKEN_LENGTH);
    let msg = "";
    try {
      parseHttpAuthToken(shortVal, true);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/at least 32 characters/);
    expect(msg).not.toContain(shortVal);

    // Leading, trailing, tab, newline, and embedded whitespace must all fail BEFORE trimming
    for (const padded of [
      ` ${validToken}`,
      `${validToken} `,
      `${validToken}\n`,
      `\t${validToken}`,
      `${validToken.slice(0, 16)} ${validToken.slice(16)}`,
    ]) {
      let errMsg = "";
      try {
        parseHttpAuthToken(padded, true);
      } catch (e) {
        errMsg = (e as Error).message;
      }
      expect(errMsg).toMatch(/must not contain leading, trailing, or embedded whitespace/);
      expect(errMsg).not.toContain(validToken);
    }

    // Low-entropy / repeated-character placeholders must be rejected
    for (const weak of ["a".repeat(32), "0".repeat(40), "ab".repeat(20), "123456789".repeat(4)]) {
      expect(() => parseHttpAuthToken(weak, true)).toThrow(/insufficient entropy/);
    }
  });

  it("loads valid HTTP auth token, allowed hosts, and allowed origins", () => {
    const cfg = loadConfig({
      ...LOCAL_API_ENV,
      JUSTFIXIT_TRANSPORT: "http",
      JUSTFIXIT_MCP_HTTP_AUTH_TOKEN: validToken,
      JUSTFIXIT_MCP_ALLOWED_HOSTS: "mcp.example.org, 127.0.0.1",
      JUSTFIXIT_MCP_ALLOWED_ORIGINS: "https://console.example.org, http://localhost:4173",
    });
    expect(cfg.httpAuthToken).toBe(validToken);
    expect(cfg.httpAllowedHosts).toEqual(["mcp.example.org", "127.0.0.1"]);
    expect(cfg.httpAllowedOrigins).toEqual(["https://console.example.org", "http://localhost:4173"]);
  });

  it.each([
    "*",
    "https://*.example.org",
    "http://evil.example.org",
    "https://user:pass@example.org",
    "https://example.org/path",
    "https://example.org/",
    "https://169.254.169.254",
    "https://0.0.0.0:8443",
    "https://valid.example.org,",
  ])("rejects unsafe or malformed JUSTFIXIT_MCP_ALLOWED_ORIGINS entry %j", (entry) => {
    expect(() => parseAllowedOrigins(entry)).toThrow(/JUSTFIXIT_MCP_ALLOWED_ORIGINS/);
  });

  it.each(["*", "mcp.example.org:3001", "https://mcp.example.org", "169.254.169.254"])(
    "rejects unsafe JUSTFIXIT_MCP_ALLOWED_HOSTS entry %j",
    (entry) => {
      expect(() => parseAllowedHttpHosts(entry)).toThrow(/JUSTFIXIT_MCP_ALLOWED_HOSTS/);
    },
  );
});

describe("retry configuration", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(["0", " 0 ", "2", "10"])("accepts the nonnegative integer %j", (value) => {
    expect(loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: value }).maxRetries).toBe(Number(value));
  });

  it.each([undefined, "", " ", "-1", "1.5", "2oops", "1e3", "Infinity", "NaN", "11", "12", "9007199254740991", "9007199254740992"])(
    "uses the default for absent or invalid retry count %j", (value) => {
      expect(loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: value }).maxRetries).toBe(3);
    },
  );

  it("warns once per invalid configuration load without logging its value", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const value = "invalid-input-must-not-be-logged";
    expect(loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: value }).maxRetries).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(" ")).toContain("JUSTFIXIT_MAX_RETRIES");
    expect(warn.mock.calls.flat().join(" ")).toContain("3");
    expect(warn.mock.calls.flat().join(" ")).not.toContain(value);
  });

  it("does not warn for an omitted or valid retry configuration", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    loadConfig({ ...LOCAL_API_ENV });
    loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: "0" });
    loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: "10" });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([11, Number.MAX_SAFE_INTEGER, Infinity, NaN, -1, 0.5, null, "0"])(
    "rejects invalid programmatic retry count %j before fetching", async (value) => {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
      await expect(fetchWithRetry("http://localhost/test", {}, {
        maxRetries: value as unknown as number,
      }, fetch)).rejects.toThrow("maxRetries must be an integer from 0 through 10");
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("bounds persistent failures at eleven attempts when ten retries are configured", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const operation = fetchWithRetry("http://localhost/test", {}, { maxRetries: 10, baseDelayMs: 1 }, fetch);
    await vi.runAllTimersAsync();
    expect((await operation).status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(11);
  });

  it.each([0, 2, 10])("passes %i configured retries through diagnose while sending execute-fix at most once", async (maxRetries) => {
    const config = testConfig({ maxRetries, retryBaseDelayMs: 1 });
    const diagnoseFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const executeFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const diagnoseLimiter = testRateLimiter();
    const executeLimiter = testRateLimiter();
    try {
      const diagnose = handleDiagnose({ system_state: validSystemState }, config, diagnoseLimiter, diagnoseFetch);
      const execute = handleExecuteFix(
        { package_id: "pkg_chrome_fix_001", package_version: "1.0.0" },
        config,
        executeLimiter,
        executeFetch,
        undefined,
        acceptConsent,
      );
      // Cover bounded retry backoff without draining the limiters' recurring sweep intervals.
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await diagnose).isError).toBe(true);
      expect((await execute).isError).toBe(true);
      expect(diagnoseFetch).toHaveBeenCalledTimes(maxRetries + 1);
      // POST /api/v1/fix/execute is non-idempotent and must never be retried (justfixit-mcp#12).
      expect(executeFetch).toHaveBeenCalledTimes(1);
    } finally {
      diagnoseLimiter.destroy();
      executeLimiter.destroy();
    }
  });

  it("keeps zero invalid for positive-only timeout and backoff settings", () => {
    const config = loadConfig({
      ...LOCAL_API_ENV,
      JUSTFIXIT_REQUEST_TIMEOUT_MS: "0",
      JUSTFIXIT_RETRY_BASE_DELAY_MS: "0",
    });
    expect(config.requestTimeoutMs).toBe(30_000);
    expect(config.retryBaseDelayMs).toBe(1_000);
  });

  it.each([429, 503])("sends only the initial request on HTTP %i when configured retries are zero", async (status) => {
    const config = loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: "0" });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status }));
    const operation = fetchWithRetry("http://localhost/health", {}, {
      maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs,
    }, fetch);
    await vi.runAllTimersAsync();
    expect((await operation).status).toBe(status);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([new Error("network failure"), new DOMException("timed out", "AbortError")])(
    "does not retry a rejected fetch when configured retries are zero: %s", async (error) => {
      const config = loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: "0" });
      const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(error);
      const assertion = expect(fetchWithRetry("http://localhost/health", {}, {
        maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs,
      }, fetch)).rejects.toBe(error);
      await vi.runAllTimersAsync();
      await assertion;
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("allows the configured positive number of retries after the initial request", async () => {
    const config = loadConfig({ ...LOCAL_API_ENV, JUSTFIXIT_MAX_RETRIES: "2" });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const operation = fetchWithRetry("http://localhost/health", {}, {
      maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs,
    }, fetch);
    await vi.runAllTimersAsync();
    expect((await operation).status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
