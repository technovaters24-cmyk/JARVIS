# Feature Priority Matrix & Roadmap

This matrix evaluates OpenJarvis capabilities against J.A.R.V.I.S. Desktop's architecture, security invariants, and the Dell 14 Plus DB14250 hardware envelope (Core Ultra 7 256V, 16 GB RAM, Intel Arc 140V, Windows 11).

---

## 1. Comprehensive Feature Evaluation Table

| # | Feature | OpenJarvis Implementation | Benefit to J.A.R.V.I.S. | Implementation Complexity | Security Risk | Hardware Impact (16 GB Win11) | Priority | Horizon |
|---|---|---|---|---|---|---|---|---|
| 1 | **Modular Agent Architecture** | `BaseAgent`, `ToolUsingAgent`, `OrchestratorAgent`, `LoopGuard`, `before_tool_call` (`agents/`) | Structured multi-turn tool loop, loop prevention, and fail-closed governance without spaghetti code in `ChatService` | **Medium** (TypeScript port of loop + `LoopGuard` in main process) | **Low** (if tools are allowlisted & no CodeAct/REPL) | **Negligible** (<5 MB RAM) | **P0 — Critical** | **Immediate** |
| 2 | **Tool Registry & Governance** | `BaseTool`, `ToolSpec`, `ToolExecutor`, `DEFAULT_TOOL_CAPABILITIES`, `ApprovalStore` (`tools/`) | Enables safe desktop automation (`trusted` allowlist + user approval modal for sensitive ops) | **Medium** (Main-process `ToolRegistry` + `ActionPolicyService` + IPC modal) | **Medium** (Managed via deterministic tiers + main-process validation) | **Negligible** | **P0 — Critical** | **Immediate** |
| 3 | **Voice Pipeline (STT + Dual-Mode TTS + Wake Word)** | `FasterWhisperBackend`, `KokoroTTSBackend` (`bm_george`), `voice_io.py`, `_voice_chat.py` (NOTE: wake-word & neural VAD missing in OpenJarvis) | Delivers J.A.R.V.I.S.'s flagship Voice Intelligence: `"Hey J.A.R.V.I.S."`, British & natural voices, pipelined playback | **High** (Needs wake-word spotter + Silero VAD + STT/TTS bridge + UI state sync) | **Low–Medium** (Mic privacy toggle, clear `LISTENING` indicator, no silent audio upload) | **Moderate** (~400 MB–1.2 GB RAM; 2–6% idle CPU for wake-word) | **P0 — Critical** | **Immediate (Phased)** |
| 4 | **Persistent Memory (Facts + SQLite FTS5 + Persona)** | `SystemPromptBuilder` (`SOUL.md`/`MEMORY.md`/`USER.md`), `MemoryService` (`FactExtractor` + `TRUST_UNTRUSTED` quarantine), `SQLiteMemory` | Replaces 50-message JSON truncation with durable user memory, prompt-cache-stable persona, and poisoning defense | **Medium** (SQLite + FTS5 + async `FactExtractor` using Gemini/Groq/local) | **Medium** (Mitigated by injection scan + `quarantined` trust tier) | **Low** (<50 MB RAM; ~50 MB disk) | **P1 — High** | **Immediate / Near-Term** |
| 5 | **Conversation Traces & Telemetry** | `EventBus`, `TraceCollector`, `TraceStore` (`traces.db`), `TraceAnalyzer` | Full visibility into latency, token usage, failover rates, and tool execution per turn | **Low** (SQLite `traces` + `trace_steps` + EventBus in main process) | **Low** (Ensure API keys/PII are redacted before trace persistence) | **Negligible** (<20 MB RAM) | **P1 — High** | **Immediate** |
| 6 | **Local Model Inference (Ollama / llama.cpp)** | `OllamaEngine`, `LlamaCppEngine`, `MultiEngine` (`engine/`) | Offline resilience, zero API cost for simple queries, private local mode | **Medium** (Add `LocalOllamaProvider` to `AIProviderManager` or via sidecar; separate Python 3.13 venv if sidecar) | **Low** (Loopback only; never leak `local_only` prompts to cloud) | **High** (~2.0–4.5 GB RAM for `qwen3.5:2b` / `4b` on CPU) | **P1 — High** | **Near-Term** |
| 7 | **Intelligent Model Routing** | `HeuristicRouter` (`complexity.py`), `LearnedRouterPolicy` (`learning/routing/`) | Routes fast/simple voice turns to Groq or local 2B/4B and complex tasks to Gemini | **Low–Medium** (Port complexity heuristics first; add trace-driven routing later) | **Low** (Enforce user privacy mode before routing to cloud) | **Negligible** (Reduces cloud latency/cost) | **P2 — Medium** | **Near-Term** |
| 8 | **Local Knowledge Retrieval (RAG)** | `chunking.py`, `ingest.py`, `SQLiteMemory`, `HybridMemory` (RRF), `FAISSMemory` | Lets J.A.R.V.I.S. answer questions over user-selected local docs/notes | **Medium** (Phase 1: SQLite FTS5; Phase 2: hybrid embeddings via `sqlite-vec` / Ollama) | **Medium** (Strictly restrict indexing to user-selected folders; apply `is_sensitive_file` blocklist) | **Low–Moderate** (~20 MB for FTS5; +200–400 MB if local embedder loaded) | **P2 — Medium** | **Medium-Term** |
| 9 | **Task Evaluation & Regression Gates** | `evals/` framework + `BenchmarkGate` | Prevents prompt/model regressions across updates using golden J.A.R.V.I.S. test cases | **Low–Medium** (Automated Vitest/Node eval harness for prompts, JSON tool calls, safety) | **Low** (Dev/CI only) | **None at runtime** | **P2 — Medium** | **Near-Term (Dev)** |
| 10 | **Background / Proactive Agents** | `OperativeAgent`, `ProactiveAgent`, `AgentScheduler` | Scheduled morning briefings, system health watches, reminders | **High** (Needs scheduler, state store, OS notifications, strict approval queue) | **High** (Autonomous actions without user watching require strict deterministic tiering) | **Low–Moderate** (Wakes CPU/model periodically) | **P3 — Long-Term** | **Long-Term** |
| 11 | **Prompt / Weight Learning (DSPy, ACE, LoRA, SpecSearch)** | `LearningOrchestrator`, `LoRATrainer`, `SpecSearchOrchestrator` | Automated prompt tuning or custom local model adaptation | **High** | **Medium–High** (Autonomous prompt/config self-modification risk) | **Very High / Unviable** (CPU LoRA impractical on 16 GB laptop) | **P4 — Defer / Skip** | **Long-Term (Offline/Cloud Only)** |

