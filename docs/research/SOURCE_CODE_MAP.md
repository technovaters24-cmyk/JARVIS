# OpenJarvis Source Code Map

**Upstream Repository:** `https://github.com/open-jarvis/OpenJarvis`  
**Inspected Commit SHA:** `bffb8bbc1cfc7496887df7485c36c2f089e22411`

This document maps the verified directory layout, key modules, classes, and responsibilities of OpenJarvis based on direct source inspection.

---

## 1. Top-Level Repository Structure

| Path | Role | Notes |
|---|---|---|
| `src/openjarvis/` | Core Python framework | 5 architectural primitives, server, CLI, security, channels, connectors |
| `rust/` | Rust workspace (`openjarvis-rust`) | PyO3 native extension crates (`openjarvis-core`, `openjarvis-engine`, `openjarvis-agents`, `openjarvis-security`, `openjarvis-tools`, `openjarvis-traces`, `openjarvis-telemetry`, `openjarvis-learning`, `openjarvis-python`) |
| `frontend/` | Desktop & Web UI | React + TypeScript + Vite frontend + Tauri 2 Rust host (`frontend/src-tauri/`) |
| `desktop/` | Desktop resources | Legacy/supplementary desktop artifacts (`desktop/src-tauri/src/overlay.html`, `ollama-aarch64-apple-darwin`) |
| `configs/openjarvis/` | Sample TOML configs & personas | `config.toml`, `examples/*.toml`, `prompts/personas/{jarvis,neutral}.md` |
| `deploy/windows/` | Native Windows deployment | `install.ps1`, `jarvis-service.ps1`, `README.md` |
| `docs/` | MkDocs documentation | Architecture docs, user guides, tutorials, Windows/WSL2 install guides |
| `pyproject.toml` | Package & dependency manifest | Enforces `requires-python = ">=3.11,<3.14"`, defines extras and `[dependency-groups]` |

---

## 2. Core & System Wiring (`src/openjarvis/core/`, `system/`, `sdk.py`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/__init__.py` | `Jarvis`, `JarvisSystem`, `MemoryHandle`, `SystemBuilder` | Lazy SDK exports via `__getattr__` |
| `src/openjarvis/sdk.py` | `Jarvis`, `MemoryHandle` | High-level Python SDK (direct mode by default, lazy engine init, telemetry & security wiring) |
| `src/openjarvis/core/types.py` | `Role`, `Message`, `Conversation`, `ModelSpec`, `ToolCall`, `ToolResult`, `TelemetryRecord`, `TraceStep`, `Trace`, `RoutingContext` | Canonical dataclasses and enums shared across all primitives |
| `src/openjarvis/core/registry.py` | `RegistryBase[T]`, `ModelRegistry`, `EngineRegistry`, `MemoryRegistry`, `FactStoreRegistry`, `AgentRegistry`, `ToolRegistry`, `RouterPolicyRegistry`, `SpeechRegistry`, `TTSRegistry`, etc. | Generic decorator-based plugin registries with per-subclass storage isolation |
| `src/openjarvis/core/config.py` | `JarvisConfig`, `HardwareInfo`, `GpuInfo`, `detect_hardware()`, `recommend_engine()`, `recommend_model()`, `load_config()`, `SecurityConfig`, `_SECURITY_PROFILES` | Hardware probing, TOML loading, and nested configuration dataclasses |
| `src/openjarvis/core/events.py` | `EventType`, `Event`, `EventBus`, `get_event_bus()` | Synchronous thread-safe pub/sub bus connecting telemetry, traces, security, and memory |
| `src/openjarvis/core/paths.py` | `get_config_dir()`, `get_config_path()`, `ConfigurationError` | Resolves `$OPENJARVIS_HOME` > `$XDG_DATA_HOME/openjarvis` > `~/.openjarvis`, refusing repo-internal paths |
| `src/openjarvis/core/credentials.py` | `TOOL_CREDENTIALS`, `load_credentials()`, `save_credential()`, `inject_credentials()`, `get_tool_credential()` | Reads/writes plaintext TOML `~/.openjarvis/credentials.toml` (`0o600` POSIX) and exports into `os.environ` |
| `src/openjarvis/_rust_bridge.py` | `get_rust_module()`, `RUST_AVAILABLE`, JSON converters | Single Python-to-PyO3 boundary for `openjarvis_rust` |
| `src/openjarvis/system/core.py` | `JarvisSystem` | Single composed runtime dataclass owning engine, agent, tools, security, memory, telemetry, traces, and channels |
| `src/openjarvis/system/builder.py` | `SystemBuilder` | Fluent config-driven builder resolving engine, security wrapper, telemetry, memory, MCP tools, skills, sandbox, scheduler, and speech |
| `src/openjarvis/system/orchestrator.py` | `QueryOrchestrator` | Executes user queries: memory context injection -> intent detection -> agent or direct engine dispatch -> telemetry aggregation |
| `src/openjarvis/system/protocols.py` | `OrchestratorDeps` | Structural `Protocol` defining the minimal surface `QueryOrchestrator` requires |

