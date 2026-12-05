# OpenJarvis Architecture Deep Dive

**Upstream Commit SHA:** `bffb8bbc1cfc7496887df7485c36c2f089e22411`

---

## 1. Architectural Philosophy & Composition Model

OpenJarvis is structured around **five architectural primitives** composed at runtime by `SystemBuilder` (`src/openjarvis/system/builder.py`) into a single `JarvisSystem` dataclass (`src/openjarvis/system/core.py`). Queries enter through `QueryOrchestrator` (`src/openjarvis/system/orchestrator.py`), the `Jarvis` SDK (`src/openjarvis/sdk.py`), the CLI (`src/openjarvis/cli/`), or the FastAPI server (`src/openjarvis/server/app.py`).

Every extensible subsystem follows two consistent patterns:
1. **ABC + Dataclass Contracts (`*_stubs.py` / `core/types.py`)**: Abstract interfaces define minimal runtime contracts (`InferenceEngine`, `BaseAgent`, `BaseTool`, `MemoryBackend`, `SpeechBackend`, `TTSBackend`, `RouterPolicy`).
2. **Isolated Decorator Registries (`core/registry.py`)**: `RegistryBase[T]` stores entries in class-specific attributes (`_registry_entries_<ClassName>`), preventing leakage between `EngineRegistry`, `AgentRegistry`, `ToolRegistry`, `MemoryRegistry`, `FactStoreRegistry`, `RouterPolicyRegistry`, `SpeechRegistry`, `TTSRegistry`, `ModelRegistry`, `SkillRegistry`, and others.

See also: [openjarvis-architecture.mmd](../diagrams/openjarvis-architecture.mmd)

```mermaid
flowchart TD
    User["User / CLI / SDK / HTTP API / Channel"] --> System["JarvisSystem & QueryOrchestrator\n(system/core.py, system/orchestrator.py)"]

    subgraph P1 ["Primitive 1: Intelligence"]
        Catalog["BUILTIN_MODELS & ModelRegistry\n(intelligence/model_catalog.py)"]
        IConfig["IntelligenceConfig & HardwareInfo\n(core/config.py)"]
    end

    subgraph P2 ["Primitive 2: Engine"]
        EngineABC["InferenceEngine ABC & EngineRegistry\n(engine/_stubs.py, engine/_discovery.py)"]
        LocalEng["Local Backends\nOllamaEngine, OpenAICompatEngine, GemmaCpp, AFM"]
        CloudEng["Cloud Backends\nCloudEngine, LiteLLM"]
        MultiEng["MultiEngine & GuardrailsEngine & InstrumentedEngine"]
    end

    subgraph P3 ["Primitive 3: Agentic Logic"]
        AgentABC["BaseAgent & ToolUsingAgent & AgentRegistry\n(agents/_stubs.py)"]
        Agents["SimpleAgent, OrchestratorAgent, NativeReActAgent,\nNativeOpenHandsAgent, RLMAgent, OperativeAgent, MonitorOperativeAgent"]
        LoopGuard["LoopGuard (Python / openjarvis_rust)\n(agents/loop_guard.py)"]
    end

    subgraph P4 ["Primitive 4: Tools & Memory"]
        Tools["BaseTool & ToolExecutor & MCPServer\n(tools/_stubs.py, mcp/server.py)"]
        Persona["SystemPromptBuilder\n(SOUL.md, MEMORY.md, USER.md)"]
        FactMem["MemoryService -> FactExtractor -> LocalFactStore"]
        DocMem["MemoryBackend (SQLite/Rust FTS5, FAISS, BM25, ColBERT, Hybrid, KG)"]
    end

    subgraph P5 ["Primitive 5: Learning & Traces"]
        Bus["EventBus (core/events.py)"]
        Traces["TraceCollector -> TraceStore (traces.db) & TraceAnalyzer"]
        Telemetry["TelemetryStore (telemetry.db) & EnergyMonitor"]
        Router["HeuristicRouter / LearnedRouterPolicy"]
        LearnOrch["LearningOrchestrator & SpecSearchOrchestrator"]
    end

    System --> P1
    System --> P3
    P3 --> P2
    P3 --> P4
    System --> Router
    P2 --> Bus
    P3 --> Bus
    P4 --> Bus
    Bus --> Traces
    Bus --> Telemetry
    Bus --> FactMem
    Traces --> LearnOrch
    Traces --> Router
    LearnOrch --> P3
    LearnOrch --> Router
```

---

## 2. The Five Architectural Primitives

### Primitive 1: Intelligence (`src/openjarvis/intelligence/`, `src/openjarvis/core/config.py`)
- **What it does**: Defines model identity, capabilities, quantization metadata, context lengths, hardware requirements, and generation defaults.
- **Key files & symbols**:
  - `src/openjarvis/core/types.py`: `ModelSpec`, `Quantization`, `RoutingContext`.
  - `src/openjarvis/intelligence/model_catalog.py`: `BUILTIN_MODELS`, `merge_discovered_models()`.
  - `src/openjarvis/core/config.py`: `IntelligenceConfig`, `HardwareInfo`, `detect_hardware()`, `recommend_engine()`, `recommend_model()`.
