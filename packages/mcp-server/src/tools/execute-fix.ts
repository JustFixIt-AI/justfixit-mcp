/**
 * justfixit_execute_fix — Validates input, enforces transport-appropriate human
 * consent, and forwards an authenticated approval request to the configured
 * Repair API (`POST /api/v1/fix/execute`).
 *
 * Security invariants (fail-closed):
 * - Caller- or LLM-supplied `user_confirmed` flags are NEVER trusted for
 *   authorization.
 * - Over **stdio** transport, interactive MCP elicitation (spec 2025-06-18+) is
 *   required. If elicitation is unavailable, declines/cancels, or throws,
 *   execution fails closed with zero API calls.
 * - Over **Streamable HTTP** transport, in-band MCP elicitation is DISABLED
 *   because the HTTP caller is on the remote side of the socket and could
 *   approve its own repair request. Execution over HTTP
 *   fails closed unless a server-verified out-of-band human approval verifier
 *   explicitly approves the request.
 * - At-most-once dispatch (`justfixit-mcp#12`): `POST /api/v1/fix/execute` is
 *   non-idempotent and is ALWAYS sent with `maxRetries: 0` and an
 *   `Idempotency-Key` header. Timeouts or dropped connections after dispatch
 *   return an explicit ambiguous-outcome (`status: "unknown"`) response rather
 *   than retrying or falsely claiming the fix did not run.
 * - Honest trust boundary (`justfixit-mcp#11`): this MCP server ONLY forwards
 *   authenticated approval requests to `config.apiUrl`; it does NOT execute
 *   repairs locally, create snapshots, verify JFX signatures, or monitor
 *   system health.
 */

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ServerConfig, TransportMode } from "../config.js";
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
 * Function that requests interactive human consent via MCP elicitation
 * (stdio transport only).
 */
export type ElicitConsentFn = (params: {
  package_id: string;
  package_version: string;
}) => Promise<ElicitResult>;

/** Result from a server-verified out-of-band human approval channel. */
export interface OutOfBandApprovalResult {
  approved: boolean;
  reason?: string;
}

/**
 * Server-side verifier for out-of-band human approval (required for
 * `justfixit_execute_fix` over Streamable HTTP transport so an HTTP caller
 * cannot approve its own request via in-band elicitation).
 */
export type OutOfBandApprovalVerifier = (params: {
  package_id: string;
  package_version: string;
  confirmation_token?: string;
}) => Promise<OutOfBandApprovalResult> | OutOfBandApprovalResult;

/** Transport and out-of-band approval options for {@link handleExecuteFix}. */
export interface ExecuteFixConsentOptions {
  /** Active transport context (defaults to `config.transport`). */
  transport?: TransportMode;
  /** Server-verified out-of-band human approval verifier for HTTP transport. */
  verifyOutOfBandApproval?: OutOfBandApprovalVerifier;
}

/**
 * Build the stdio MCP elicitation consent prompt for `justfixit_execute_fix`.
 *
 * States only what this MCP server actually guarantees (forwarding an
 * authenticated approval request to `apiUrl`) and explicitly attributes
 * snapshot creation, cryptographic signature verification, and health
 * monitoring to the downstream Repair API / local repair agent.
 */
export function buildExecuteFixElicitationRequest(
  params: { package_id: string; package_version: string },
  apiUrl: string,
) {
  return {
    message: [
      `Confirm forwarding a fix approval request to the configured Repair API.`,
      ``,
      `Fix package: ${params.package_id} v${params.package_version}`,
      `Target API:  ${apiUrl}`,
      ``,
      `What this MCP server does:`,
      `• Forwards an authenticated approval request (POST /api/v1/fix/execute) to the target Repair API above.`,
      ``,
      `What this MCP server does NOT perform:`,
      `• This MCP server does not execute repairs locally, create system snapshots, verify JFX cryptographic signatures, or monitor system health.`,
      `• Snapshot creation, signature verification, rollback, and health monitoring are enforced separately by the downstream Repair API and/or local repair agent (justfixit-agent) if and when execution occurs.`,
      ``,
      `Do you approve forwarding this request?`,
    ].join("\n"),
    requestedSchema: {
      type: "object" as const,
      properties: {
        confirm_execution: {
          type: "boolean" as const,
          title: "I approve forwarding this fix request",
          description:
            "Check this box to authorize this MCP server to forward your approval for this fix package to the configured Repair API.",
        },
      },
      required: ["confirm_execution"],
    },
  };
}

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
  /**
   * @deprecated Ignored for authorization (fail-closed).
   * Interactive human consent must be obtained via MCP elicitation or out-of-band approval.
   */
  user_confirmed: z.boolean().optional(),
});

export type ExecuteFixInput = z.infer<typeof ExecuteFixInputSchema>;

// ─── Tool definition ────────────────────────────────────────────

