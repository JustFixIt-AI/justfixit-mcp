# justfixit.AI MCP Server

**Priority:** P1 (build first)
**Layer:** Integration interface between Layer 1 (Local Agents) and Layer 2 (Repair Intelligence API)
**Tech:** TypeScript / Node.js (MCP SDK)
**Status:** Design complete, implementation pending

---

## Overview

The MCP server is the primary integration interface for the justfixit.AI platform. It exposes six tools over the Model Context Protocol (MCP) that give any compatible agent — Claude Desktop, UI-TARS, Cua, Agent TARS, or custom implementations — direct access to the repair intelligence backend.

When an agent connects, it discovers six tools via the standard MCP `tools/list` handshake. The agent can then diagnose problems, search for fixes, retrieve certified fix plans, execute them with full rollback protection, report outcomes so the platform learns, and query system health metrics.

The server does not perform repairs itself. It translates MCP tool calls into requests against the Repair Intelligence API (Layer 2) and the Fix Repository (Layer 3), handles authentication, verifies cryptographic signatures on fix packages, and returns structured results the agent can act on.

## Server Types

### 1. Cloud MCP Server (primary)

Hosted by justfixit.AI at `mcp.justfixit.ai`. Agents connect remotely via the MCP Streamable HTTP transport. This is the simplest integration path — users add a single URL to their agent configuration and authenticate with a justfixit.AI account.

- Transport: Streamable HTTP (`https://mcp.justfixit.ai/mcp`)
- Auth: Firebase Auth (JWT bearer token)
- Deployment: Cloud Run (auto-scaling, regional)
- Latency target: < 200ms for diagnose, < 100ms for search

### 2. Local MCP Server

Installed alongside a local agent on the user's machine. Connects to the same backend APIs but adds local caching and offline operation. When the network is unavailable, the local server can still serve cached fix packages and queue outcome reports for later sync.

- Transport: stdio (for local agent integration)
- Cache: SQLite-backed local cache of fix packages
- Sync: Background sync when connectivity is restored
- Install: `npm install -g @justfixit/mcp-server`

### 3. Vendor MCP Servers

Each hardware/software vendor can host their own MCP server that serves vendor-certified fixes. justfixit.AI acts as a registry and router — when an agent calls `justfixit_get_fix`, the platform may route to a vendor server if the vendor has a certified fix for that specific problem.

- Registry: justfixit.AI maintains a registry of vendor MCP endpoints
- Routing: Transparent to the agent; the response includes provenance metadata
- Trust: Vendor packages are signed with vendor keys registered in the justfixit.AI trust chain

## MCP Tools

The server exposes exactly six tools. Each tool has a strict JSON Schema for its input and a well-defined output structure.

### 1. `justfixit_diagnose`

Analyze system state and identify problems.

