# OpenJarvis Overview

**Upstream Repository:** `https://github.com/open-jarvis/OpenJarvis`  
**Inspected Commit SHA:** `bffb8bbc1cfc7496887df7485c36c2f089e22411`  
**License:** Apache-2.0 (`LICENSE`, `pyproject.toml`)

---

## 1. What OpenJarvis Actually Is

OpenJarvis (originating from Stanford's Hazy Research / Scaling Intelligence Lab and the *Intelligence Per Watt* initiative) is a **local-first Python AI assistant framework and research platform** paired with a **Rust native extension (`openjarvis_rust`)** and a **Tauri 2 + React desktop wrapper (`frontend/`)**.

Its core thesis—verified in `README.md`, `pyproject.toml`, `src/openjarvis/system/`, and `src/openjarvis/telemetry/`—is to make on-device personal AI measurable and self-improving by treating **latency, energy (Joules / Watts), FLOPs, and dollar cost** as first-class telemetry alongside accuracy, while keeping local inference as the default and escalating to cloud models only when needed.

---

## 2. High-Level Capabilities (Verified in Source vs. Claims)

| Capability | Verified Source Status | Nuances & Limitations Found in Code |
|---|---|---|
| **Five-Primitive Composition** | Implemented (`system/core.py`, `system/builder.py`, `system/orchestrator.py`) | Cleanly wired via `JarvisSystem` and `EventBus`, though several primitives have dual Python + Rust implementations (`rust/`). |
| **Local & Cloud Inference** | Implemented (`engine/ollama.py`, `openai_compat_engines.py`, `cloud.py`, `multi.py`) | Supports Ollama, vLLM, SGLang, llama.cpp, MLX, LM Studio, Exo, Nexa, Uzu, Apple FM, Lemonade, and 8 cloud providers/aggregators. **No native Groq engine** (Groq would only work via `OpenAICompatEngine` or `LiteLLMEngine`). |
| **Pluggable Agents** | Implemented (`agents/`) | `SimpleAgent`, `OrchestratorAgent`, `NativeReActAgent`, `NativeOpenHandsAgent`, `RLMAgent`, `OperativeAgent`, `MonitorOperativeAgent`, `ProactiveAgent`, plus external SDK adapters (`OpenHandsAgent`, `ClaudeCodeAgent`). |
| **Persistent Memory** | Implemented (`memory/`, `prompt/builder.py`, `tools/storage/`) | Split across 3 distinct systems: static `SOUL.md`/`MEMORY.md`/`USER.md` files, background JSONL `MemoryService`, and document retrieval (`SQLiteMemory`/FAISS/BM25/ColBERT/Hybrid/KG). `SQLiteMemory` **hard-requires `openjarvis_rust`**. |
| **Speech-to-Text & TTS** | Implemented (`speech/`) | STT: Faster-Whisper (local), OpenAI Whisper, Deepgram. TTS: Kokoro-82M (local, with British male `bm_george`), OpenAI TTS, Cartesia (`British Butler`), ElevenLabs. |
| **Wake-Word & Continuous Listening** | **Not Implemented** | Despite docstring mentions of `"wake-word"` for Whisper `hotwords` (`speech/_stubs.py:49`), OpenJarvis uses Enter/button push-to-talk (`cli/_voice_chat.py`, `frontend/src/hooks/useSpeech.ts`) and RMS energy silence detection (`voice_io.py`). |
| **Learning & Trace Optimization** | Implemented (`traces/`, `learning/`) | Full SQLite trace pipeline, heuristic/learned router, DSPy/GEPA/ACE prompt & skill optimization, SFT/LoRA/GRPO trainers, and `SpecSearchOrchestrator` with `BenchmarkGate`. |
| **Energy Telemetry** | Implemented (`telemetry/`) | Supports NVIDIA (`pynvml`), AMD (`amdsmi`), Apple Silicon (`IOReport`), and Linux CPU RAPL (`/sys/class/powercap/intel-rapl`). **Windows Intel/AMD CPU/iGPU energy measurement is unsupported** (`RaplEnergyMonitor` checks `platform.system() == "Linux"`). |
| **Desktop GUI** | Implemented (`frontend/`, `frontend/src-tauri/`) | Tauri 2 (Rust) + React + TypeScript + Vite wrapping a supervised `uv run jarvis serve --port 8000` FastAPI process and Ollama sidecar. |
| **Windows Native Support** | Partial / Strict Prerequisites (`deploy/windows/install.ps1`, `pyproject.toml`) | Requires **Python 3.11–3.13** (3.14 explicitly rejected), `git`, `uv`, **Rust + MSVC C++ Build Tools** (for `openjarvis-rust`), and Ollama. |

---

## 3. Architectural Strengths Relevant to J.A.R.V.I.S. Desktop

1. **Clean Interface Contracts & Registries (`core/registry.py`, `*_stubs.py`)**: Every major primitive uses an abstract base class (`InferenceEngine`, `BaseAgent`, `BaseTool`, `MemoryBackend`, `SpeechBackend`, `TTSBackend`, `RouterPolicy`) registered via `RegistryBase[T]` decorators.
2. **Event-Driven Observability (`core/events.py`)**: A synchronous thread-safe `EventBus` decouples execution from telemetry (`TelemetryStore`), tracing (`TraceCollector`), and background memory extraction (`MemoryService`).
3. **Defense-in-Depth Tool Pipeline (`tools/_stubs.py`)**: `ToolExecutor` wraps tool execution in a bounded daemon worker pool (`_BoundedToolRunner`), rate limiting, outbound secret redaction (`BoundaryGuard`), canonical RBAC floors (`DEFAULT_TOOL_CAPABILITIES`), taint sink tracking (`TaintSet`), confirmation prompts, and non-local prompt-injection fencing.
4. **Prompt-Cache-Aware Persona Assembly (`prompt/builder.py`)**: Separating stable persona/memory files (`frozen_prefix`) from dynamic timestamps/session state (`dynamic_suffix`) keeps KV-cache hit rates high for both local and cloud LLMs.
5. **Memory Poisoning Quarantine (`memory/service.py`, `memory/store.py`)**: Auto-extracted facts are scanned by `InjectionScanner` and tagged with provenance (`auto`, `trusted`, `untrusted`) so quarantined entries never enter prompt context without explicit human review.

---

## 4. Critical Gaps & Mismatches for J.A.R.V.I.S. Desktop

1. **Security Defaults Are Too Permissive**: Out of the box, `capabilities.enabled = False`, `capabilities.default_deny = False`, `security.allowed_dirs = []` (unrestricted filesystem), `credentials.toml` is plaintext TOML on disk, and localhost FastAPI (`127.0.0.1:8000`) runs unauthenticated unless `OPENJARVIS_API_KEY` is supplied.
2. **No Native Electron Compatibility Without Sidecar**: OpenJarvis is Python + PyO3 Rust + FastAPI. Embedding it directly into Electron's Node/Chromium runtime is impractical; it is designed to run as a separate supervised HTTP/WS service.
3. **Python 3.14 & Hardware Detection Gaps**: `pyproject.toml` caps Python at `<3.14`, and `core/config.py` does not detect Intel Arc integrated GPUs (like the Intel Arc 140V on Core Ultra 7 256V).
4. **Incomplete Voice Wake-Word**: `"Hey J.A.R.V.I.S."` wake-word spotting must be built outside OpenJarvis's current speech stack.

---

## 5. Related Research Documents

- [Architecture Deep Dive](./ARCHITECTURE_DEEP_DIVE.md)
- [Inference and Model Routing](./INFERENCE_AND_MODEL_ROUTING.md)
- [Agent System](./AGENT_SYSTEM.md)
- [Memory System](./MEMORY_SYSTEM.md)
- [Voice System](./VOICE_SYSTEM.md)
- [Learning and Traces](./LEARNING_AND_TRACES.md)
- [Security Audit](./SECURITY_AUDIT.md)
- [Windows & Hardware Compatibility](./WINDOWS_HARDWARE_COMPATIBILITY.md)
- [Source Code Map](./SOURCE_CODE_MAP.md)