---

## 3. Intelligence & Inference Engines (`intelligence/`, `engine/`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/intelligence/model_catalog.py` | `BUILTIN_MODELS`, `merge_discovered_models()` | Static `ModelSpec` catalog (Qwen3/3.5, Llama, GLM, Gemini, Claude, GPT, etc.) |
| `src/openjarvis/engine/_stubs.py` | `InferenceEngine`, `StreamChunk`, `ResponseFormat` | Abstract base class (`generate`, `stream`, `stream_full`, `list_models`, `health`, `can_serve`) |
| `src/openjarvis/engine/_base.py` | `EngineConnectionError`, `EngineContextLengthError`, `messages_to_dicts()` | Shared engine exceptions, token estimation, and message serialization |
| `src/openjarvis/engine/_discovery.py` | `discover_engines()`, `discover_models()`, `get_engine()` | Concurrent `ThreadPoolExecutor` probing of registered engines and class-preserving fallback |
| `src/openjarvis/engine/ollama.py` | `OllamaEngine`, `_ollama_request_options()` | Native `/api/chat` Ollama adapter with Qwen3 `/think` control-token filtering and KV-cache-aware token reporting |
| `src/openjarvis/engine/openai_compat_engines.py` | `VLLMEngine`, `SGLangEngine`, `LlamaCppEngine`, `MLXEngine`, `LMStudioEngine`, `ExoEngine`, `NexaEngine`, `UzuEngine`, `AppleFmEngine`, `LemonadeEngine`, `OpenAICompatEngine` | Data-driven registration over `_OpenAICompatibleEngine` |
| `src/openjarvis/engine/cloud.py` | `CloudEngine`, `PRICING`, `estimate_cost()` | Multiplexes OpenAI, Anthropic, Google GenAI, MiniMax, DeepSeek, OpenRouter, Atlas Cloud, and Codex Responses API |
| `src/openjarvis/engine/multi.py` | `MultiEngine` | Routes `generate()`/`stream()` by `model_id` across multiple engines; prevents silent non-cloud fallback to cloud |
| `src/openjarvis/engine/litellm.py` | `LiteLLMEngine` | Optional LiteLLM wrapper (pinned to `litellm==1.109.1` in `pyproject.toml`) |
| `src/openjarvis/engine/gemma_cpp.py`, `apple_fm.py`, `nim.py` | `GemmaCppEngine`, `AfmEngine`, `NIMEngine` | In-process `gemma.cpp`, macOS 26+ Apple FM SDK, and NVIDIA NIM backends |

---