The agent collects system information (OS version, installed software, recent errors, hardware profile, user-reported symptoms) and passes it as a structured object. The server forwards this to the Repair Intelligence API, which runs diagnostic models and returns a ranked list of identified problems with confidence scores.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "system_state": {
      "type": "object",
      "description": "Current system state collected by the agent.",
      "properties": {
        "os": {
          "type": "object",
          "properties": {
            "platform": {
              "type": "string",
              "enum": ["windows", "macos", "linux"],
              "description": "Operating system platform."
            },
            "version": {
              "type": "string",
              "description": "OS version string (e.g., '14.3.1', '11 23H2', '6.5.0-44-generic')."
            },
            "build": {
              "type": "string",
              "description": "OS build number if available."
            },
            "arch": {
              "type": "string",
              "enum": ["x64", "arm64"],
              "description": "CPU architecture."
            }
          },
          "required": ["platform", "version", "arch"]
        },
        "hardware": {
          "type": "object",
          "description": "Hardware profile. All fields optional; more data yields better diagnosis.",
          "properties": {
            "cpu": { "type": "string", "description": "CPU model string." },
            "ram_gb": { "type": "number", "description": "Total RAM in GB." },
            "disk_type": { "type": "string", "enum": ["ssd", "hdd", "nvme"], "description": "Primary disk type." },
            "disk_free_gb": { "type": "number", "description": "Free disk space in GB." },
            "gpu": { "type": "string", "description": "GPU model string if present." }
          }
        },
        "software": {
          "type": "array",
          "description": "List of relevant installed software with versions.",
          "items": {
            "type": "object",
            "properties": {
              "name": { "type": "string" },
              "version": { "type": "string" },
              "publisher": { "type": "string" }
            },
            "required": ["name", "version"]
          }
        },
        "errors": {
          "type": "array",
          "description": "Recent error codes, log entries, or crash reports.",
          "items": {
            "type": "object",
            "properties": {
              "source": { "type": "string", "description": "Where the error came from (e.g., 'event_log', 'crash_report', 'stderr')." },
              "code": { "type": "string", "description": "Error code if available." },
              "message": { "type": "string", "description": "Error message or log line." },
              "timestamp": { "type": "string", "format": "date-time", "description": "When the error occurred (ISO 8601)." }
            },
            "required": ["source", "message"]
          }
        },
        "symptoms": {
          "type": "array",
          "description": "User-reported symptoms in natural language.",
          "items": { "type": "string" }
        }
      },
      "required": ["os"]
    },
    "context": {
      "type": "object",
      "description": "Optional context to narrow diagnosis.",
      "properties": {
        "category": {
          "type": "string",
          "enum": ["performance", "crash", "network", "display", "audio", "storage", "boot", "security", "software", "hardware", "other"],
          "description": "Problem category hint."
        },
        "urgency": {
          "type": "string",
          "enum": ["low", "medium", "high", "critical"],
          "description": "How urgent the issue is."
        },
        "previous_attempts": {
          "type": "array",
          "description": "Fixes the user has already tried.",
          "items": { "type": "string" }
        }
      }
    }
  },
  "required": ["system_state"]
}
```

**Output Structure:**

```json
{
  "diagnosis_id": "diag_abc123",
  "timestamp": "2026-03-05T12:00:00Z",
  "problems": [
    {
      "problem_id": "prob_001",
      "title": "Corrupted Windows Update Cache",
      "description": "The Windows Update cache contains corrupted files preventing updates from installing.",
      "category": "software",
      "confidence": 0.92,
      "severity": "medium",
      "evidence": [
        "Error code 0x80070002 in Windows Update log",
        "Multiple failed update attempts in last 7 days"
      ],
      "fix_available": true,
      "fix_count": 3
    }
  ],
  "system_health": {
    "overall_score": 72,
    "cpu_health": 95,
    "memory_health": 88,
    "disk_health": 65,
    "network_health": 90
  }
}
```

---

### 2. `justfixit_get_fix`

Get a certified fix plan for a diagnosed problem.

Given a problem ID from a prior diagnosis, this tool retrieves the best matching fix package (JFX). The agent can specify a tier preference to control the trust level of the fix. The response includes the full fix plan with steps, a risk score, historical success rate, and estimated duration.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "problem_id": {
      "type": "string",
      "description": "Problem ID from a justfixit_diagnose result."
    },
    "system_profile": {
      "type": "object",
      "description": "System profile for compatibility matching.",
      "properties": {
        "os_platform": { "type": "string", "enum": ["windows", "macos", "linux"] },
        "os_version": { "type": "string" },
        "arch": { "type": "string", "enum": ["x64", "arm64"] }
      },
      "required": ["os_platform", "os_version", "arch"]
    },
    "tier_preference": {
      "type": "string",
      "enum": ["vendor_only", "community", "experimental"],
      "default": "community",
      "description": "Trust tier preference. 'vendor_only' returns only vendor-certified fixes. 'community' includes community-verified fixes. 'experimental' includes unverified fixes."
    },
    "options": {
      "type": "object",
      "properties": {
        "include_alternatives": {
          "type": "boolean",
          "default": false,
          "description": "If true, return alternative fix packages in addition to the best match."
        },
        "max_risk_score": {
          "type": "number",
          "minimum": 0,
          "maximum": 100,
          "description": "Maximum acceptable risk score (0 = no risk, 100 = high risk)."
        }
      }
    }
  },
  "required": ["problem_id", "system_profile"]
}
```

**Output Structure:**

