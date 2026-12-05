# ADR-001: OpenJarvis Integration Strategy for J.A.R.V.I.S. Desktop

- **Status:** Proposed
- **Date:** 2026-12-05
- **Context:** J.A.R.V.I.S. Desktop Mission 04 — OpenJarvis Deep Architecture Study & Integration Blueprint

---

## 1. Context

J.A.R.V.I.S. Desktop is an Electron 35 + React 19 + TypeScript + Vite Windows application with strict renderer isolation (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), typed `contextBridge` IPC, Windows DPAPI credential encryption (`safeStorage`), real OS telemetry, and multi-provider cloud AI (`GeminiProvider`, `GroqProvider`).

Next-phase requirements include:
- Voice Intelligence (`"Hey J.A.R.V.I.S."` wake phrase, cinematic British J.A.R.V.I.S. voice, and natural conversational voice).
- Persistent memory and structured tool/automation support under a `trusted` permission model (allowlisted safe actions automatic; sensitive actions require user approval).
- Optional local inference on a Dell 14 Plus DB14250 (Intel Core Ultra 7 256V, 16 GB RAM, Intel Arc 140V, Windows 11, Python 3.14.7, Node.js 24.21.0).

We evaluated OpenJarvis (`github.com/open-jarvis/OpenJarvis`, commit `bffb8bbc`) as a potential architectural reference and/or backend runtime.

---

## 2. Findings Driving This Decision

1. **Runtime & Python Compatibility**: OpenJarvis requires Python `>=3.11,<3.14` (`pyproject.toml:14`) and compiles a mandatory PyO3 Rust extension (`openjarvis_rust`, required by `SQLiteMemory`) using MSVC Build Tools on Windows. It cannot run on the host's Python 3.14.7 without a separate Python 3.13 environment.
2. **Security Mismatches in OpenJarvis Defaults**: OpenJarvis stores credentials in plaintext `~/.openjarvis/credentials.toml`, defaults `capabilities.enabled = false` and `security.allowed_dirs = []` (unrestricted filesystem), leaves localhost FastAPI (`127.0.0.1:8000`) unauthenticated when `OPENJARVIS_API_KEY` is empty, and includes in-process `exec()` REPLs (`RLMRepl`, `ReplTool`).
3. **Voice Gaps**: OpenJarvis provides strong modular STT (`FasterWhisperBackend`) and TTS (`KokoroTTSBackend` with British `bm_george` and `CartesiaTTSBackend` `"British Butler"`), plus sentence-chunked pipelined playback (`cli/_voice_chat.py`), **but does not implement wake-word detection or continuous listening**.
4. **Valuable Architectural Patterns**: OpenJarvis's `EventBus`, `TraceCollector`/`TraceStore`, `MemoryService` (async fact extraction + `TRUST_UNTRUSTED` injection quarantine), `SystemPromptBuilder` (`frozen_prefix` caching), `LoopGuard`, and `ToolExecutor` security pipeline are directly beneficial to J.A.R.V.I.S.

---

## 3. Options Considered

1. **Option A — Directly Embed OpenJarvis inside Electron Main Process**: Rejected due to Electron/Node 24 vs. Python 3.13 ABI fragility, GIL event-loop blocking, and crash coupling.
2. **Option B — Connect Electron Renderer/Main to a Standalone Unsupervised OpenJarvis Service (`127.0.0.1:8000`)**: Rejected due to unauthenticated localhost exposure, lifecycle drift, and renderer CSP/boundary erosion.
3. **Option C — Keep Electron Main as the Authoritative Control Plane; Adopt OpenJarvis Patterns in TypeScript First, and Run OpenJarvis Only as an Optional, Supervised, Hardened Python 3.13 Local Sidecar**: **Selected.**

---

## 4. Decision

1. **Preserve Electron + React + TypeScript as the primary application and control plane.** Do not replace Electron with OpenJarvis's Tauri frontend.
2. **Keep cloud AI (`GeminiProvider`, `GroqProvider`), Windows DPAPI credentials (`safeStorage`), and all desktop automation policy/execution inside the Electron main process.** Cloud API keys must never be shared with any Python sidecar.
3. **Adopt OpenJarvis's best architectural patterns directly in TypeScript in the main process**:
   - `EventBus` + SQLite `traces` & `memories` (FTS5 + quarantined fact extraction) + `SOUL.md`/`USER.md` frozen-prefix prompt assembly.
   - `OrchestratorAgent` + `LoopGuard` + deterministic `ActionPolicyService` (trusted allowlist vs. mandatory HUD user confirmation).
   - Lightweight query-complexity routing (`HeuristicRouter` rules) + `OllamaProvider` (`127.0.0.1:11434`) for local small models (`qwen3.5:2b` / `qwen3.5:4b`).
4. **Treat OpenJarvis itself as an optional, strictly scoped Python 3.13 sidecar** (managed by Electron Main on an ephemeral loopback port with a per-launch CSPRNG Bearer token, `default_deny = true`, and shell/REPL/filesystem-write tools disabled) primarily if/when Python-native capabilities (`Faster-Whisper`, `Kokoro`, `HybridMemory` RRF) are needed beyond Node/ONNX alternatives.
5. **Build `"Hey J.A.R.V.I.S."` wake-word + neural VAD (`Silero VAD`) as a dedicated modular front-end stage** ahead of STT, rather than relying on OpenJarvis's RMS silence recorder.

---

## 5. Consequences

### Positive
- Preserves 100% of J.A.R.V.I.S. Desktop's existing security guarantees (`contextIsolation`, `nodeIntegration: false`, `sandbox: true`, DPAPI vault, typed IPC, zero unrestricted shell/FS).
- Leaves the user's system Python 3.14.7 unmodified; any optional Python sidecar uses an isolated Python 3.13 `uv` venv.
- Fits comfortably within the 16 GB RAM budget on Dell 14 Plus DB14250 by keeping heavy PyTorch training/ColBERT/9B+ models out of scope.
- Allows incremental delivery: streaming, memory, tool governance, and cloud/ONNX voice can ship cleanly without blocking on a full Python+Rust sidecar build.

### Trade-offs & Mitigations
- Porting `LoopGuard`, `TraceStore`, and `MemoryService` patterns to TypeScript requires engineering effort, mitigated by keeping schemas minimal in SQLite.
- If the optional Python 3.13 OpenJarvis sidecar is enabled later, Windows installations will require either prebuilt wheels for `openjarvis_rust` or skipping `SQLiteMemory` in favor of Electron's SQLite while using the sidecar strictly for Faster-Whisper/Kokoro/Ollama.
