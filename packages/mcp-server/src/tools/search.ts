/**
 * justfixit_search — Searches the fix repository
 * by keyword / semantic match.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { LruCache, cacheKey } from "../cache.js";
import { fetchWithRetry } from "../retry.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Zod schemas ─────────────────────────────────────────────────

export const SearchInputSchema = z.object({
  query: z.string().min(1, "query is required").max(500, "query must be 500 characters or fewer"),
  // SECURITY: Restrict platform/tier to safe characters to prevent parameter injection
  // into downstream API query strings.
  platform: z.string().regex(
    /^[a-zA-Z0-9._-]+$/,
    "platform must contain only alphanumeric characters, dots, hyphens, and underscores",
  ).max(50).optional(),
  tier: z.string().regex(
    /^[a-zA-Z0-9._-]+$/,
    "tier must contain only alphanumeric characters, dots, hyphens, and underscores",
  ).max(50).optional(),
  min_score: z.number().min(0).max(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
});

export type SearchInput = z.infer<typeof SearchInputSchema>;

// ─── Tool definition ─────────────────────────────────────────────

export const searchToolDefinition = {
  name: "justfixit_search",
  description:
    "Search the fix repository for packages matching a keyword or description. Supports filtering by platform, tier, and minimum score.",
  inputSchema: {
    type: "object" as const,
    properties: {
      query: { type: "string" as const, description: "Search query (keyword or natural language)." },
      platform: { type: "string" as const, description: "Filter by platform (e.g. 'windows', 'macos', 'linux')." },
      tier: { type: "string" as const, description: "Filter by tier ('vendor', 'community', 'experimental')." },
      min_score: { type: "number" as const, description: "Minimum relevance score (0-1)." },
      limit: { type: "number" as const, description: "Maximum number of results (default 10, max 100)." },
    },
    required: ["query"],
  },
};

// ─── Handler ─────────────────────────────────────────────────────

export async function handleSearch(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  cache?: LruCache,
) {
  return withToolSpan("search", async () => {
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

  const parsed = SearchInputSchema.safeParse(input);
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
  const key = cacheKey({ tool: "search", ...parsed.data });
  if (cache) {
    const cached = cache.get(key);
    if (cached) {
      return { content: [{ type: "text" as const, text: JSON.stringify({ ...cached as Record<string, unknown>, _cached: true }) }] };
    }
  }

  try {
    const params = new URLSearchParams({ q: parsed.data.query });
    if (parsed.data.platform) params.set("platform", parsed.data.platform);
    if (parsed.data.tier) params.set("tier", parsed.data.tier);
    if (parsed.data.min_score !== undefined) params.set("min_score", String(parsed.data.min_score));
    if (parsed.data.limit !== undefined) params.set("limit", String(parsed.data.limit));

    const response = await fetchWithRetry(
      `${config.apiUrl}/api/v1/search?${params.toString()}`,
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

    // Store in cache
    if (cache) {
      cache.set(key, data);
    }

    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (err: unknown) {
    captureMcpError(err, { tool: "search" });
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