```json
{
  "package": {
    "package_id": "jfx_wupdate_cache_clear_v2",
    "version": "2.1.0",
    "title": "Windows Update Cache Reset",
    "description": "Safely clears and rebuilds the Windows Update cache.",
    "tier": "vendor",
    "vendor": "microsoft",
    "risk_score": 12,
    "success_rate": 0.94,
    "times_executed": 48210,
    "estimated_duration_seconds": 120,
    "requires_reboot": false,
    "requires_admin": true,
    "creates_snapshot": true,
    "rollback_supported": true,
    "steps_preview": [
      "Stop Windows Update service",
      "Clear SoftwareDistribution folder",
      "Clear catroot2 folder",
      "Restart Windows Update service",
      "Trigger update check"
    ],
    "signature": {
      "algorithm": "ECDSA-P256-SHA256",
      "signer": "microsoft-vendor-key-2026",
      "value": "base64-encoded-signature"
    }
  },
  "alternatives": [],
  "compatibility": {
    "compatible": true,
    "warnings": []
  }
}
```

---

### 3. `justfixit_execute_fix`

Execute a JFX fix package.

This is the most sensitive tool. It creates a system snapshot before execution, runs the fix steps, and verifies the outcome. The agent must set `user_confirmed: true` to indicate the user has approved the fix. The server verifies the package signature before allowing execution.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "package_id": {
      "type": "string",
      "description": "Package ID from a justfixit_get_fix result."
    },
    "package_version": {
      "type": "string",
      "description": "Exact version of the package to execute."
    },
    "user_confirmed": {
      "type": "boolean",
      "description": "Must be true. The agent must obtain explicit user confirmation before execution."
    },
    "execution_options": {
      "type": "object",
      "properties": {
        "dry_run": {
          "type": "boolean",
          "default": false,
          "description": "If true, simulate execution without making changes."
        },
        "create_snapshot": {
          "type": "boolean",
          "default": true,
          "description": "If true, create a system restore point before execution."
        },
        "timeout_seconds": {
          "type": "integer",
          "default": 300,
          "description": "Maximum execution time before automatic rollback."
        },
        "rollback_on_failure": {
          "type": "boolean",
          "default": true,
          "description": "If true, automatically rollback on any step failure."
        }
      }
    }
  },
  "required": ["package_id", "package_version", "user_confirmed"]
}
```

**Output Structure:**

```json
{
  "execution_id": "exec_xyz789",
  "status": "success",
  "started_at": "2026-03-05T12:01:00Z",
  "completed_at": "2026-03-05T12:02:45Z",
  "duration_seconds": 105,
  "snapshot_id": "snap_abc456",
  "steps_completed": [
    {
      "step": 1,
      "description": "Stop Windows Update service",
      "status": "success",
      "duration_ms": 2300
    },
    {
      "step": 2,
      "description": "Clear SoftwareDistribution folder",
      "status": "success",
      "duration_ms": 15400
    }
  ],
  "verification": {
    "passed": true,
    "checks": [
      {
        "check": "Windows Update service running",
        "result": "pass"
      },
      {
        "check": "Update check initiated successfully",
        "result": "pass"
      }
    ]
  },
  "rollback_available": true
}
```

---

### 4. `justfixit_report_outcome`

Report the outcome of a fix execution for platform learning.

After a fix executes, the agent should report back whether it actually solved the problem. This feeds the Adaptive Learning Engine, which adjusts success rates, confidence scores, and routing decisions over time. Reporting is not required but strongly encouraged — it makes the platform smarter for everyone.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "execution_id": {
      "type": "string",
      "description": "Execution ID from a justfixit_execute_fix result."
    },
    "fix_id": {
      "type": "string",
      "description": "Package ID of the fix that was executed."
    },
    "outcome": {
      "type": "string",
      "enum": ["success", "failure", "partial", "rollback"],
      "description": "Outcome of the fix. 'success' = problem resolved. 'failure' = problem persists. 'partial' = some improvement. 'rollback' = fix was rolled back."
    },
    "health_delta": {
      "type": "object",
      "description": "Change in system health scores after the fix.",
      "properties": {
        "overall_before": { "type": "number", "minimum": 0, "maximum": 100 },
        "overall_after": { "type": "number", "minimum": 0, "maximum": 100 },
        "category_deltas": {
          "type": "object",
          "description": "Per-category health changes.",
          "additionalProperties": { "type": "number" }
        }
      }
    },
    "notes": {
      "type": "string",
      "description": "Optional freeform notes from the agent or user about the outcome."
    },
    "follow_up_errors": {
      "type": "array",
      "description": "Any new errors that appeared after fix execution.",
      "items": {
        "type": "object",
        "properties": {
          "code": { "type": "string" },
          "message": { "type": "string" }
        }
      }
    }
  },
  "required": ["execution_id", "fix_id", "outcome"]
}
```

