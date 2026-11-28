/**
 * @justfixit/mcp-server — Local audit log for fix executions and outcomes.
 *
 * Records all tool invocations locally for accountability and debugging.
 * API keys are masked (only last 4 chars shown). No PII is stored.
 */

export interface AuditEntry {
  timestamp: string;
  tool: string;
  apiKeyMasked: string;
  input: Record<string, unknown>;
  result: "success" | "error";
  errorMessage?: string;
  durationMs: number;
}

export interface AuditConfig {
  /** Maximum entries to keep in memory (default 500) */
  maxEntries: number;
}

export class AuditLog {
  private log: AuditEntry[] = [];
  private readonly maxEntries: number;

  constructor(config?: Partial<AuditConfig>) {
    this.maxEntries = config?.maxEntries ?? 500;
  }

  record(entry: AuditEntry): void {
    if (this.log.length >= this.maxEntries) {
      this.log.shift();
    }
    this.log.push(entry);
    logStructured(entry);
  }

  get size(): number {
    return this.log.length;
  }

  entries(): ReadonlyArray<AuditEntry> {
    return [...this.log];
  }

  entriesForTool(tool: string): ReadonlyArray<AuditEntry> {
    return this.log.filter((e) => e.tool === tool);
  }

  clear(): void {
    this.log = [];
  }
}

/**
 * Mask an API key for audit logging. Shows only last 4 characters.
 */
export function maskApiKey(key: string): string {
  if (!key || key.length <= 4) return "****";
  return "****" + key.slice(-4);
}

/**
 * Sanitize input for audit logging — removes large fields and sensitive data.
 */
/**
 * Write a structured JSON log line to stdout when JUSTFIXIT_STRUCTURED_LOGS=true.
 * Compatible with Cloud Logging / GCP structured log ingestion.
 */
export function logStructured(entry: AuditEntry): void {
  if (process.env.JUSTFIXIT_STRUCTURED_LOGS === "true") {
    const structured = {
      severity: entry.result === "error" ? "ERROR" : "INFO",
      message: `mcp.tool.${entry.tool}`,
      ...entry,
    };
    process.stdout.write(JSON.stringify(structured) + "\n");
  }
}

export function sanitizeInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  const obj = input as Record<string, unknown>;
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (key === "system_state") {
      // Don't log full system state — just note it was present
      sanitized[key] = "[system_state provided]";
    } else if (key === "confirmation_token") {
      // Never log live single-use confirmation tokens
      sanitized[key] = "[redacted]";
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}