- **How it works**: Static `ModelSpec` records are registered into `ModelRegistry`. At runtime, `discover_models()` queries live engines and merges discovered model IDs. Note that dynamic query routing has been factored out of `intelligence/` into `learning/routing/` (`intelligence/_stubs.py` and `intelligence/router.py` were removed or shimmed—`docs/architecture/overview.md` notes routing moved to Learning).

### Primitive 2: Engine (`src/openjarvis/engine/`)
- **What it does**: Abstracts local and cloud LLM inference behind a uniform sync/async interface (`generate`, `stream`, `stream_full`, `list_models`, `health`, `can_serve`).
- **Key files & symbols**:
  - `src/openjarvis/engine/_stubs.py` / `_base.py`: `InferenceEngine`, `StreamChunk`, `ResponseFormat`.
  - `src/openjarvis/engine/_discovery.py`: `discover_engines()`, `get_engine()`.
  - Concrete backends: `OllamaEngine`, `CloudEngine`, `MultiEngine`, `LiteLLMEngine`, `GemmaCppEngine`, `AfmEngine`, `NIMEngine`, and data-driven `_OpenAICompatibleEngine` subclasses (`VLLMEngine`, `LlamaCppEngine`, `LMStudioEngine`, `SGLangEngine`, `MLXEngine`, `ExoEngine`, `NexaEngine`, `UzuEngine`, `AppleFmEngine`, `LemonadeEngine`).
- **Wrappers**: `SystemBuilder._build()` wraps the resolved `InferenceEngine` in `GuardrailsEngine` (input/output PII + secret scanning) and `InstrumentedEngine` (latency, TTFT, ITL, token counts, GPU/energy metrics).

### Primitive 3: Agentic Logic (`src/openjarvis/agents/`)
- **What it does**: Orchestrates single-turn responses, multi-turn tool-calling loops, ReAct reasoning, CodeAct Python execution, recursive REPL decomposition, and persistent scheduled operations.
- **Key files & symbols**:
  - `src/openjarvis/agents/_stubs.py`: `BaseAgent`, `ToolUsingAgent`, `AgentContext`, `AgentResult`.
  - `src/openjarvis/agents/loop_guard.py`: `LoopGuard` (identical-call hash blocking, ping-pong detection, polling budgets, 4-stage context compression).
  - `src/openjarvis/agents/manager.py`, `executor.py`, `scheduler.py`: SQLite-backed persistent agent lifecycle (`agents.db`).

### Primitive 4: Tools & Memory (`src/openjarvis/tools/`, `src/openjarvis/memory/`, `src/openjarvis/prompt/`)
- **What it does**: Provides external capabilities (`BaseTool` + `ToolExecutor` + `MCPServer`/`MCPClient` + `SkillManager`) alongside three complementary persistence mechanisms:
  1. **Persona files (`SystemPromptBuilder`)**: `SOUL.md`, `MEMORY.md`, `USER.md`.
  2. **Automatic durable facts (`MemoryService`)**: Background LLM extraction from `CHAT_EXCHANGE_COMPLETED` into `memory_facts.jsonl` with injection quarantine.
  3. **Document/knowledge retrieval (`tools/storage/`)**: `MemoryBackend` implementations (`SQLiteMemory` via Rust FTS5, `FAISSMemory`, `BM25Memory`, `ColBERTMemory`, `HybridMemory`, `KnowledgeGraphMemory`) and `inject_context()`.

### Primitive 5: Learning & Traces (`src/openjarvis/traces/`, `src/openjarvis/learning/`)
- **What it does**: Closes the feedback loop from runtime execution back to routing, prompts, skills, agent configs, and optional model weights.
- **Key files & symbols**:
  - `src/openjarvis/traces/collector.py`: `TraceCollector` subscribes to `EventBus` events (`INFERENCE_*`, `TOOL_CALL_*`, `MEMORY_RETRIEVE`) and builds `Trace` / `TraceStep` records stored in `TraceStore` (`traces.db`).
  - `src/openjarvis/learning/routing/`: `HeuristicRouter`, `LearnedRouterPolicy`.
  - `src/openjarvis/learning/learning_orchestrator.py`: `LearningOrchestrator` (mines traces via `TrainingDataMiner`, evolves configs via `AgentConfigEvolver`, optionally runs `LoRATrainer`, gates on `eval_fn`).
  - `src/openjarvis/learning/spec_search/`: `SpecSearchOrchestrator` (teacher-driven diagnose -> plan -> execute -> `BenchmarkGate` loop).

---

## 3. End-to-End Interaction During a Typical User Request