## 4. Agents & Execution Control (`agents/`, `operators/`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/agents/_stubs.py` | `BaseAgent`, `ToolUsingAgent`, `AgentContext`, `AgentResult` | Agent ABC, message folding, `<think>` stripping, continuation, and `ToolExecutor` + `LoopGuard` setup |
| `src/openjarvis/agents/simple.py` | `SimpleAgent` | Single-turn query -> response agent (default CLI agent, no tools) |
| `src/openjarvis/agents/orchestrator.py` | `OrchestratorAgent` | Multi-turn loop supporting `function_calling` (parallel or sequential) and `structured` (`THOUGHT/TOOL/INPUT/FINAL_ANSWER`) modes + `before_tool_call` hook |
| `src/openjarvis/agents/native_react.py` | `NativeReActAgent`, `REACT_SYSTEM_PROMPT` | Thought-Action-Observation text/JSON loop with strict JSON envelope parsing |
| `src/openjarvis/agents/native_openhands.py` | `NativeOpenHandsAgent` | CodeAct agent extracting ```python blocks to `code_interpreter`, plus XML/JSON/Action tool parsing and URL pre-expansion |
| `src/openjarvis/agents/rlm.py` & `rlm_repl.py` | `RLMAgent`, `_RLMReplTool`, `RLMRepl` | Recursive Language Model agent with persistent in-process Python REPL (`llm_query`, `llm_batch`, `FINAL`) |
| `src/openjarvis/agents/operative.py` | `OperativeAgent` | Persistent scheduled tick agent restoring session history and `operator:<id>:state` |
| `src/openjarvis/agents/monitor_operative.py` | `MonitorOperativeAgent` | Long-horizon agent parameterized by 4 strategy axes (`memory_extraction`, `observation_compression`, `retrieval_strategy`, `task_decomposition`) |
| `src/openjarvis/agents/proactive_agent.py` | `ProactiveAgent` | Scheduled cron agent proposing tiered actions (`trivial`/`low`/`medium`/`high`) into `ApprovalStore` |
| `src/openjarvis/agents/loop_guard.py` | `LoopGuard`, `LoopGuardConfig`, `LoopVerdict` | Detects identical call hashes, poll-budget overrun, A-B-A-B ping-pong, and performs 4-stage context compression |
| `src/openjarvis/agents/manager.py`, `executor.py`, `scheduler.py` | `AgentManager`, `AgentExecutor`, `AgentScheduler` | Persistent SQLite agent registry (`agents.db`), zombie tick takeover, checkpoints, and scheduled execution |
| `src/openjarvis/agents/hybrid/` | `skillorchestra/`, `toolorchestra.py`, `minions.py`, `archon.py`, `conductor.py` | Research multi-model/hybrid orchestration experiments |

---

## 5. Tools, MCP, & Sandboxing (`tools/`, `mcp/`, `sandbox/`, `skills/`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/tools/_stubs.py` | `BaseTool`, `ToolSpec`, `ToolExecutor`, `_BoundedToolRunner` | Tool ABC, OpenAI schema export, bounded 8-worker runner, and 6-stage security enforcement pipeline |
| `src/openjarvis/tools/_paths.py` | `validate_allowed_dirs()`, `file_tool_kwargs()`, `resolve_allowed_dirs()` | Resolves `security.allowed_dirs` (empty list = unrestricted historical behavior) |
| `src/openjarvis/tools/shell_exec.py` | `ShellExecTool` | Subprocess `shell=True` execution with confirmation requirement, allowlisted env vars, 100 KB cap, and process-tree cleanup |
| `src/openjarvis/tools/code_interpreter.py` | `CodeInterpreterTool`, `_validate_ast()`, `UnsafeCodeError` | AST-validated Python execution in `python -I -B -S` subprocess (POSIX `setrlimit` only) |
| `src/openjarvis/tools/repl.py` | `ReplTool` | Persistent in-process `eval`/`exec` REPL with restricted builtins, `_BLOCKED_PATTERNS`, and `sys.settrace` deadline |
| `src/openjarvis/tools/file_read.py`, `file_write.py`, `apply_patch.py` | `FileReadTool`, `FileWriteTool`, `ApplyPatchTool` | Filesystem tools enforcing `is_sensitive_file()` and optional `allowed_dirs` |
| `src/openjarvis/tools/approval_store.py` | `ApprovalStore`, `PendingAction`, `PermissionRule` | SQLite queue (`approvals.db`) for proactive action tiers and remembered permissions |
| `src/openjarvis/mcp/server.py`, `client.py`, `transport.py` | `MCPServer`, `MCPClient`, `StdioTransport`, `StreamableHTTPTransport` | Internal MCP tool exposure and external MCP server discovery |
| `src/openjarvis/sandbox/runner.py`, `mount_security.py`, `wasm_runner.py` | `ContainerRunner`, `SandboxedAgent`, `WasmRunner` | Docker/Podman `--network none` container sandbox and optional Wasmtime runner |
| `src/openjarvis/skills/` | `SkillManager`, `SkillTool`, `SkillOverlay` | `agentskills.io` skill discovery, catalog injection, and DSPy/GEPA prompt overlays |