**Output Structure:**

```json
{
  "acknowledged": true,
  "outcome_id": "out_def012",
  "platform_message": "Thank you for reporting. This outcome has been recorded and will improve future fix recommendations.",
  "suggested_next": {
    "action": "none",
    "message": "No further action needed."
  }
}
```

---

### 5. `justfixit_search`

Search the fix repository.

A general-purpose search tool that lets agents find fix packages by keyword, platform, tier, and minimum success score. Useful when the agent wants to explore available fixes without going through the full diagnose flow, or when the user describes a problem in natural language.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "description": "Natural language search query (e.g., 'bluetooth not connecting after sleep on macOS')."
    },
    "filters": {
      "type": "object",
      "properties": {
        "platform": {
          "type": "string",
          "enum": ["windows", "macos", "linux"],
          "description": "Filter by target platform."
        },
        "tier": {
          "type": "string",
          "enum": ["vendor", "community", "experimental"],
          "description": "Filter by trust tier."
        },
        "category": {
          "type": "string",
          "enum": ["performance", "crash", "network", "display", "audio", "storage", "boot", "security", "software", "hardware"],
          "description": "Filter by problem category."
        },
        "min_success_rate": {
          "type": "number",
          "minimum": 0,
          "maximum": 1,
          "description": "Minimum success rate (0.0 to 1.0)."
        },
        "max_risk_score": {
          "type": "number",
          "minimum": 0,
          "maximum": 100,
          "description": "Maximum acceptable risk score."
        }
      }
    },
    "pagination": {
      "type": "object",
      "properties": {
        "offset": { "type": "integer", "default": 0, "description": "Number of results to skip." },
        "limit": { "type": "integer", "default": 10, "maximum": 50, "description": "Maximum results to return." }
      }
    },
    "sort_by": {
      "type": "string",
      "enum": ["relevance", "success_rate", "popularity", "newest"],
      "default": "relevance",
      "description": "Sort order for results."
    }
  },
  "required": ["query"]
}
```

**Output Structure:**

```json
{
  "query": "bluetooth not connecting after sleep on macOS",
  "total_results": 7,
  "results": [
    {
      "package_id": "jfx_macos_bt_sleep_reset_v1",
      "version": "1.3.2",
      "title": "macOS Bluetooth Sleep/Wake Reset",
      "description": "Resets the Bluetooth module and clears pairing cache to resolve post-sleep connection failures.",
      "tier": "community",
      "platform": "macos",
      "category": "network",
      "success_rate": 0.87,
      "risk_score": 8,
      "times_executed": 12400,
      "relevance_score": 0.95
    }
  ],
  "facets": {
    "platforms": { "macos": 5, "windows": 1, "linux": 1 },
    "tiers": { "vendor": 2, "community": 4, "experimental": 1 },
    "categories": { "network": 6, "hardware": 1 }
  }
}
```

---

### 6. `justfixit_get_system_health`

Get the current system health score and key metrics from the Repair Intelligence API.

A read-only health check tool that agents can call to obtain an aggregate health score plus optional metric drill-downs. Useful for proactive monitoring, post-fix verification, and surfacing service degradation before the user notices.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "metrics": {
      "type": "array",
      "items": {
        "type": "string",
        "description": "Metric name. Must match /^[a-zA-Z0-9._-]+$/ (max 100 chars). Up to 50 metrics per request."
      },
      "description": "Optional list of specific metric names to retrieve. Omit to get the default summary."
    }
  }
}
```

**Output Structure:**

```json
{
  "status": "healthy",
  "score": 0.97,
  "metrics": {
    "diagnose_p95_ms": 142,
    "search_p95_ms": 38,
    "execute_fix_success_rate": 0.91
  },
  "timestamp": "2026-05-28T20:42:00Z"
}
```

The tool routes to the Repair API's `/health` endpoint (root mount; not `/api/v1/health`). 401 responses surface as an authentication error. Network errors are retried with exponential backoff.

