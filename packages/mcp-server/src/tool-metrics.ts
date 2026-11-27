/**
 * Per-tool OTel spans and metrics for the MCP server.
 *
 * Wraps tool handler bodies with `withToolSpan()` to produce:
 *   - A trace span per tool invocation
 *   - Counter for total calls (by tool + status)
 *   - Counter for errors (by tool)
 *   - Histogram for duration (by tool)
 */

import { metrics, trace } from "@opentelemetry/api";

const meter = metrics.getMeter("mcp-server");
const tracer = trace.getTracer("mcp-server");

const toolCallsCounter = meter.createCounter("justfixit.mcp.tool_calls_total", {
  description: "Total MCP tool calls",
});
const toolErrorsCounter = meter.createCounter("justfixit.mcp.tool_errors_total", {
  description: "Total MCP tool errors",
});
const toolDurationHistogram = meter.createHistogram(
  "justfixit.mcp.tool_duration_ms",
  {
    description: "MCP tool call duration in milliseconds",
    unit: "ms",
  },
);

export async function withToolSpan<T>(
  toolName: string,
  fn: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(`mcp.tool.${toolName}`, async (span) => {
    const start = Date.now();
    try {
      span.setAttribute("mcp.tool.name", toolName);
      const result = await fn();
      toolCallsCounter.add(1, { tool: toolName, status: "success" });
      toolDurationHistogram.record(Date.now() - start, { tool: toolName });
      span.end();
      return result;
    } catch (err) {
      toolCallsCounter.add(1, { tool: toolName, status: "error" });
      toolErrorsCounter.add(1, { tool: toolName });
      toolDurationHistogram.record(Date.now() - start, { tool: toolName });
      span.recordException(err as Error);
      span.end();
      throw err;
    }
  });
}