---

## 6. Memory & Prompt Persona (`memory/`, `tools/storage/`, `prompt/`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/prompt/builder.py` | `SystemPromptBuilder`, `PromptSection` | Loads `SOUL.md`, `MEMORY.md`, `USER.md` into `frozen_prefix` for KV-cache stability; appends time/session in `dynamic_suffix` |
| `src/openjarvis/memory/service.py` | `MemoryService`, `build_memory_service()` | Daemon thread subscribed to `CHAT_EXCHANGE_COMPLETED`; pre-scans, extracts, per-fact scans, and quarantines untrusted facts |
| `src/openjarvis/memory/extractor.py` | `FactExtractor` | LLM-backed extraction of <=10 durable user facts/turn (<=200 chars each), degrading safely on transport errors |
| `src/openjarvis/memory/store.py` | `Fact`, `FactStore`, `LocalFactStore`, `TRUST_AUTO`, `TRUST_TRUSTED`, `TRUST_UNTRUSTED` | JSONL store (`memory_facts.jsonl`) with cross-process locking (`msvcrt` on Windows, `fcntl` on POSIX) and provenance filtering |
| `src/openjarvis/tools/memory_manage.py`, `user_profile_manage.py` | `MemoryManageTool`, `UserProfileManageTool` | Agent-callable CRUD tools on `MEMORY.md` and `USER.md` |
| `src/openjarvis/tools/storage/_stubs.py` | `MemoryBackend`, `RetrievalResult`, `MemoryBackendUnavailable` | Document/chunk retrieval ABC |
| `src/openjarvis/tools/storage/sqlite.py` | `SQLiteMemory` | FTS5/BM25 retrieval backend — **hard-requires `openjarvis_rust` extension** (no Python fallback) |
| `src/openjarvis/tools/storage/faiss_backend.py`, `bm25.py`, `colbert_backend.py`, `hybrid.py`, `knowledge_graph.py` | `FAISSMemory`, `BM25Memory`, `ColBERTMemory`, `HybridMemory`, `KnowledgeGraphMemory` | Dense, sparse, late-interaction, Reciprocal Rank Fusion (RRF), and SQLite graph backends |
| `src/openjarvis/tools/storage/context.py` | `ContextConfig`, `inject_context()`, `build_context_message()` | Token-budgeted recall filtering out `TRUST_UNTRUSTED` facts and untrusted documents, folding into leading system message |

---

## 7. Speech & Voice (`speech/`, `cli/_voice_chat.py`, `server/api_routes.py`)

