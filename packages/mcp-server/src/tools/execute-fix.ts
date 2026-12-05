/**
 * justfixit_execute_fix — Validates signature, obtains real user consent
 * via MCP elicitation, delegates execution to local agent via Repair API.
 *
 * MCP elicitation (spec 2025-06-18+) replaces the old `user_confirmed`
 * boolean parameter. Instead of trusting the calling agent to have asked
 * the user, the server requests consent directly from the human through
 * the MCP client's elicitation UI.
 *
 * Backward compatibility: if no elicit function is provided (non-MCP
 * callers), falls back to requiring `user_confirmed === true` in input.
 */

import { z } from "zod";
import type { ServerConfig } from "../config.js";
import { authHeaders, validateApiKey, RateLimiter } from "../auth.js";
import { fetchWithRetry } from "../retry.js";
import { AuditLog, maskApiKey, sanitizeInput } from "../audit.js";
import { captureMcpError } from "../observability.js";
import { withToolSpan } from "../tool-metrics.js";

// ─── Types ──────────────────────────────────────────────────────

/** Result from MCP elicitation — mirrors the protocol's ElicitResult. */
export interface ElicitResult {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean | string[]>;
}

/**
 * Function that requests user consent via MCP elicitation.
 * Called with package details so the consent dialog can show what
 * the user is approving.
 */
export type ElicitConsentFn = (params: {
  package_id: string;
  package_version: string;
}) => Promise<ElicitResult>;

// ─── Zod schemas ────────────────────────────────────────────────

export const ExecuteFixInputSchema = z.object({
  // SECURITY: Restrict to safe characters to prevent injection (CWE-22/CWE-93).
  package_id: z.string().min(1, "package_id is required").regex(
    /^[a-zA-Z0-9._/-]+$/,
    "package_id must contain only alphanumeric characters, dots, hyphens, slashes, and underscores",
  ),
  package_version: z.string().min(1, "package_version is required").regex(
    /^[a-zA-Z0-9._+-]+$/,
    "package_version must be a valid semver-like string",
  ),
  /** Single-use stateless HMAC confirmation token issued by GET /api/v1/fix/:problemId (#206). */
  confirmation_token: z.string().min(1).max(4096).regex(
    /^[a-zA-Z0-9._-]+$/,
    "confirmation_token must contain only safe token characters",
  ).optional(),
  /** @deprecated Use MCP elicitation instead. Kept for backward compatibility with non-MCP callers. */
  user_confirmed: z.boolean().optional(),
});

export type ExecuteFixInput = z.infer<typeof ExecuteFixInputSchema>;

// ─── Tool definition ────────────────────────────────────────────

export const executeFixToolDefinition = {
  name: "justfixit_execute_fix",
  description:
    "Execute a fix package on the user's system. User consent is obtained via MCP elicitation — the user sees a confirmation dialog before any changes are made. Validates package signature and delegates to the local repair agent.",
  inputSchema: {
    type: "object" as const,
    properties: {
      package_id: { type: "string" as const, description: "The ID of the JFX package to execute." },
      package_version: { type: "string" as const, description: "The version of the JFX package." },
      confirmation_token: {
        type: "string" as const,
        description: "Single-use confirmation token returned by justfixit_get_fix for this package.",
      },
    },
    required: ["package_id", "package_version"],
  },
};

// ─── Handler ────────────────────────────────────────────────────

