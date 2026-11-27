/**
 * justfixit_get_system_health — Returns current system health score
 * and key metrics.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { fetchWithRetry } from "../retry.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Zod schemas ─────────────────────────────────────────────────

export const HealthInputSchema = z.object({
  // SECURITY: Restrict metric names to safe characters and limit array size
  // to prevent injection via the metrics query parameter.
  metrics: z.array(
    z.string()
      .regex(/^[a-zA-Z0-9._-]+$/, "metric names must contain only alphanumeric characters, dots, hyphens, and underscores")
      .max(100, "metric name too long"),
  ).max(50, "too many metrics (max 50)").optional(),
});

export type HealthInput = z.infer<typeof HealthInputSchema>;

// ─── Tool definition ─────────────────────────────────────────────

export const healthToolDefinition = {
  name: "justfixit_get_system_health",
  description:
    "Get the current system health score and key metrics. Optionally request only specific metrics.",
  inputSchema: {
    type: "object" as const,
    properties: {
      metrics: {
        type: "array" as const,
        items: { type: "string" as const },
        description: "Optional list of specific metric names to retrieve.",
      },
    },
  },
};

// ─── Handler ─────────────────────────────────────────────────────

export async function handleHealth(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
) {
  return withToolSpan("get_system_health", async () => {
  const authResult = validateApiKey(config.apiKey);
  if (!authResult.valid) {
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: authResult.error }) }] };
  }

  if (!rateLimiter.check(config.apiKey)) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: "Rate limit exceeded. Max 100 requests/minute." }) }],
    };
  }

  const parsed = HealthInputSchema.safeParse(input);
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

  try {
    const params = new URLSearchParams();
    if (parsed.data.metrics && parsed.data.metrics.length > 0) {
      params.set("metrics", parsed.data.metrics.join(","));
    }

    const queryString = params.toString();
    // Repair API mounts /health at root (packages/repair-api/src/index.ts:185),
    // not under /api/v1. RC audit 2026-05-28-mcp-server.md (P0).
    const url = queryString
      ? `${config.apiUrl}/health?${queryString}`
      : `${config.apiUrl}/health`;

    const response = await fetchWithRetry(
      url,
      { method: "GET", headers: await authHeaders(config) },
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
        content: [{ type: "text" as const, text: JSON.stringify({ error: `Repair API returned status ${response.status}` }) }],
      };
    }

    const data = await response.json();
    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (err: unknown) {
    captureMcpError(err, { tool: "health" });
    const message = err instanceof DOMException && err.name === "AbortError"
      ? "Request timed out after retries. Please check your network connection."
      : `Network error: ${err instanceof Error ? err.message : "Unknown error"}`;
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
    };
  }
  });
}