---

## Dependencies

| Dependency | Layer | Purpose | Required For |
|---|---|---|---|
| Repair Intelligence API | Layer 2 | Diagnostic routing, fix selection, learning | diagnose, get_fix, report_outcome |
| Fix Repository | Layer 3 | Package storage and retrieval | get_fix, search, execute_fix |
| Cloud KMS | Infrastructure | Signature verification for JFX packages | execute_fix |
| Firebase Auth | Infrastructure | User authentication and authorization | All tools |

## Tech Stack

| Component | Technology | Purpose |
|---|---|---|
| Runtime | Node.js 20+ | Server runtime |
| Language | TypeScript 5.x | Type safety |
| MCP SDK | @modelcontextprotocol/sdk | MCP protocol implementation |
| HTTP Framework | Express.js | REST fallback endpoints, health checks |
| Auth | Firebase Admin SDK | JWT verification, user management |
| Crypto | @google-cloud/kms | Package signature verification |
| Cache | better-sqlite3 | Local fix cache (local server mode) |
| Logging | pino | Structured logging |
| Testing | vitest | Unit and integration tests |

## Project Structure

```
mcp-server/
├── src/
│   ├── server.ts                  # MCP server entry point and tool registration
│   ├── tools/
│   │   ├── index.ts               # Tool registry — exports all tool definitions
│   │   ├── diagnose.ts            # justfixit_diagnose implementation
│   │   ├── get-fix.ts             # justfixit_get_fix implementation
│   │   ├── execute-fix.ts         # justfixit_execute_fix implementation
│   │   ├── report-outcome.ts      # justfixit_report_outcome implementation
│   │   ├── search.ts              # justfixit_search implementation
│   │   └── health.ts              # justfixit_get_system_health implementation
│   ├── auth/
│   │   └── firebase-auth.ts       # Firebase Auth middleware (JWT verification)
│   ├── crypto/
│   │   └── signature.ts           # Cloud KMS signature verification
│   ├── cache/
│   │   └── local-cache.ts         # SQLite-backed local fix cache
│   ├── clients/
│   │   ├── repair-intelligence.ts # HTTP client for Repair Intelligence API
│   │   └── fix-repository.ts      # HTTP client for Fix Repository
│   ├── types/
│   │   ├── system-state.ts        # SystemState, HardwareProfile, SoftwareEntry
│   │   ├── jfx-package.ts         # JFXPackage, FixStep, Signature
│   │   ├── diagnosis.ts           # DiagnosisResult, Problem, HealthScore
│   │   ├── execution.ts           # ExecutionResult, StepResult, Verification
│   │   └── mcp-schemas.ts         # Zod schemas for MCP tool inputs
│   └── config/
│       └── index.ts               # Environment config (API URLs, keys, feature flags)
├── tests/
│   ├── unit/
│   │   ├── diagnose.test.ts
│   │   ├── get-fix.test.ts
│   │   ├── execute-fix.test.ts
│   │   ├── report-outcome.test.ts
│   │   └── search.test.ts
│   ├── integration/
│   │   └── server.test.ts         # Full MCP server integration tests
│   └── mocks/
│       ├── repair-intelligence.ts  # Mock Repair Intelligence API responses
│       └── fix-repository.ts       # Mock Fix Repository responses
├── package.json
├── tsconfig.json
├── .env.example
├── README.md
└── INSTRUCTIONS.md
```

## Agent Configuration Examples

### Claude Desktop (claude_desktop_config.json)

```json
{
  "mcpServers": {
    "justfixit": {
      "url": "https://mcp.justfixit.ai/mcp",
      "headers": {
        "Authorization": "Bearer <justfixit-auth-token>"
      }
    }
  }
}
```

### Local Server (stdio transport)

```json
{
  "mcpServers": {
    "justfixit": {
      "command": "npx",
      "args": ["@justfixit/mcp-server"],
      "env": {
        "JUSTFIXIT_API_KEY": "<your-api-key>"
      }
    }
  }
}
```

## API endpoint safety (current implementation)

Set `JUSTFIXIT_API_URL` explicitly for an independently operated local API, for
example `http://127.0.0.1:8080`. Set `JUSTFIXIT_API_KEY` to that API's credential.
Configuration is read at startup; restart the MCP server after changing it.

