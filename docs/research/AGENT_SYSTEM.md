# OpenJarvis Agent Architecture

**Inspected Files:**
- `src/openjarvis/agents/_stubs.py`, `simple.py`, `orchestrator.py`, `native_react.py`, `native_openhands.py`, `rlm.py`, `rlm_repl.py`, `operative.py`, `monitor_operative.py`, `proactive_agent.py`, `loop_guard.py`, `manager.py`, `executor.py`, `scheduler.py`
- `src/openjarvis/system/orchestrator.py`

---

## 1. Base Abstractions & Registry (`agents/_stubs.py`, `core/registry.py`)

- **`AgentRegistry`**: Decorator-registered map (`@AgentRegistry.register("name")`) storing `Type[BaseAgent]`.
- **`BaseAgent(ABC)`** (`agents/_stubs.py:44`):
  - Attributes: `agent_id`, `accepts_tools = False`, `supports_managed_tool_fallback = False`, `required_capabilities = ()`, `uses_direct_operations = False`.
  - Concrete helpers:
    - `_build_messages()`: Integrates `SystemPromptBuilder` (if provided) and **folds all `Role.SYSTEM` messages into one leading system message** (preventing chat-template errors on Qwen/Ollama models).
    - `_generate()`: Forwards allowlisted `_engine_options` (`num_ctx`, `num_gpu`) and emits `INFERENCE_START` / `INFERENCE_END` if the engine is not already instrumented.
    - `_check_continuation()`: Automatically re-prompts up to `max_continuations=2` times if `finish_reason == "length"`.
    - `_strip_think_tags()`: Removes `<think>...</think>` blocks and bare leading `... </think>` reasoning text.
    - `_apply_persona()`: Appends `SOUL.md`/`MEMORY.md`/`USER.md` and time context to agents that build specialized system prompts (`OperativeAgent`, `MonitorOperativeAgent`).
- **`ToolUsingAgent(BaseAgent)`** (`agents/_stubs.py:404`):
  - Sets `accepts_tools = True`.
  - Initializes `ToolExecutor` and `LoopGuard`.
  - On `_emit_turn_start()`, resets `LoopGuard` and calls `executor.begin_session([input])` (refined in `_build_messages()` with full conversation history) so taint state never leaks across unrelated requests on long-lived servers.

---

## 2. Built-In Agent Implementations