1. **Configuration & Hardware Boot (`core/config.py`, `system/builder.py`)**: `load_config()` probes CPU/RAM/GPU (`detect_hardware()`), selects defaults, and overlays `~/.openjarvis/config.toml` (resolved via `core/paths.py:get_config_dir()`).
2. **System Wiring (`SystemBuilder._build()`)**:
   - Resolves `InferenceEngine` via `get_engine()`.
   - Wraps engine in `GuardrailsEngine` (`security.setup_security`) and `InstrumentedEngine` (`telemetry`).
   - Instantiates `MemoryBackend`, `MCPServer` internal tools + external `MCPClient` tools, `SkillManager`, `ToolExecutor`, `TraceStore`, `SpeechBackend`, and optional `AgentManager`/`AgentScheduler`.
3. **Query Entry (`QueryOrchestrator.ask()`)**:
   - If `agent.context_from_memory` is true, loads trusted facts (`load_configured_facts`) and queries `memory_backend` (`inject_context`), merging results into a single leading `Role.SYSTEM` message.
   - Checks `_detect_agent_intent()` (currently only matches morning-digest phrasing) and resolves the target `BaseAgent` via `AgentRegistry`.
4. **Execution & Event Emission (`agents/`, `tools/`, `engine/`)**:
   - If `trace_store` is active, `TraceCollector` wraps `agent.run()`, subscribing to `EventBus`.
   - `ToolUsingAgent._emit_turn_start()` resets `LoopGuard` and seeds `ToolExecutor` session taint (`begin_session`).
   - Inside the loop, `BaseAgent._generate()` calls the wrapped `InferenceEngine`; `InstrumentedEngine` emits `INFERENCE_START`, `INFERENCE_END`, and `TELEMETRY_RECORD` (persisted by `TelemetryStore` to `telemetry.db`).
   - Any `ToolCall` flows through `ToolExecutor.execute()` (rate limit -> `BoundaryGuard` -> `CapabilityPolicy` -> `TaintSet` -> confirmation -> `_BoundedToolRunner` -> `auto_detect_taint` -> `InjectionScanner`), emitting `TOOL_CALL_START` / `TOOL_CALL_END`.
5. **Post-Turn Persistence**:
   - `TraceCollector` appends `StepType.RESPOND`, writes the `Trace` to `traces.db`, and emits `TRACE_COMPLETE`.
   - In `serve` / `chat` lifecycles, `publish_completed_exchange()` emits `CHAT_EXCHANGE_COMPLETED`, triggering `MemoryService` in its daemon thread to scan and extract durable facts asynchronously.

---

## 4. Configuration, Extensibility, and Desktop Architecture

- **Configuration (`core/config.py`)**: All settings live in typed `@dataclass` trees (`JarvisConfig`) mapped to `~/.openjarvis/config.toml`. Security presets (`personal`, `shared`, `server`) expand via `apply_security_profile()`.
- **Dual Python + Rust Core (`rust/`, `_rust_bridge.py`)**: OpenJarvis maintains a parallel Rust workspace (`openjarvis-core`, `openjarvis-engine`, `openjarvis-agents`, `openjarvis-security`, `openjarvis-tools`, `openjarvis-traces`, `openjarvis-telemetry`, `openjarvis-learning`, `openjarvis-python`). Some Python classes have pure-Python fallbacks (`LoopGuard`, `CapabilityPolicy`, `InjectionScanner`), while **`SQLiteMemory` has no Python fallback** (`MemoryBackendUnavailable` if `openjarvis_rust` is absent).
- **Desktop Architecture (`frontend/`, `frontend/src-tauri/`)**: OpenJarvis Desktop uses **Tauri 2 (Rust)** + **React/Vite** (`frontend/src-tauri/src/lib.rs`, `tauri.conf.json`). On launch, Rust checks/installs `uv sync --extra desktop ... --group desktop-native`, optionally starts bundled/local `ollama serve`, pulls a RAM-sized model (`qwen3.5:4b` on 16 GB), and spawns `uv run jarvis serve --port 8000` as a supervised localhost FastAPI backend.

---

## 5. Key Architectural Takeaways for J.A.R.V.I.S. Desktop

1. **EventBus Decoupling**: Adopting an internal pub/sub bus in Electron's main process cleanly decouples chat inference from trace logging, telemetry, and background memory extraction.
2. **Engine Decorator Pattern**: Wrapping providers with cross-cutting concerns (guardrails, telemetry instrumentation) avoids duplicating logging/redaction across `GeminiProvider`, `GroqProvider`, and future local providers.
3. **Sidecar Process Boundary**: OpenJarvis itself already treats its Python/Rust AI core as an out-of-process `127.0.0.1` HTTP/SSE/WS service beneath a native shell (Tauri)—validating a **supervised sidecar architecture** for Electron rather than in-process embedding.
4. **Strict Separation of Desktop Automation**: OpenJarvis mixes reasoning and host tools in the same Python process unless Docker/Podman sandboxing is enabled. J.A.R.V.I.S. Desktop must keep Windows automation inside the Electron main process behind typed IPC and explicit allowlists.
