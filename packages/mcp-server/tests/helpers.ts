/**
 * Shared test helpers — mock fetch, configs, fixtures.
 */

import type { ServerConfig } from "../src/config.js";
import { RateLimiter } from "../src/auth.js";

// ─── Default test config ────────────────────────────────────────

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    apiUrl: "http://localhost:9999",
    apiKey: "jfx_test_key_1234",
    mode: "local",
    logLevel: "error",
    requestTimeoutMs: 5_000,
    rateLimitPerMinute: 100,
    maxRetries: 0,
    retryBaseDelayMs: 10,
    cacheMaxEntries: 100,
    cacheTtlMs: 300_000,
    queueMaxSize: 50,
    transport: "stdio",
    port: 0, // port 0 = OS assigns a random free port (safe for parallel tests)
    host: "127.0.0.1",
    enableSessions: true,
    ...overrides,
  };
}

export function testRateLimiter(max = 100): RateLimiter {
  return new RateLimiter(max);
}

// ─── Mock fetch helpers ─────────────────────────────────────────

export function mockFetch(status: number, body: unknown): typeof globalThis.fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof globalThis.fetch;
}

export function mockFetchNetworkError(message: string): typeof globalThis.fetch {
  return (async () => {
    throw new Error(message);
  }) as unknown as typeof globalThis.fetch;
}

export function mockFetchTimeout(): typeof globalThis.fetch {
  return (async (_url: unknown, _init: unknown) => {
    // Simulate an abort
    const error = new DOMException("The operation was aborted.", "AbortError");
    throw error;
  }) as unknown as typeof globalThis.fetch;
}

export function mockFetchWithRecorder(): {
  fetch: typeof globalThis.fetch;
  calls: Array<{ url: string; init: RequestInit }>;
  setResponse: (status: number, body: unknown) => void;
} {
  let responseStatus = 200;
  let responseBody: unknown = {};
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: responseStatus >= 200 && responseStatus < 300,
      status: responseStatus,
      json: async () => responseBody,
      text: async () => JSON.stringify(responseBody),
    };
  }) as unknown as typeof globalThis.fetch;

  return {
    fetch,
    calls,
    setResponse: (status: number, body: unknown) => {
      responseStatus = status;
      responseBody = body;
    },
  };
}

// ─── Fixtures ───────────────────────────────────────────────────

export const validSystemState = {
  os: { platform: "windows" as const, version: "10.0.19045", arch: "x64" as const },
  hardware: { cpu: "Intel i7-12700K", ram_gb: 32 },
  software: [{ name: "Chrome", version: "120.0" }],
  services: [{ name: "wuauserv", status: "running" as const }],
  processes: [{ name: "explorer.exe", pid: 1234 }],
  errors: [
    {
      source: "Application",
      code: "1000",
      message: "Application crash",
      timestamp: "2025-01-15T10:00:00Z",
      severity: "error" as const,
    },
  ],
  network: {
    connected: true,
    adapters: [{ name: "eth0", type: "ethernet" as const, status: "connected" as const, ip_address: "192.168.1.100" }],
  },
  disk: [{ drive: "C:", total_gb: 500, free_gb: 120, filesystem: "NTFS", health: "healthy" as const }],
  symptoms: ["Chrome keeps crashing"],
};

export const diagnoseApiResponse = {
  problems: [
    {
      id: "prob_001",
      category: "software-repair",
      title: "Chrome crash loop",
      description: "Chrome is crashing due to corrupted profile data",
      confidence: 0.92,
      severity: "high",
      related_errors: ["1000"],
    },
  ],
  confidence: 0.92,
};

export const getFixApiResponse = {
  jfx_package: {
    jfx_version: "1.0",
    package_id: "pkg_chrome_fix_001",
    version: "1.0.0",
    metadata: {
      name: "Chrome Profile Repair",
      description: "Repairs corrupted Chrome profile data",
      author: "justfixit-vendor",
      platform: ["windows"],
      category: "software-repair",
      risk_level: "low",
      estimated_time_minutes: 5,
      requires_reboot: false,
      tags: ["chrome", "browser", "profile"],
    },
    signatures: { content_hash: "sha256:abc123" },
    diagnostics: { detection_rules: ["chrome_crash_loop"], applies_when: "ALL" },
    prerequisites: [],
    execution: { pre_flight: [], steps: [{ step: 1, action: "backup_profile", on_fail: "ABORT" }], post_flight: [] },
    rollback: { steps: [{ step: 1, action: "restore_profile", on_fail: "LOG_WARNING" }] },
    verification: { success_criteria: ["chrome_launches_ok"], timeout_minutes: 2 },
  },
  risk_score: 0.15,
  success_rate: 0.94,
  alternatives: [],
};

export const executeApiResponse = {
  execution_id: "exec_001",
  status: "completed",
};

export const reportOutcomeApiResponse = {
  acknowledged: true,
};

export const searchApiResponse = {
  packages: [
    {
      package_id: "pkg_chrome_fix_001",
      version: "1.0.0",
      name: "Chrome Profile Repair",
      description: "Repairs corrupted Chrome profile data",
      tier: "vendor",
      trust_level: "gold",
      score: 0.94,
      success_rate: 0.94,
      execution_count: 1523,
      platform: ["windows"],
      category: "software-repair",
      risk_level: "low",
    },
  ],
  total: 1,
};

export const healthApiResponse = {
  health_score: 85,
  metrics: {
    cpu_usage: 45,
    memory_usage: 62,
    disk_health: 95,
    network_latency: 12,
  },
};

/** Deterministic >=32-char test token for HTTP transport unit tests (not a real secret). */
export const TEST_HTTP_AUTH_TOKEN = "mcp-http-unit-test-token-00000001";