---

## 2. Immediate vs. Long-Term Separation

### Immediate Improvements (Next 2–3 Missions — High Impact, Low/Medium Risk)
1. **Electron Main-Process Upgrades (No Python Sidecar Required Yet)**:
   - Add **streaming** (`streamResponse`) to `GeminiProvider` and `GroqProvider` via typed IPC events.
   - Add **SQLite storage** (`traces` + `conversations` + `facts` with provenance/quarantine + `documents_fts`) and `SystemPromptBuilder` (`SOUL.md` / `USER.md` frozen-prefix caching).
   - Add a **Main-Process Tool Registry + `LoopGuard` + `ActionPolicyService`** (deterministic allowlist + HUD approval modal for sensitive operations).
2. **Voice Intelligence Foundation (Mission 05 Target)**:
   - Implement modular pipeline: **Wake-word spotter (`"Hey J.A.R.V.I.S."`)** + **Silero VAD** + **STT (Groq Whisper API for instant start + Faster-Whisper local option)** + **Dual-Mode TTS (`Kokoro` ONNX/sidecar with `bm_george` British mode & natural conversational voice + cloud fallback)** + **sentence-chunked playback** synchronized with `ArcReactorCore` (`idle`/`listening`/`processing`/`speaking`).
3. **Local Inference Option**:
   - Add an `OllamaProvider` (`127.0.0.1:11434`) to `AIProviderManager` supporting `qwen3.5:2b` / `qwen3.5:4b` plus complexity-based routing (`HeuristicRouter` rules).

### Long-Term Ideas (Later Missions — High Complexity or Heavy Hardware Cost)
1. **Supervised OpenJarvis Python 3.13 Sidecar** (if full OpenJarvis ecosystem features like `HybridMemory` RRF, MCP server orchestration, or `AgentScheduler` are desired without reimplementing in TypeScript).
2. **Proactive Scheduled Briefings** (`MorningDigest` pattern with Windows toast notifications and deterministic `ApprovalStore`).
3. **Trace-Driven Routing (`LearnedRouterPolicy`)** once sufficient rated interaction traces accumulate.
4. **Skip Entirely on This Hardware**: On-device PyTorch LoRA/GRPO fine-tuning, in-process Python REPL agents (`RLMAgent`), and autonomous frontier-teacher `SpecSearchOrchestrator`.
