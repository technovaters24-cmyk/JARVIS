# Modular Agent Framework Architecture

**Implemented Foundation:** `src/main/services/agents/{types.ts,loopGuard.ts,toolRegistry.ts,baseAgent.ts,index.ts}`  
**Inspiration:** OpenJarvis `BaseAgent`, `ToolUsingAgent`, `LoopGuard`, `ToolExecutor` (`CapabilityPolicy` + `ApprovalStore`)

---

## 1. Security-First Separation

Unlike OpenJarvis's default configuration (where `capabilities.enabled = false` and `RLMRepl`/`ShellExecTool` can run arbitrary code if enabled), J.A.R.V.I.S. enforces **strict fail-closed separation between AI reasoning and OS actions**:

1. **AI reasoning cannot execute OS actions directly**: Models may only propose structured tool calls (`ToolCallRequest`).
2. **Explicit Allowlist (`AllowlistToolRegistry`)**: Only pre-registered tools exist. Attempting to call or register any tool in `FORBIDDEN_TOOL_NAMES` (`shell_exec`, `powershell.run`, `cmd.run`, `fs.delete`, `fs.write_arbitrary`, `code_interpreter`, `python.exec`, `repl`, `rlm`, `system.install_software`, `system.change_security_settings`, `system.shutdown`, `system.restart`, `credentials.read`) fails unconditionally.
3. **Deterministic Risk Tiering (`classifyToolRiskDeterministically`)**: Risk tiers (`allowlisted_safe`, `requires_approval`, `forbidden`) are assigned in Electron main TypeScript code—never by LLM JSON output.
4. **Loop Protection (`LoopGuard`)**: SHA-256 argument hashing blocks repeated identical calls (`maxIdenticalCalls = 3`), enforces step caps (`maxSteps = 10`), and detects `A-B-A-B` ping-pong cycles.
5. **Sanitized Trace Recording (`InMemoryTraceRecorder`)**: Records execution state transitions (`planning`, `executing_tool`, `awaiting_approval`, `completed`, `failed`) while redacting any accidental credential patterns via `redactSensitiveText()`.

---

## 2. Execution Flow

```mermaid
flowchart LR
    Task["AgentTask\n(goal + plannedCalls)"] --> Runner["ModularAgentRunner.run()"]
    Runner --> Guard["LoopGuard.checkAndRecord()\n(maxSteps, SHA-256 dupes, A-B-A-B)"]
    Guard -->|Blocked| Fail["finalState: failed\n(Recorded in Trace)"]
    Guard -->|Allowed| Gate["ActionPolicyGate.evaluateAndExecute()"]
    Gate --> Deny{"In FORBIDDEN_TOOL_NAMES\nor missing from Allowlist?"}
    Deny -->|Yes| Fail
    Deny -->|No| Tier{"Deterministic Risk Tier"}
    Tier -->|allowlisted_safe| Exec["Execute Read-Only Tool"]
    Tier -->|requires_approval| Approve{"Explicit approvalHandler\nreturns true?"}
    Approve -->|No| Fail
    Approve -->|Yes| Exec
    Exec --> Trace["InMemoryTraceRecorder\n(Secret-redacted Trace)"]
```

---

## 3. Implemented vs. Designed

| Feature | Mission 05 Status | Notes |
|---|---|---|
| `IAgent`, `IToolRegistry`, `IActionPolicyGate`, `ITraceRecorder` interfaces | **Implemented** | Strict TypeScript contracts in `src/main/services/agents/types.ts` |
| `LoopGuard`, `AllowlistToolRegistry`, `ActionPolicyGate`, `ModularAgentRunner` | **Implemented & Unit Tested** | Verified against forbidden tools, denied approval, approved actions, and loop cycles |
| Interactive Electron HUD Confirmation Modal (`jarvis:action:confirm`) | **Designed Only** | To be wired to `BrowserWindow` UI when concrete desktop automation tools are introduced in Mission 06 |
| SQLite Trace Store (`traces.db`) | **Designed Only** | `InMemoryTraceRecorder` runs cleanly now without native addon builds |