export async function handleExecuteFix(
  input: unknown,
  config: ServerConfig,
  rateLimiter: RateLimiter,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  auditLog?: AuditLog,
  elicitConsent?: ElicitConsentFn,
) {
  return withToolSpan("execute_fix", async () => {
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

  const parsed = ExecuteFixInputSchema.safeParse(input);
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

  // ── Consent gate: MCP elicitation (preferred) or legacy boolean ──

  let consentGranted = false;
  let consentMethod: "elicitation" | "legacy_boolean" | "none" = "none";

  if (elicitConsent) {
    // MCP elicitation available — request real consent from the user
    try {
      const elicitResult = await elicitConsent({
        package_id: parsed.data.package_id,
        package_version: parsed.data.package_version,
      });

      if (elicitResult.action === "accept" && elicitResult.content?.confirm_execution === true) {
        consentGranted = true;
        consentMethod = "elicitation";
      } else {
        // User declined, cancelled, or didn't check the confirm box
        const reason = elicitResult.action === "decline"
          ? "User declined the fix execution."
          : elicitResult.action === "cancel"
            ? "User cancelled the consent dialog."
            : "User did not confirm execution in the consent dialog.";

        auditLog?.record({
          timestamp: new Date().toISOString(),
          tool: "justfixit_execute_fix",
          apiKeyMasked: maskApiKey(config.apiKey),
          input: sanitizeInput(parsed.data),
          result: "error",
          errorMessage: `consent_denied: ${reason}`,
          durationMs: Date.now() - startTime,
        });

        return {
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ error: reason }) }],
        };
      }
    } catch (err: unknown) {
      // Elicitation failed (client doesn't support it, transport error, etc.)
      // Fall back to legacy boolean if available
      if (parsed.data.user_confirmed === true) {
        consentGranted = true;
        consentMethod = "legacy_boolean";
      } else {
        auditLog?.record({
          timestamp: new Date().toISOString(),
          tool: "justfixit_execute_fix",
          apiKeyMasked: maskApiKey(config.apiKey),
          input: sanitizeInput(parsed.data),
          result: "error",
          errorMessage: `elicitation_failed: ${err instanceof Error ? err.message : "Unknown error"}`,
          durationMs: Date.now() - startTime,
        });

        return {
          isError: true,
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              error: "User consent could not be obtained. Elicitation failed and no legacy confirmation provided.",
            }),
          }],
        };
      }
    }
  } else {
    // No elicitation available — fall back to legacy boolean gate
    if (parsed.data.user_confirmed === true) {
      consentGranted = true;
      consentMethod = "legacy_boolean";
    }
  }

  if (!consentGranted) {
    auditLog?.record({
      timestamp: new Date().toISOString(),
      tool: "justfixit_execute_fix",
      apiKeyMasked: maskApiKey(config.apiKey),
      input: sanitizeInput(parsed.data),
      result: "error",
      errorMessage: "no consent: elicitation not available and user_confirmed not true",
      durationMs: Date.now() - startTime,
    });

    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: "Execution rejected: user consent is required. Pass user_confirmed=true or use an MCP client that supports elicitation.",
          }),
        },
      ],
    };
  }

  // ── Execute the fix ───────────────────────────────────────────

  try {
    const response = await fetchWithRetry(
      `${config.apiUrl}/api/v1/fix/execute`,
      {
        method: "POST",
        headers: await authHeaders(config),
        body: JSON.stringify({
          package_id: parsed.data.package_id,
          version: parsed.data.package_version,
          user_confirmed: true,
          agent_id: config.mode === "local" ? "local-agent" : "cloud-agent",
          ...(parsed.data.confirmation_token ? { confirmation_token: parsed.data.confirmation_token } : {}),
          consent_method: consentMethod,
          consent_timestamp: new Date().toISOString(),
        }),
      },
      { maxRetries: config.maxRetries, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs },
      fetchFn,
    );

    if (response.status === 401) {
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_execute_fix",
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
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_execute_fix",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: `API status ${response.status}`,
        durationMs: Date.now() - startTime,
      });
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ error: `Repair API returned status ${response.status}` }) }],
      };
    }

    const data = await response.json();

    auditLog?.record({
      timestamp: new Date().toISOString(),
      tool: "justfixit_execute_fix",
      apiKeyMasked: maskApiKey(config.apiKey),
      input: sanitizeInput(parsed.data),
      result: "success",
      durationMs: Date.now() - startTime,
    });

    return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (err: unknown) {
    captureMcpError(err, { tool: "execute_fix" });
    const message = err instanceof DOMException && err.name === "AbortError"
      ? "Request timed out after retries. Please check your network connection."
      : `Network error: ${err instanceof Error ? err.message : "Unknown error"}`;

    auditLog?.record({
      timestamp: new Date().toISOString(),
      tool: "justfixit_execute_fix",
      apiKeyMasked: maskApiKey(config.apiKey),
      input: sanitizeInput(parsed.data),
      result: "error",
      errorMessage: message,
      durationMs: Date.now() - startTime,
    });

    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
    };
  }
  });
}
