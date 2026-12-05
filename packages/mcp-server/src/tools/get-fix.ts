/**
 * justfixit_get_fix — Queries repository for best fix match,
 * returns JFX package with risk score.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { fetchWithRetry } from "../retry.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Zod schemas ─────────────────────────────────────────────────

export const GetFixInputSchema = z.object({
  // SECURITY: Restrict to safe single-segment identifiers without '/' or '..'
  // to prevent URL path traversal (CWE-22). problem_id is interpolated into the
  // API URL path and URL-encoded via encodeURIComponent.
  problem_id: z
    .string()
    .min(1, "problem_id is required")
    .max(200, "problem_id must be 200 characters or fewer")
    .regex(
      /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
      "problem_id must start with an alphanumeric character and contain only alphanumeric characters, dots, hyphens, and underscores",
    )
    .refine(
      (value) => !value.includes(".."),
      "problem_id must not contain '..'",
    ),
  // SECURITY: Restrict system_profile fields to safe characters — these are
  // interpolated into URL query parameters sent to the Repair API.
  system_profile: z
    .object({
      platform: z.string().regex(
        /^[a-zA-Z0-9._-]+$/,
        "platform must contain only alphanumeric characters, dots, hyphens, and underscores",
      ).max(50).optional(),
      arch: z.string().regex(
        /^[a-zA-Z0-9._-]+$/,
        "arch must contain only alphanumeric characters, dots, hyphens, and underscores",
      ).max(50).optional(),
    })
    .optional(),
  tier_preference: z.enum(["vendor_only", "community", "experimental"]).optional(),
});

export type GetFixInput = z.infer<typeof GetFixInputSchema>;

// ─── Tool definition ─────────────────────────────────────────────

export const getFixToolDefinition = {
  name: "justfixit_get_fix",
  description:
    "Get the best fix for a diagnosed problem. Returns a JFX package with risk score, success rate, and alternative fixes.",
  inputSchema: {
    type: "object" as const,
    properties: {
      problem_id: { type: "string" as const, description: "The problem ID from a diagnose result." },
      system_profile: {
        type: "object" as const,
        description: "Optional system profile for better matching.",
        properties: {
          platform: { type: "string" as const },
          arch: { type: "string" as const },
        },
      },
      tier_preference: {
        type: "string" as const,
        enum: ["vendor_only", "community", "experimental"],
        description: "Preferred package tier. Defaults to showing all tiers.",
      },
    },
    required: ["problem_id"],
  },
};

// ─── Handler ─────────────────────────────────────────────────────

export async function handleGetFix(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
) {
  return withToolSpan("get_fix", async () => {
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

  const parsed = GetFixInputSchema.safeParse(input);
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
    // Build query parameters for optional filters and bind the server-issued
    // confirmation_token to the same agent_id that execute_fix submits (#206).
    const params = new URLSearchParams();
    params.set("agent_id", config.mode === "local" ? "local-agent" : "cloud-agent");
    if (parsed.data.system_profile?.platform) params.set("platform", parsed.data.system_profile.platform);
    if (parsed.data.tier_preference) params.set("tier", parsed.data.tier_preference);
    const queryString = params.toString();
    const encodedProblemId = encodeURIComponent(parsed.data.problem_id);
    const url = queryString
      ? `${config.apiUrl}/api/v1/fix/${encodedProblemId}?${queryString}`
      : `${config.apiUrl}/api/v1/fix/${encodedProblemId}`;

    const response = await fetchWithRetry(
      url,
      {
        method: "GET",
        headers: await authHeaders(config),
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

    if (response.status === 404) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ error: `No fix found for problem_id: ${parsed.data.problem_id}` }) }],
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
    captureMcpError(err, { tool: "get_fix" });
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