An omitted API URL retains the existing `https://api.justfixit.ai` hosted default.
An explicitly empty, malformed or unsupported URL now fails startup instead of
silently switching to the hosted service. This is a compatibility change for
configurations that previously depended on that fallback. URL errors name the
setting without echoing the URL or embedded credentials.

The existing hostname allowlist remains in force: `api.justfixit.ai`,
`api.staging.justfixit.ai`, `api.dev.justfixit.ai`, `localhost`, `127.0.0.1` and
`0.0.0.0`. Remote endpoints require HTTPS; existing local endpoints permit HTTP
or HTTPS. Other protocols and embedded username/password information are rejected.
Prefer `127.0.0.1` for local development.

Custom company hostnames remain unsupported in this MCP build and now produce an
explicit configuration error. `JUSTFIXIT_MODE=local` still does not select a local
backend or disable external traffic. Independent host support, redirect policy,
community defaults and consistent endpoint handling across clients remain open in
OSS-CFG-02 (maintainers' tracker).

## Listener port configuration (current implementation)

`JUSTFIXIT_PORT` is read at startup by `loadConfig()`. If omitted, it defaults
to `3001`. An explicit value must contain decimal digits representing a port
from `1` through `65535`; surrounding whitespace and leading zeroes are accepted.
Blank values, `0`, signs, fractions, exponents, hex notation, suffixes and
out-of-range values cause a configuration error naming the setting and range.
The error does not echo the supplied value. This validation runs in both HTTP
and stdio entrypoints, so remove an unused invalid port setting for stdio too.
Restart the MCP server after changing its environment.

For a loopback lab listener, set:

```dotenv
JUSTFIXIT_HOST=127.0.0.1
JUSTFIXIT_PORT=8080
```

Backend origin and authentication still need their own configuration. Non-loopback
HTTP listeners still require TLS. Programmatic callers can continue supplying
`port: 0` directly to `startHttpServer()` for an OS-assigned local test port;
the environment setting does not use that convention. Broader API/bind/transport,
TLS and IPv6 configuration work remains open in
OSS-CFG-08 (maintainers' tracker).

## API Versioning

The MCP server follows semantic versioning. Tool schemas are versioned independently — the server negotiates schema versions during the MCP handshake. Breaking changes to tool input/output schemas require a major version bump and a deprecation period.

## Request retries (current implementation)

Set `JUSTFIXIT_MAX_RETRIES=0` to send each backend request once, without
retrying HTTP 429/5xx responses, network failures or timeouts. The value counts
additional attempts after the initial request: `2` permits up to three attempts.
The default is `3` retries (up to four attempts). Use a base-10 integer from
`0` through `10`; surrounding whitespace is accepted. `10` permits at most eleven
HTTP attempts. Missing values use the default without a warning. Blank, negative,
fractional, nonnumeric, unsafe-integer or values above `10` fall back to `3` and
emit one sanitized warning per configuration load (variable name and default,
never the supplied value). The retry utility also rejects invalid or above-cap
programmatic `maxRetries` options with a `TypeError` before fetching; omitting
that option uses the default. Operators cannot raise this hard ceiling via env.

`JUSTFIXIT_REQUEST_TIMEOUT_MS` is the timeout **per attempt**, default 30000 ms.
`JUSTFIXIT_RETRY_BASE_DELAY_MS` is the base backoff delay, default 1000 ms;
backoff grows exponentially and includes jitter. Both settings require positive
values, so `0` retains their defaults. Read these settings at process startup
and restart the MCP server after changing its environment.

These limits govern the MCP server's individual backend HTTP requests. They do
not bound the downstream provider retries, consensus fan-out, total job time,
tokens or AI charges. Those broader workload limits remain tracked in
OSS-CFG-07 (maintainers' tracker).
Disabling retries also does not prevent a failed request from having already
triggered billable work on the backend.

## Rate Limits

| Tier | diagnose | get_fix | execute_fix | report_outcome | search |
|---|---|---|---|---|---|
| Free | 10/hour | 20/hour | 5/hour | unlimited | 30/hour |
| Pro | 100/hour | 200/hour | 50/hour | unlimited | 300/hour |
| Enterprise | custom | custom | custom | unlimited | custom |
