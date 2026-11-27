/**
 * justfixit_diagnose — Accepts system state, calls Repair API /diagnose,
 * returns identified problems with confidence scores.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { LruCache, cacheKey } from "../cache.js";
import { fetchWithRetry } from "../retry.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Zod schemas ─────────────────────────────────────────────────

const OsInfoSchema = z.object({
  platform: z.enum(["windows", "macos", "linux"]),
  version: z.string(),
  build: z.string().optional(),
  arch: z.enum(["x64", "arm64"]),
});

const HardwareInfoSchema = z.object({
  cpu: z.string(),
  ram_gb: z.number(),
  gpu: z.string().optional(),
  manufacturer: z.string().optional(),
  model: z.string().optional(),
});

const InstalledSoftwareSchema = z.object({
  name: z.string(),
  version: z.string(),
  publisher: z.string().optional(),
});

const ServiceInfoSchema = z.object({
  name: z.string(),
  status: z.enum(["running", "stopped", "disabled", "unknown"]),
  start_type: z.enum(["automatic", "manual", "disabled"]).optional(),
});

const ProcessInfoSchema = z.object({
  name: z.string(),
  pid: z.number(),
  cpu_percent: z.number().optional(),
  memory_mb: z.number().optional(),
});

const ErrorEntrySchema = z.object({
  source: z.string().max(500),
  code: z.string().max(100).optional(),
  message: z.string().max(5000),
  timestamp: z.string().max(50),
  severity: z.enum(["info", "warning", "error", "critical"]),
});

// SECURITY: IP address and DNS server fields are validated to prevent SSRF.
// Per CVE-2026-26118, tool parameters accepting network identifiers must be
// constrained so downstream services cannot be tricked into making requests
// to attacker-controlled hosts.
const IP_ADDRESS_PATTERN = /^[0-9a-fA-F.:]+$/;
const DNS_SERVER_PATTERN = /^[0-9a-fA-F.:]+$/;

const NetworkAdapterSchema = z.object({
  name: z.string().max(200),
  type: z.enum(["ethernet", "wifi", "vpn", "other"]),
  status: z.enum(["connected", "disconnected"]),
  ip_address: z.string().regex(
    IP_ADDRESS_PATTERN,
    "ip_address must contain only valid IP address characters (digits, dots, colons, hex)",
  ).max(45).optional(),
});

const NetworkInfoSchema = z.object({
  connected: z.boolean(),
  adapters: z.array(NetworkAdapterSchema).max(50),
  dns_servers: z.array(
    z.string().regex(
      DNS_SERVER_PATTERN,
      "dns_servers entries must contain only valid IP address characters",
    ).max(45),
  ).max(20).optional(),
});

const DiskInfoSchema = z.object({
  drive: z.string().max(100),
  total_gb: z.number(),
  free_gb: z.number(),
  filesystem: z.string().max(50),
  health: z.enum(["healthy", "warning", "critical"]).optional(),
});

export const SystemStateSchema = z.object({
  os: OsInfoSchema,
  hardware: HardwareInfoSchema,
  software: z.array(InstalledSoftwareSchema).max(500),
  services: z.array(ServiceInfoSchema).max(500),
  processes: z.array(ProcessInfoSchema).max(500),
  errors: z.array(ErrorEntrySchema).max(200),
  network: NetworkInfoSchema,
  disk: z.array(DiskInfoSchema).max(50),
  // SECURITY: Symptoms are free-text but bounded to prevent payload smuggling.
  symptoms: z.array(z.string().max(1000)).max(50),
});

export const DiagnoseInputSchema = z.object({
  system_state: SystemStateSchema,
});

export type DiagnoseInput = z.infer<typeof DiagnoseInputSchema>;

// ─── Tool definition (for MCP registration) ─────────────────────

export const diagnoseToolDefinition = {
  name: "justfixit_diagnose",
  description:
    "Diagnose system problems. Accepts a structured system state snapshot and returns identified problems with confidence scores.",
  inputSchema: {
    type: "object" as const,
    properties: {
      system_state: {
        type: "object" as const,
        description: "Structured system state including OS, hardware, software, services, errors, network, disk, and symptoms.",
      },
    },
    required: ["system_state"],
  },
};

// ─── Handler ─────────────────────────────────────────────────────

export async function handleDiagnose(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  cache?: LruCache,
) {
  return withToolSpan("diagnose", async () => {
  // Auth check
  const authResult = validateApiKey(config.apiKey);
  if (!authResult.valid) {
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: authResult.error }) }] };
  }

  // Rate limiting
  if (!rateLimiter.check(config.apiKey)) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: "Rate limit exceeded. Max 100 requests/minute." }) }],
    };
  }

  // Input validation
  const parsed = DiagnoseInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: "Invalid input",
            details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          }),
        },
      ],
    };
  }

  // Check cache
  const key = cacheKey({ tool: "diagnose", symptoms: parsed.data.system_state.symptoms });
  if (cache) {
    const cached = cache.get(key);
    if (cached) {
      return { content: [{ type: "text" as const, text: JSON.stringify({ ...cached as Record<string, unknown>, _cached: true }) }] };
    }
  }

  // Call Repair API with retry
  try {
    const response = await fetchWithRetry(
      `${config.apiUrl}/api/v1/diagnose`,
      {
        method: "POST",
        headers: await authHeaders(config),
        body: JSON.stringify({ system_state: parsed.data.system_state }),
      },
      { maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs },
      fetchFn,
    );

    if (response.status === 401) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ error: "Authentication failed. Check your API key." }) }],
      };
    }

    if (!response.ok) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ error: `Repair API returned status ${response.status}` }),
          },
        ],
      };
    }

    const data = await response.json();

    // Store in cache
    if (cache) {
      cache.set(key, data);
    }

    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (err: unknown) {
    captureMcpError(err, { tool: "diagnose" });
    if (err instanceof DOMException && err.name === "AbortError") {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error: "Request timed out after retries. Please check your network connection.",
            }),
          },
        ],
      };
    }
    const message = err instanceof Error ? err.message : "Unknown error";
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: `Network error: ${message}` }) }],
    };
  }
  });
}
