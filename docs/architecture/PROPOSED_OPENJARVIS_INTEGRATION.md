# Proposed OpenJarvis Integration Blueprint

**Target Application:** J.A.R.V.I.S. Desktop (Electron + React + TypeScript + Vite on Windows 11)  
**Target Hardware:** Dell 14 Plus DB14250 (Intel Core Ultra 7 256V, 16 GB RAM, Intel Arc 140V)  
**Status:** Architecture Blueprint Only (No integration code implemented in Mission 04)

---

## 1. Evaluation of Integration Topologies

| Topology | How It Works | Pros | Cons & Risks | Verdict |
|---|---|---|---|---|
| **1. Separate Supervised Local Backend Process (Recommended)** | Electron main process spawns and supervises a dedicated Python 3.13 OpenJarvis sidecar (`127.0.0.1:<ephemeral_port>`) with a per-launch CSPRNG Bearer token and strict local-only config. Electron main communicates via a typed `LocalSidecarClient` (`fetch`/WS); renderer remains isolated behind `window.jarvisAPI` IPC. | Full Python 3.13 isolation (leaves system Python 3.14.7 untouched); zero Node/Chromium ABI coupling; crash isolation; leverages OpenJarvis's FastAPI/Ollama/Faster-Whisper/Kokoro/SQLite stack cleanly; keeps Gemini/Groq keys in Electron `safeStorage`. | Adds ~150–300 MB base Python sidecar RAM + startup readiness handshake (~1–3s). | **RECOMMENDED** |
| **2. Generic Always-Running Localhost Python Service** | User manually installs OpenJarvis as a Windows Scheduled Task (`deploy/windows/jarvis-service.ps1`) on `127.0.0.1:8000`; Electron connects as an external client. | Fast Electron startup if service is pre-warmed. | Unauthenticated `:8000` default (`AuthMiddleware` off when key empty); lifecycle drift/orphan processes; hard to coordinate shutdown, port conflicts, and per-session auth tokens. | **Not Recommended** (unsafe default & brittle lifecycle) |
| **3. Directly Embedded Python Subsystem (Pyodide / Node-FFI / Native Addon)** | Embed CPython/PyO3 directly inside Electron's Node main process via `node-gyp` or `python-bridge`. | Single OS process. | GIL contention blocks Electron's main event loop; ABI fragility with Node `24.21.0` + Electron 35 + Python 3.13 (`openjarvis_rust` + CTranslate2 + PyTorch); crash in C extension crashes the entire desktop HUD. | **Rejected** |

---

## 2. Target Integration Architecture

See [jarvis-integration-architecture.mmd](../diagrams/jarvis-integration-architecture.mmd).

```mermaid
flowchart LR
    subgraph ElectronApp ["J.A.R.V.I.S. Desktop (Electron 35 + React 19 + TS)"]
        subgraph Renderer ["Renderer Process (Sandboxed, contextIsolation: true)"]
            UI["Arc Reactor HUD & Chat UI\n(App.tsx, ChatInterface.tsx, SettingsView.tsx)"]
            AudioUI["Web Audio Synthesizer & Mic Capture\n(AudioSynthesizer.ts, BottomCommandBar.tsx)"]
        end

        Preload["Preload Bridge (contextBridge)\nwindow.jarvisAPI (preload/index.ts)"]

        subgraph MainProc ["Electron Main Process (Trusted Control Plane)"]
            IPC["Typed IPC Handlers\n(main/ipc/handlers.ts)"]
            Vault["CredentialStorageService\n(Electron safeStorage / Windows DPAPI)"]
            TelemetrySvc["SystemService\n(Real CPU/RAM OS Telemetry)"]
            ChatSvc["ChatService\n(Multi-turn History & Local Directives)"]
            AIMgr["AIProviderManager\n(Routing + Failover + Validation)"]
            Cloud["Cloud Providers\nGeminiProvider & GroqProvider"]
            ActionGate["Policy & Approval Gate\n(Allowlist + User Confirmation)"]
            LocalClient["Validated Local HTTP/WS Client\n(127.0.0.1 + Ephemeral Bearer Token)"]
        end
    end

    subgraph Sidecar ["Optional Local AI Sidecar (Python 3.11-3.13 venv)"]
        OJServer["OpenJarvis Local Service\n(FastAPI 127.0.0.1:PORT)"]
        MemEngine["SQLite Memory + Hybrid Retrieval\n& Fact Extraction"]
        VoiceSvc["Modular Voice Service\n(Wake-Word + Silero VAD + Faster-Whisper + Kokoro TTS)"]
        LocalInf["Ollama / llama.cpp\n(Local Small Models)"]
    end

    UI <-->|"Typed API"| Preload
    AudioUI <-->|"Typed API"| Preload
    Preload <-->|"Strict Allowlisted Channels"| IPC
    IPC --> ChatSvc
    IPC --> TelemetrySvc
    IPC --> Vault
    ChatSvc --> AIMgr
    AIMgr --> Cloud
    AIMgr -->|"Read keys"| Vault
    AIMgr -->|"Local route / fallback"| LocalClient
    IPC --> ActionGate
    LocalClient <-->|"Loopback + Bearer Auth"| OJServer
    OJServer --> LocalInf
    OJServer --> MemEngine
    OJServer --> VoiceSvc
    ActionGate -->|"Validated OS actions only"| MainProc
```

