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
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import * as net from "node:net";
import { homedir } from "node:os";
import * as path from "node:path";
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

/** Result of proposing a cloud-approved fix to the local `justfixit-agent` over peer-credential IPC. */
export interface LocalAgentIpcProposalResult {
  proposed: boolean;
  actionable?: boolean;
  source?: string;
  fix_package_id?: string | null;
  reason?: string;
}

/** Optional local-agent IPC proposal hook (requires explicit on-device consent before execution). */
export type ProposeLocalAgentFixFn = (params: {
  package_id: string;
  package_version: string;
  problem_id?: string;
}) => Promise<LocalAgentIpcProposalResult>;

/** Transport and out-of-band approval options for {@link handleExecuteFix}. */
export interface ExecuteFixConsentOptions {
  /** Active transport context (defaults to `config.transport`). */
  transport?: TransportMode;
  /** Server-verified out-of-band human approval verifier for HTTP transport. */
  verifyOutOfBandApproval?: OutOfBandApprovalVerifier;
  /** Optional local-agent IPC proposal override for tests (used when `config.localAgentIpc` is true). */
  proposeLocalAgentFix?: ProposeLocalAgentFixFn;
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
  /** Optional diagnosed problem ID (forwarded only to local agent proposal when IPC is enabled). */
  problem_id: z.string().min(1).max(200).regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    "problem_id must start with an alphanumeric character and contain only alphanumeric characters, dots, hyphens, and underscores",
  ).refine(
    (value) => !value.includes(".."),
    "problem_id must not contain '..'",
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
      problem_id: {
        type: "string" as const,
        description: "Optional diagnosed problem ID associated with this fix package.",
      },
    },
    required: ["package_id", "package_version"],
  },
};

const MAX_IPC_SECRET_BYTES = 4096;
const MAX_IPC_RESPONSE_BYTES = 64 * 1024;
const LOCAL_AGENT_IPC_TIMEOUT_MS = 5_000;

const WINDOWS_NAMED_PIPE_RE = /^\\\\\.\\pipe\\[A-Za-z0-9._-]+$/;

function resolveIpcSecretPath(socketPath: string): string {
  if (WINDOWS_NAMED_PIPE_RE.test(socketPath)) {
    return path.join(homedir(), ".justfixit", "agent.secret");
  }
  const parsed = path.parse(socketPath);
  return path.join(parsed.dir, `${parsed.name}.secret`);
}