export const executeFixToolDefinition = {
  name: "justfixit_execute_fix",
  description:
    "Forward an authenticated fix approval request to the configured Repair API. Over stdio, interactive human consent is required via MCP elicitation. Over Streamable HTTP, in-band elicitation is disabled and a server-verified out-of-band human approval channel is required. This MCP server does not verify JFX signatures, create snapshots, or execute repairs locally; those controls belong to the downstream Repair API and local repair agent.",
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
  consentOptions?: ExecuteFixConsentOptions,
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

  // ── Consent gate (transport-separated, fail-closed) ───────────
  // SECURITY:
  // - Never trust caller/LLM-asserted `user_confirmed`.
  // - Over Streamable HTTP transport, NEVER accept in-band MCP elicitation
  //   because the HTTP caller can answer its own elicitation and self-approve.
  //   Require an explicit server-verified out-of-band human approval verifier.
  // - Over stdio transport, require interactive MCP elicitation.

  // Monotonic HTTP guard: once either config or options indicates HTTP transport,
  // in-band elicitation can never be re-enabled via a stdio override.
  const isHttpTransport =
    config.transport === "http" || consentOptions?.transport === "http";
  let consentMethod: "elicitation" | "out_of_band";

  if (isHttpTransport) {
    const verifyOutOfBand = consentOptions?.verifyOutOfBandApproval;
    if (!verifyOutOfBand) {
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_execute_fix",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: "http_consent_unavailable: in-band elicitation is disabled over HTTP transport",
        durationMs: Date.now() - startTime,
      });

      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error:
                "Execution rejected: in-band MCP elicitation is disabled over Streamable HTTP transport because an HTTP caller can self-approve its own request. Use stdio transport for interactive human elicitation or configure a server-verified out-of-band human approval channel.",
            }),
          },
        ],
      };
    }

    try {
      const approval = await verifyOutOfBand({
        package_id: parsed.data.package_id,
        package_version: parsed.data.package_version,
        confirmation_token: parsed.data.confirmation_token,
      });
      if (!approval.approved) {
        const reason = approval.reason?.trim() || "Out-of-band human approval was not granted.";
        auditLog?.record({
          timestamp: new Date().toISOString(),
          tool: "justfixit_execute_fix",
          apiKeyMasked: maskApiKey(config.apiKey),
          input: sanitizeInput(parsed.data),
          result: "error",
          errorMessage: `http_consent_denied: ${reason}`,
          durationMs: Date.now() - startTime,
        });
        return {
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ error: `Execution rejected: ${reason}` }) }],
        };
      }
      consentMethod = "out_of_band";
    } catch (err: unknown) {
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_execute_fix",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: `http_consent_failed: ${err instanceof Error ? err.message : "Unknown error"}`,
        durationMs: Date.now() - startTime,
      });
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error:
                "Execution rejected: server-side out-of-band human approval verification failed.",
            }),
          },
        ],
      };
    }
  } else {
    if (!elicitConsent) {
      auditLog?.record({
        timestamp: new Date().toISOString(),
        tool: "justfixit_execute_fix",
        apiKeyMasked: maskApiKey(config.apiKey),
        input: sanitizeInput(parsed.data),
        result: "error",
        errorMessage: "consent_unavailable: MCP elicitation is unavailable; caller-asserted user_confirmed is ignored",
        durationMs: Date.now() - startTime,
      });

      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error:
                "Execution rejected: interactive MCP elicitation is unavailable. Caller-supplied user_confirmed flags are not trusted for authorization; obtain out-of-band human approval or use an MCP client that supports elicitation.",
            }),
          },
        ],
      };
    }

    try {
      const elicitResult = await elicitConsent({
        package_id: parsed.data.package_id,
        package_version: parsed.data.package_version,
      });

      if (!(elicitResult.action === "accept" && elicitResult.content?.confirm_execution === true)) {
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
      // Elicitation failed (client doesn't support it, transport error, etc.) — fail closed.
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
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              error:
                "Execution rejected: user consent could not be obtained because MCP elicitation failed. Caller-supplied user_confirmed flags are not trusted for authorization; obtain out-of-band human approval or retry with an MCP client that supports elicitation.",
            }),
          },
        ],
      };
    }

    consentMethod = "elicitation";
  }

  // ── Execute the fix (at-most-once dispatch — never retry POST /fix/execute) ──
  // SECURITY: POST /api/v1/fix/execute is non-idempotent. Even if config.maxRetries > 0,
  // it MUST be sent at most once per human consent with a non-reversible Idempotency-Key
  // header (SHA-256 of confirmation_token when present, else randomUUID()) so transient
  // 5xx/429/timeouts never trigger duplicate executions and raw tokens never leak in headers.

  const idempotencyKey = parsed.data.confirmation_token
    ? createHash("sha256").update(parsed.data.confirmation_token).digest("hex")
    : randomUUID();

  // Prepare auth headers BEFORE dispatch so pre-dispatch failures are never misclassified
  // as post-dispatch ambiguous outcomes.
  let baseHeaders: Record<string, string>;
  try {
    baseHeaders = await authHeaders(config);
  } catch (err: unknown) {
    captureMcpError(err, { tool: "execute_fix" });
    const message = `Failed to prepare authentication headers before dispatch: ${err instanceof Error ? err.message : "Unknown error"}`;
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

  try {
    const response = await fetchWithRetry(
      `${config.apiUrl}/api/v1/fix/execute`,
      {
        method: "POST",
        headers: {
          ...baseHeaders,
          "Idempotency-Key": idempotencyKey,
        },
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
      { maxRetries: 0, baseDelayMs: config.retryBaseDelayMs, timeoutMs: config.requestTimeoutMs },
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

    if (response.status === 502 || response.status === 504) {
      const message = `Execution outcome unknown (Repair API gateway returned status ${response.status} after dispatch) — check fix status before retrying.`;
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
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              status: "unknown",
              outcome_ambiguous: true,
              error: message,
            }),
          },
        ],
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
    const errName = err instanceof Error || err instanceof DOMException ? err.name : "";
    const isTimeout = errName === "AbortError" || errName === "TimeoutError";
    const message = isTimeout
      ? "Execution outcome unknown (request timed out after dispatch) — check fix status before retrying."
      : `Execution outcome unknown (connection dropped or network error after dispatch: ${err instanceof Error ? err.message : "Unknown error"}) — check fix status before retrying.`;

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
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            status: "unknown",
            outcome_ambiguous: true,
            error: message,
          }),
        },
      ],
    };
  }
  });
}