---

## 3. Component Responsibilities & Boundaries

### A. Electron Main Process (Authoritative Control Plane)
1. **Cloud Providers & DPAPI Vault (Unchanged)**: `GeminiProvider`, `GroqProvider`, and `CredentialStorageService` (`safeStorage`) remain 100% inside Electron Main. Cloud API keys are **never** placed in the OpenJarvis sidecar's environment or `credentials.toml`.
2. **Extended `AIProviderManager`**:
   - Gains an optional `local` provider (`OllamaProvider` talking directly to `http://127.0.0.1:11434` or via the OpenJarvis sidecar) implementing `IAIProvider` + optional streaming.
   - Adds a **Privacy / Routing Mode** (`cloud_first` | `local_first` | `local_only`): in `local_only` mode, failures never leak prompts to Gemini/Groq (adopting OpenJarvis `MultiEngine`'s local-vs-cloud boundary rule).
   - Incorporates lightweight query-complexity routing (short/simple voice commands -> Groq or local `qwen3.5:2b`; deep analysis -> Gemini).
3. **Desktop Automation & Approval Gate (Strictly Separate from AI Reasoning)**:
   - AI reasoning (whether Gemini, Groq, or OpenJarvis) can only **propose** tool calls from an explicit JSON schema registry.
   - Electron Main validates every proposed tool call via `ActionPolicyService`:
     - **Tier 0 (`ALLOWLISTED_SAFE`)**: Read-only host telemetry, diagnostics, local memory search, timer/clock queries, opening allowlisted apps/URLs -> executes automatically under `trusted` automation mode.
     - **Tier 1 (`SENSITIVE_REQUIRES_APPROVAL`)**: File modifications inside approved workspace folders, system state changes, sending messages, or multi-step actions -> pauses and sends a typed IPC approval request to the HUD (`jarvis:action:confirm`), requiring explicit user approval before execution.
     - **Tier 2 (`FORBIDDEN`)**: Unrestricted shell (`shell_exec`), arbitrary filesystem access, in-process Python `exec()`, credential reads -> blocked unconditionally.
4. **Sidecar Supervisor (`SidecarManager`)**:
   - Spawns Python 3.13 OpenJarvis sidecar **only when local features are enabled**, binds `127.0.0.1` on an ephemeral free port, injects a fresh 256-bit `OPENJARVIS_API_KEY` Bearer token, monitors `/health`, and terminates the child process tree cleanly on Electron `will-quit`.

### B. Optional OpenJarvis Sidecar (Local AI, Memory, & Voice Worker)
Configured in hardened **local-only** profile:
- `capabilities.enabled = true`, `capabilities.default_deny = true`, with dangerous tools (`shell_exec`, `code_interpreter`, `repl`, `rlm`, `file_write`, `apply_patch`, `http_request`) **disabled**.
- Provides:
  1. **Local LLM Orchestration**: Ollama integration (`qwen3.5:2b` / `qwen3.5:4b`).
  2. **Memory & Document Retrieval**: SQLite FTS5 + optional background `FactExtractor` with `TRUST_UNTRUSTED` quarantine.
  3. **Modular Voice Runtime**: Faster-Whisper STT (`int8`), Kokoro TTS (`bm_george` for Cinematic British Mode, `am_michael`/`af_heart` for Natural Conversational Mode), paired with a dedicated wake-word + Silero VAD stage.

### C. Modular Voice Architecture ("Hey J.A.R.V.I.S." + Dual Voice Modes)
- Audio capture can run in either a dedicated lightweight worker (Porcupine / openWakeWord + Silero VAD) or Electron renderer `AudioWorklet` forwarding 16 kHz PCM frames over typed IPC/local WebSocket.
- **Voice Mode Switch (`VoiceConfig`)**:
  - `cinematic_british`: `KokoroTTSBackend` (`bm_george` or `bm_lewis`) + formal J.A.R.V.I.S. persona prompt (`configs/openjarvis/prompts/personas/jarvis.md` style).
  - `natural_conversational`: `KokoroTTSBackend` (`am_michael` / `af_heart`) + relaxed conversational prompt.
- **Note**: Because OpenJarvis lacks wake-word detection and continuous listening, the wake-word spotter (`openWakeWord` or Picovoice Porcupine) and Silero VAD loop must be added as a modular stage ahead of OpenJarvis's `SpeechBackend` (or Groq Whisper).

### D. Typed IPC Surface Additions (Future Missions)
When implemented in later missions, extend `src/shared/constants.ts` and `src/preload/index.ts` strictly with typed channels such as:
- `jarvis:voice:set-mode`, `jarvis:voice:toggle-wakeword`, `jarvis:voice:state-event`
- `jarvis:memory:search`, `jarvis:memory:list-facts`, `jarvis:memory:promote-fact`, `jarvis:memory:delete-fact`
- `jarvis:action:confirm-request`, `jarvis:action:confirm-response`
- `jarvis:sidecar:status`, `jarvis:sidecar:start`, `jarvis:sidecar:stop`
- **No arbitrary `ipcMain` pass-through or renderer-direct `fetch('http://127.0.0.1:...')`**.