| File | Key Symbols | Responsibility |
|---|---|---|
| `src/openjarvis/speech/_stubs.py` | `SpeechBackend`, `TranscriptionResult`, `Segment` | STT ABC (`transcribe`, `health`, `supported_formats`, `supports_hotwords`) |
| `src/openjarvis/speech/_discovery.py` | `DISCOVERY_ORDER`, `get_speech_backend()` | Discovers STT in order: `faster-whisper` -> `openai` -> `deepgram` |
| `src/openjarvis/speech/faster_whisper.py` | `FasterWhisperBackend` | Local CTranslate2 Whisper STT; enables `vad_filter=True` when `hotwords` are supplied |
| `src/openjarvis/speech/openai_whisper.py`, `deepgram.py` | `OpenAIWhisperBackend`, `DeepgramSpeechBackend` | Cloud STT adapters |
| `src/openjarvis/speech/tts.py` | `TTSBackend`, `TTSResult` | TTS ABC (`synthesize`, `available_voices`, `health`) |
| `src/openjarvis/speech/_tts_discovery.py` | `TTS_BACKEND_ORDER`, `BACKEND_DEFAULT_VOICE`, `get_tts_backend()` | Discovers TTS in order: `kokoro` (`bm_george`) -> `openai_tts` (`onyx`) -> `cartesia` -> `elevenlabs` |
| `src/openjarvis/speech/kokoro_tts.py` | `KokoroTTSBackend`, `_import_kokoro()` | Local Kokoro-82M TTS with LRU language pipelines and Windows Smart App Control `spacy` shim |
| `src/openjarvis/speech/openai_tts.py`, `cartesia_tts.py`, `elevenlabs_tts.py` | `OpenAITTSBackend`, `CartesiaTTSBackend`, `ElevenLabsTTSBackend` | Cloud TTS adapters (Cartesia defaults to `"British Butler"` voice ID) |
| `src/openjarvis/speech/voice_io.py` | `record_until_silence()`, `play_wav()`, `play_audio_file()`, `_rms()` | `sounddevice` 16 kHz mono capture with energy RMS silence threshold (`500`), no wake-word engine |
| `src/openjarvis/cli/_voice_chat.py` | `VoiceSession`, `read_voice_input()`, `record_voice()`, `speak()`, `_play_pipelined()` | Push-to-talk (Enter) CLI voice loop with sentence-chunked pipelined TTS playback |
| `src/openjarvis/server/api_routes.py` | `speech_router` (`/v1/speech/*`) | HTTP `/transcribe`, `/synthesize`, `/health`, `/tts/health` endpoints |

---

## 8. Security, Traces, Telemetry, Learning, & Server

| Subsystem | Key Files & Symbols | Responsibility |
|---|---|---|
| **Security** | `security/__init__.py` (`setup_security`), `capabilities.py` (`CapabilityPolicy`, `DEFAULT_TOOL_CAPABILITIES`), `guardrails.py` (`GuardrailsEngine`), `scanner.py` (`SecretScanner`, `PIIScanner`), `injection_scanner.py` (`InjectionScanner`), `taint.py` (`TaintSet`, `SINK_POLICY`), `file_policy.py` (`is_sensitive_file`), `ssrf.py`, `rate_limiter.py`, `audit.py` (`AuditLogger`), `boundary.py` (`BoundaryGuard`) | Input/output scanning, tool RBAC floor, taint sink blocking, SSRF checks, rate limiting, and SQLite audit logging |
| **Traces** | `traces/collector.py` (`TraceCollector`, `record_response_trace`), `traces/store.py` (`TraceStore`), `traces/analyzer.py` (`TraceAnalyzer`) | EventBus-driven trace recording into `traces.db` with FTS5 search and route/tool aggregation |
| **Telemetry** | `telemetry/instrumented_engine.py` (`InstrumentedEngine`), `store.py` (`TelemetryStore`), `energy_monitor.py`, `energy_nvidia.py`, `energy_amd.py`, `energy_apple.py`, `energy_rapl.py` | Latency, TTFT, ITL, KV-cache-aware tokens, and hardware energy/power monitoring (`telemetry.db`) |
| **Learning** | `learning/routing/router.py` (`HeuristicRouter`), `learned_router.py` (`LearnedRouterPolicy`), `learning_orchestrator.py` (`LearningOrchestrator`), `training/{data.py,lora.py}` (`TrainingDataMiner`, `LoRATrainer`), `agents/{agent_evolver.py,dspy_optimizer.py,gepa_optimizer.py,ace_optimizer.py,skill_optimizer.py}`, `spec_search/` (`SpecSearchOrchestrator`, `BenchmarkGate`) | Heuristic & trace-driven routing, config/prompt/skill evolution, gated LoRA/SFT/GRPO training, and frontier-guided spec search |
| **Server & Desktop** | `server/app.py` (`create_app`), `routes.py` (`/v1/chat/completions`), `auth_middleware.py` (`AuthMiddleware`, `check_bind_safety`), `approval_routes.py`, `frontend/src-tauri/src/lib.rs` | FastAPI OpenAI-compatible + management API server (`127.0.0.1:8000` default) and Tauri 2 desktop wrapper |