| Registry Key | Class & File | Execution Pattern & Mechanics | Key Limitations / Risks |
|---|---|---|---|
| `simple` | `SimpleAgent` (`simple.py`) | Single-turn `query -> _generate -> AgentResult(turns=1)`. No tools. | Default CLI agent (`AgentConfig.default_agent = "simple"`). Safe, minimal overhead. |
| `orchestrator` | `OrchestratorAgent` (`orchestrator.py`) | Dual-mode multi-turn loop (`max_turns=10`): (1) `function_calling` using OpenAI tool schemas, supporting `ThreadPoolExecutor` parallel tool calls and `before_tool_call` governance hook; (2) `structured` (`THOUGHT:/TOOL:/INPUT:/FINAL_ANSWER:`) with fenced-code masking (`_protocol_marker_view`) for SFT/GRPO compatibility. | In `structured` mode, falls back to treating unstructured output as final answer; parallel tools require governance callback evaluation sequentially before thread dispatch. |
| `native_react` | `NativeReActAgent` (`native_react.py`) | Classic Thought -> Action -> Observation text loop, plus strict JSON envelope parsing (`_parse_json_response` rejecting duplicate keys and `NaN`/`Infinity`). Includes prompt instructions distinguishing `skill_*` procedural playbooks from computed tools. | Text parsing can still fail on weak local models (returns `response_parse_error` in metadata rather than executing partial calls). |
| `native_openhands` | `NativeOpenHandsAgent` (`native_openhands.py`) | CodeAct-style loop (`_default_max_turns=3`): supports native `tool_calls`, ```python block extraction dispatched to `code_interpreter`, and 3 fallback text/XML/JSON tool formats. Also pre-fetches URLs in user input (`_expand_urls`) and skips the tool loop to summarize directly. | `_expand_urls()` can bypass tool-loop reasoning if the user only mentions a URL in passing; text/XML fallback parser is complex and tuned to quirks of small local models (GLM/Qwen). |
| `rlm` | `RLMAgent` + `RLMRepl` (`rlm.py`, `rlm_repl.py`) | Recursive Language Model: stores large input as Python variable `context` in a persistent REPL with `llm_query()`, `llm_batch()`, `tool_call()`, `read_file()`, `FINAL()`, and `FINAL_VAR()`. Enforces `required_capabilities = ("code:execute",)`. | **High security risk**: `RLMRepl` executes `exec(code, self._namespace)` **in-process** with only a substring blocklist (`_BLOCKED_PATTERNS`) and leaves `__builtins__` intact. |
| `operative` | `OperativeAgent` (`operative.py`) | Scheduled tick agent: loads prior `SessionStore` turns and `operator:<id>:state` from `MemoryBackend`, runs function-calling loop (`_default_max_turns=20`), auto-persists state if the model didn't call `memory_store`. | Requires `operator_id`, `session_store`, and `memory_backend` to unlock persistence. |
| `monitor_operative` | `MonitorOperativeAgent` (`monitor_operative.py`) | Long-horizon benchmark/monitor agent parameterized by 4 strategy axes: `memory_extraction`, `observation_compression`, `retrieval_strategy`, `task_decomposition`. | Complex prompt and multi-axis surface mainly oriented toward research benchmarks (`DeepPlanning`, `PaperArena`). |
| `proactive` | `ProactiveAgent` (`proactive_agent.py`) | Daily cron agent (5 AM default): collects digest data, asks LLM for <=8 JSON actions classified into `trivial`/`low`/`medium`/`high` tiers + `permission_key`, auto-approves `trivial` or remembered `always_approve`, queues others in `ApprovalStore` (`approvals.db`), and executes approved actions. | Relies on LLM accurately copying `doc_id` and choosing safe `tier` classifications—though `ApprovalStore` + `execute_pending_actions` gates execution. |
| `openhands`, `claude_code` | `OpenHandsAgent`, `ClaudeCodeAgent` | Wraps external `openhands-sdk` or Node.js `@anthropic-ai/claude-agent-sdk` (`claude_code_runner/index.mjs`). | External runtime/Node subprocess dependencies and separate permission surfaces. |

---

## 3. Execution Lifecycle & Safety Mechanisms

See [agent-execution-flow.mmd](../diagrams/agent-execution-flow.mmd) for the full sequence diagram.

1. **Pre-Run Wiring (`system/orchestrator.py`)**: `QueryOrchestrator._run_agent()` instantiates the agent, calls `wire_agent_security()` to ensure `EventBus`, `CapabilityPolicy`, `RateLimiter`, and `agent_id` are synchronized onto both the agent and its `ToolExecutor`, and optionally wraps `agent.run()` inside `TraceCollector`.
2. **Loop Guard (`agents/loop_guard.py`)**:
   - **Identical Call Blocking**: SHA-256 of `(tool_name, arguments)` blocked after `max_identical_calls` (`3`).
   - **Polling Budget**: Caps per-tool calls (`poll_tool_budget=5`).
   - **Ping-Pong Detection**: Detects period-2 (`A-B-A-B`) and period-3 (`A-B-C-A-B-C`) tool cycles in a sliding window (`ping_pong_window=6`).
   - **Warn-Before-Block**: On the first cycle, returns `warned=True, blocked=False` so the model can self-correct; blocks on recurrence.
   - **4-Stage Context Compression (`compress_context`)**: When messages exceed `max_context_messages=100`: (1) truncate old tool outputs -> (2) sliding window keeping system + recent -> (3) drop middle tool pairs -> (4) extreme truncation to system + last 2 exchanges.
   - Has both a Rust implementation (`openjarvis_rust.LoopGuard`) and a pure-Python fallback.
3. **Governance Hook (`OrchestratorAgent._check_tool_allowed`)**: Fail-closed `before_tool_call(tool_name, tool_args) -> bool` where **only literal `True`** permits execution (truthy strings, exceptions, or invalid JSON deny cleanly).
4. **Persistent Managed Agents (`agents/manager.py`, `executor.py`, `scheduler.py`)**: `AgentManager` persists managed agents, tasks, checkpoints, queued/interrupt messages, and token/cost budgets in SQLite (`agents.db` in WAL mode), including a 600-second `_STALE_TICK_SECONDS` zombie-lock recovery mechanism.

---

## 4. Which Agent Concepts Should J.A.R.V.I.S. Desktop Adopt (Safely)?

1. **Bounded Multi-Turn Tool Loop (`OrchestratorAgent` pattern) — YES**: Adopt `OrchestratorAgent`'s function-calling loop with **fail-closed `before_tool_call` governance** in the Electron main process, strictly backed by an explicit allowlist of safe tools (`get_telemetry`, `run_diagnostics`, `search_memory`, etc.) and a human-in-the-loop approval prompt for sensitive actions.
2. **LoopGuard (`LoopGuard`) — YES**: Port the identical-call hash check, ping-pong detector, and 4-stage context compression directly into TypeScript inside J.A.R.V.I.S.'s `ChatService` / agent runner to prevent runaway token burn and infinite tool loops.
3. **System Message Folding (`BaseAgent._build_messages`) — YES**: Fold persona, memory context, and host telemetry into a single leading system prompt for compatibility with local Ollama/Qwen models.
4. **Tiered Approval Queue (`ApprovalStore` pattern) — YES (Modified)**: Adopt the `trivial / low / medium / high` risk-tier classification and SQLite approval queue for future desktop automations, **but** assign tiers deterministically in Electron main-process policy code rather than trusting the LLM to self-assign `tier`.
5. **CodeAct / In-Process Python REPL (`RLMAgent`, `NativeOpenHandsAgent`) — DO NOT ADOPT**: Generating and running arbitrary Python code on the user's Windows host without OS-level container/VM isolation introduces severe security risk and contradicts J.A.R.V.I.S.'s security model.
