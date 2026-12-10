/**
 * justfixit_report_outcome — Reports anonymized fix outcome
 * to the learning engine.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { fetchWithRetry } from "../retry.js";
import { OfflineQueue } from "../queue.js";
import { AuditLog, maskApiKey, sanitizeInput } from "../audit.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Zod schemas ─────────────────────────────────────────────────

export const ReportOutcomeInputSchema = z.object({
  // SECURITY: Restrict to safe characters to prevent injection (CWE-22/CWE-93).
  fix_id: z.string().min(1, "fix_id is required").regex(
    /^[a-zA-Z0-9._/-]+$/,
    "fix_id must contain only alphanumeric characters, dots, hyphens, and underscores",
  ),
  execution_id: z.string().min(1, "execution_id is required").regex(
    /^[a-zA-Z0-9._/-]+$/,
    "execution_id must contain only alphanumeric characters, dots, hyphens, and underscores",
  ),
  problem_id: z.string().min(1).regex(
    /^[a-zA-Z0-9._/-]+$/,
    "problem_id must contain only alphanumeric characters, dots, hyphens, and underscores",
  ).optional(),
  outcome: z.enum(["success", "failure", "partial", "rollback"]),
  health_delta: z.number(),
  execution_time_seconds: z.number().nonnegative().optional(),
});

export type ReportOutcomeInput = z.infer<typeof ReportOutcomeInputSchema>;

// ─── Tool definition ─────────────────────────────────────────────

export const reportOutcomeToolDefinition = {
  name: "justfixit_report_outcome",
  description:
    "Report the outcome of a fix execution. Sends anonymized results to the learning engine to improve future fix recommendations.",
  inputSchema: {
    type: "object" as const,
    properties: {
      fix_id: { type: "string" as const, description: "The fix package ID." },
      execution_id: { type: "string" as const, description: "The execution ID returned by justfixit_execute_fix." },
      problem_id: { type: "string" as const, description: "Optional problem ID from the diagnosis." },
      outcome: {
        type: "string" as const,
        enum: ["success", "failure", "partial", "rollback"],
        description: "The outcome of the fix.",
      },
      health_delta: {
        type: "number" as const,
        description: "Change in system health score after the fix (positive = improvement).",
      },
      execution_time_seconds: {
        type: "number" as const,
        description: "Optional duration of the fix execution, in seconds.",
      },
    },
    required: ["fix_id", "execution_id", "outcome", "health_delta"],
  },
};

// ─── Handler ─────────────────────────────────────────────────────

export async function handleReportOutcome(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  queue?: OfflineQueue,
  auditLog?: AuditLog,
) {
  return withToolSpan("report_outcome", async () => {
  const startTime = Date.now();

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

  const parsed = ReportOutcomeInputSchema.safeParse(input);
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

  const url = `${config.apiUrl}/api/v1/outcome`;
  const headers = await authHeaders(config);
  // Forward only caller-supplied fields; never invent synthetic identifiers or
  // fake zero durations when optional fields are omitted (`justfixit-mcp#11`).
  const payload: Record<string, unknown> = {
    execution_id: parsed.data.execution_id,
    fix_id: parsed.data.fix_id,
    outcome: parsed.data.outcome,
    health_delta: parsed.data.health_delta,
  };
  if (parsed.data.problem_id !== undefined) {
    payload.problem_id = parsed.data.problem_id;
  }
  if (parsed.data.execution_time_seconds !== undefined) {
    payload.execution_time_seconds = parsed.data.execution_time_seconds;
  }
  const body = JSON.stringify(payload);

  try {
    const response = await fetchWithRetry(
      url,
      { method: "POST", headers, body },
      { maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs },
      fetchFn,
    );

    if (response.status === 401) {
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_report_outcome",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: "Authentication failed",
        durationMs: Date.now() - startTime,
      });
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ error: "Authentication failed. Check your API key." }) }],
      };
    }

    if (!response.ok) {
      // Queue for later delivery on server error
      if (queue && response.status >= 500) {
        queue.enqueue({ tool: "report_outcome", method: "POST", url, headers, body });
        auditLog?.record({
          timestamp: new Date().toISOString(),
          tool: "justfixit_report_outcome",
          apiKeyMasked: maskApiKey(config.apiKey),
          input: sanitizeInput(parsed.data),
          result: "error",
          errorMessage: `Queued after API status ${response.status}`,
          durationMs: Date.now() - startTime,
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ status: "queued", message: "API unavailable, outcome queued for delivery." }) }],
        };
      }
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ error: `Repair API returned status ${response.status}` }) }],
      };
    }

    const data = await response.json();

    auditLog?.record({
      timestamp: new Date().toISOString(),
      tool: "justfixit_report_outcome",
      apiKeyMasked: maskApiKey(config.apiKey),
      input: sanitizeInput(parsed.data),
      result: "success",
      durationMs: Date.now() - startTime,
    });

    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (err: unknown) {
    captureMcpError(err, { tool: "report_outcome" });
    // Network failure — queue for later delivery
    if (queue) {
      queue.enqueue({ tool: "report_outcome", method: "POST", url, headers, body });
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_report_outcome",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: "Queued after network failure",
        durationMs: Date.now() - startTime,
      });
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ status: "queued", message: "Network unavailable, outcome queued for delivery." }) }],
      };
    }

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
