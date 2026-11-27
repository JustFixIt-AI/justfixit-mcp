import { describe, it, expect } from "vitest";
import { AuditLog, maskApiKey, sanitizeInput } from "../src/audit.js";

describe("AuditLog", () => {
  it("records and retrieves entries", () => {
    const log = new AuditLog();
    log.record({
      timestamp: "2025-01-01T00:00:00Z",
      tool: "justfixit_execute_fix",
      apiKeyMasked: "****1234",
      input: { package_id: "pkg_001" },
      result: "success",
      durationMs: 150,
    });
    expect(log.size).toBe(1);
    expect(log.entries()[0].tool).toBe("justfixit_execute_fix");
  });

  it("filters entries by tool", () => {
    const log = new AuditLog();
    log.record({ timestamp: "t1", tool: "diagnose", apiKeyMasked: "****", input: {}, result: "success", durationMs: 10 });
    log.record({ timestamp: "t2", tool: "execute_fix", apiKeyMasked: "****", input: {}, result: "success", durationMs: 20 });
    log.record({ timestamp: "t3", tool: "diagnose", apiKeyMasked: "****", input: {}, result: "error", durationMs: 30 });

    const diagnoseEntries = log.entriesForTool("diagnose");
    expect(diagnoseEntries).toHaveLength(2);
  });

  it("evicts oldest when at capacity", () => {
    const log = new AuditLog({ maxEntries: 2 });
    log.record({ timestamp: "t1", tool: "a", apiKeyMasked: "****", input: {}, result: "success", durationMs: 1 });
    log.record({ timestamp: "t2", tool: "b", apiKeyMasked: "****", input: {}, result: "success", durationMs: 2 });
    log.record({ timestamp: "t3", tool: "c", apiKeyMasked: "****", input: {}, result: "success", durationMs: 3 });
    expect(log.size).toBe(2);
    expect(log.entries()[0].tool).toBe("b");
  });

  it("clears all entries", () => {
    const log = new AuditLog();
    log.record({ timestamp: "t1", tool: "a", apiKeyMasked: "****", input: {}, result: "success", durationMs: 1 });
    log.clear();
    expect(log.size).toBe(0);
  });
});

describe("maskApiKey", () => {
  it("masks all but last 4 chars", () => {
    expect(maskApiKey("jfx_test_key_1234")).toBe("****1234");
  });

  it("returns **** for short keys", () => {
    expect(maskApiKey("abc")).toBe("****");
    expect(maskApiKey("")).toBe("****");
  });
});

describe("sanitizeInput", () => {
  it("redacts system_state field", () => {
    const result = sanitizeInput({ system_state: { os: { platform: "windows" } }, query: "test" });
    expect(result.system_state).toBe("[system_state provided]");
    expect(result.query).toBe("test");
  });

  it("returns empty object for non-object input", () => {
    expect(sanitizeInput(null)).toEqual({});
    expect(sanitizeInput("string")).toEqual({});
    expect(sanitizeInput(42)).toEqual({});
  });

  it("passes through normal fields", () => {
    const result = sanitizeInput({ package_id: "pkg_001", user_confirmed: true });
    expect(result.package_id).toBe("pkg_001");
    expect(result.user_confirmed).toBe(true);
  });
});