function assertOwnerOnlyNoSymlink(targetPath: string, expectedType: "dir" | "socket" | "file"): void {
  const st = lstatSync(targetPath);
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink at local agent IPC path: ${expectedType}`);
  }
  if (expectedType === "dir" && !st.isDirectory()) {
    throw new Error("Local agent IPC directory is not a directory");
  }
  if (expectedType === "socket" && !st.isSocket()) {
    throw new Error("Local agent IPC endpoint is not a Unix domain socket");
  }
  if (expectedType === "file" && !st.isFile()) {
    throw new Error("Local agent IPC secret is not a regular file");
  }
  if (typeof process.getuid === "function") {
    const uid = process.getuid();
    if (st.uid !== uid) {
      throw new Error("Local agent IPC path is not owned by the current user");
    }
    if ((st.mode & 0o077) !== 0) {
      throw new Error("Local agent IPC path permissions are too permissive");
    }
  }
}

function readBoundedOwnerOnlySecret(secretPath: string): Buffer {
  const preSt = lstatSync(secretPath);
  if (preSt.isSymbolicLink()) {
    throw new Error("Refusing symlink at local agent IPC path: file");
  }
  if (!preSt.isFile()) {
    throw new Error("Local agent IPC secret is not a regular file");
  }
  const flags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
  const fd = openSync(secretPath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error("Local agent IPC secret is not a regular file");
    }
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      if (st.uid !== uid) {
        throw new Error("Local agent IPC path is not owned by the current user");
      }
      if ((st.mode & 0o077) !== 0) {
        throw new Error("Local agent IPC path permissions are too permissive");
      }
    }
    if (st.size === 0 || st.size > MAX_IPC_SECRET_BYTES) {
      throw new Error("Local agent IPC secret is empty or exceeds maximum length");
    }
    const buf = Buffer.alloc(MAX_IPC_SECRET_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_IPC_SECRET_BYTES) {
        throw new Error("Local agent IPC secret is empty or exceeds maximum length");
      }
    }
    if (total === 0) {
      throw new Error("Local agent IPC secret is empty or exceeds maximum length");
    }
    return buf.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

/**
 * Propose a cloud-approved fix to the local `justfixit-agent` over its
 * owner-only, peer-credential Unix socket (`propose_fix` ONLY — never
 * executing directly and never leaking the local `consent_token`).
 */
export async function proposeFixOverLocalAgentIpc(
  params: { package_id: string; package_version: string; problem_id?: string },
  config: Pick<ServerConfig, "localAgentSocketPath">,
): Promise<LocalAgentIpcProposalResult> {
  const socketPath =
    config.localAgentSocketPath ?? path.join(homedir(), ".justfixit", "agent.sock");
  const isNamedPipe = WINDOWS_NAMED_PIPE_RE.test(socketPath);
  const secretPath = resolveIpcSecretPath(socketPath);

  assertOwnerOnlyNoSymlink(path.dirname(secretPath), "dir");
  if (!isNamedPipe) {
    assertOwnerOnlyNoSymlink(socketPath, "socket");
  }

  const rawSecret = readBoundedOwnerOnlySecret(secretPath);
  const authToken = rawSecret.toString("utf8").trim();
  if (!authToken) {
    throw new Error("Local agent IPC secret is blank");
  }

  const issueId = params.problem_id ?? params.package_id;
  const payload = `${JSON.stringify({
    jsonrpc: "2.0",
    method: "propose_fix",
    params: {
      __ipc_secret: authToken,
      problem_id: issueId,
      title: `Approved fix proposal for ${params.package_id} v${params.package_version}`,
      description: "Repair API approved fix proposal awaiting explicit local user consent",
      category: "other",
      fix_package_id: params.package_id,
    },
    id: 1,
  })}\n`;

  return await new Promise<LocalAgentIpcProposalResult>((resolve, reject) => {
    let settled = false;
    let buffer = "";
    const socket = net.createConnection({ path: socketPath });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error("Local agent IPC proposal timed out"));
      }
    }, LOCAL_AGENT_IPC_TIMEOUT_MS);

    const finish = (fn: () => void) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        fn();
      }
    };

    socket.on("connect", () => {
      socket.write(payload);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_IPC_RESPONSE_BYTES) {
        finish(() => reject(new Error("Local agent IPC response exceeded maximum size")));
        return;
      }
      const nl = buffer.indexOf("\n");
      if (nl === -1) return;
      const line = buffer.slice(0, nl).trim();
      try {
        const parsed = JSON.parse(line) as {
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (parsed.error) {
          finish(() =>
            resolve({
              proposed: false,
              reason: parsed.error?.message || "Local agent rejected fix proposal",
            }),
          );
          return;
        }
        const res = parsed.result ?? {};
        // SECURITY: never forward `consent_token` over MCP responses.
        finish(() =>
          resolve({
            proposed: true,
            actionable: typeof res.actionable === "boolean" ? res.actionable : undefined,
            source: typeof res.source === "string" ? res.source : undefined,
            fix_package_id:
              typeof res.fix_package_id === "string" || res.fix_package_id === null
                ? res.fix_package_id
                : undefined,
          }),
        );
      } catch {
        finish(() => reject(new Error("Malformed JSON-RPC response from local agent IPC")));
      }
    });

    socket.on("error", (err) => {
      finish(() => reject(err));
    });

    socket.on("end", () => {
      if (!settled) {
        finish(() => reject(new Error("Local agent IPC closed connection before responding")));
      }
    });
  });
}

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

    const rawData: unknown = await response.json();
    const apiRecord =
      rawData !== null && typeof rawData === "object" && !Array.isArray(rawData)
        ? (rawData as Record<string, unknown>)
        : { upstream: rawData };
    const isDenied = apiRecord.approved !== true;

    let dispatchStatus: string;
    let localIpcProposal: LocalAgentIpcProposalResult | undefined;

    if (isDenied) {
      dispatchStatus = "rejected_by_consensus";
    } else if (config.localAgentIpc) {
      const proposeFn =
        consentOptions?.proposeLocalAgentFix ??
        ((p) => proposeFixOverLocalAgentIpc(p, config));
      try {
        localIpcProposal = await proposeFn({
          package_id: parsed.data.package_id,
          package_version: parsed.data.package_version,
          problem_id: parsed.data.problem_id,
        });
        dispatchStatus = localIpcProposal.proposed
          ? "proposed_to_local_agent"
          : "approved_awaiting_local_execution";
      } catch (ipcErr: unknown) {
        localIpcProposal = {
          proposed: false,
          reason: ipcErr instanceof Error ? ipcErr.message : "Local agent IPC proposal failed",
        };
        dispatchStatus = "approved_awaiting_local_execution";
      }
    } else {
      dispatchStatus = "approved_awaiting_local_execution";
    }

    const payload: Record<string, unknown> = {
      ...apiRecord,
      dispatch_status: dispatchStatus,
      executed_locally: false,
      local_consent_required: !isDenied,
      ...(localIpcProposal ? { local_ipc_proposal: localIpcProposal } : {}),
    };

    auditLog?.record({
      timestamp: new Date().toISOString(),
      tool: "justfixit_execute_fix",
      apiKeyMasked: maskApiKey(config.apiKey),
      input: sanitizeInput(parsed.data),
      result: "success",
      durationMs: Date.now() - startTime,
    });

    return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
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
