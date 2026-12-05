# Local AI Backend Architecture

**Status:** Implemented Foundation (Adapter, Loopback Validation, Lifecycle Spec, Health IPC)  
**Target Hosts:** Ollama (`127.0.0.1:11434`), OpenJarvis Sidecar (`127.0.0.1:8000` or custom loopback port), OpenAI-Compatible Local Servers (`127.0.0.1:<port>`)

---

## 1. Architecture Overview

J.A.R.V.I.S. Desktop keeps Electron + React + TypeScript as the primary application and adds an optional, provider-independent local inference boundary inside the Electron main process ([types.ts](../../src/main/services/localBackend/types.ts), [openJarvisLocalBackend.ts](../../src/main/services/localBackend/openJarvisLocalBackend.ts)).

```mermaid
flowchart LR
    UI["SettingsView & Chat UI\n(Sandboxed Renderer)"] -->|"window.jarvisAPI (Typed IPC)"| IPC["Electron IPC Handlers\n(src/main/ipc/handlers.ts)"]
    IPC --> Mgr["AIProviderManager"]
    Mgr --> Router["ProviderRouter"]
    Router --> LocalProv["LocalAIProvider\n(providers/localProvider.ts)"]
    LocalProv --> Adapter["OpenJarvisLocalBackend\n(ILocalInferenceBackend)"]
    Adapter -->|"Loopback Only\n(127.0.0.1 / localhost / ::1)"| Guard["validateLocalBackendConfig()"]
    Guard --> Ollama["Ollama Native\n/api/tags, /api/chat"]
    Guard --> Sidecar["OpenJarvis Sidecar\n/health, /v1/models, /v1/chat/completions"]
    Guard --> Compat["OpenAI-Compat Server\n/v1/models, /v1/chat/completions"]
```

---

## 2. Implemented vs. Designed Components

| Component | Status | Implementation File & Key Symbols |
|---|---|---|
| **Backend Interface & Error Model** | **Implemented** | `src/main/services/localBackend/types.ts`: `ILocalInferenceBackend`, `LocalChatRequest`, `LocalChatResponse`, `LocalStreamChunk`, `LocalBackendErrorCode` |
| **Loopback Security Guard** | **Implemented** | `src/main/services/localBackend/validation.ts`: `isLoopbackHostname()`, `validateLocalBackendConfig()` |
| **HTTP / Streaming Adapter** | **Implemented** | `src/main/services/localBackend/openJarvisLocalBackend.ts`: `OpenJarvisLocalBackend` (`checkHealth`, `listModels`, `generate`, `streamGenerate`) |
| **Unified Provider Adapter** | **Implemented** | `src/main/services/providers/localProvider.ts`: `LocalAIProvider` implementing `IAIProvider` |
| **Process Supervision Spec** | **Contract Implemented (No Auto-Spawn)** | `src/main/services/localBackend/processLifecycle.ts`: `LocalBackendProcessManager`, `buildSafeSidecarLaunchSpec()` |
| **IPC & UI Controls** | **Implemented** | `src/shared/constants.ts` (`LOCAL_HEALTH`), `src/preload/index.ts`, `src/main/ipc/handlers.ts`, `src/renderer/components/views/SettingsView.tsx` |
| **Automatic Sidecar Spawn / Streaming Chat UI** | **Designed Only (Deferred to Mission 06)** | Streaming token transport over `ipcMain` / `webContents.send` and managed child process spawning intentionally deferred until a Python 3.13 venv or Ollama runtime is provisioned by user. |

---

## 3. Security & Windows Hardware Decisions

1. **Loopback Enforcement**: `isLoopbackHostname()` allows **only** `127.0.0.1`, `localhost`, `::1`, or `[::1]`. Binding/connecting to `0.0.0.0`, LAN IPs, cloud metadata IPs (`169.254.169.254`), embedded URL credentials, or external hosts is rejected before any socket opens (`NON_LOOPBACK_REJECTED` / `INVALID_CONFIG`).
2. **Opt-In Default (`enabled: false`)**: Local inference is disabled by default so J.A.R.V.I.S. consumes **zero extra RAM or CPU** when running only cloud Gemini/Groq on the Dell 14 Plus DB14250 (`16 GB` shared memory).
3. **Python 3.14 / 3.15 Compatibility Constraint**: Machine inspection recorded Python `3.15.2` (and prompt baseline `3.14.7`), whereas OpenJarvis requires `>=3.11,<3.14`. `LocalBackendProcessManager` enforces isolated Python 3.11–3.13 launch args and never mutates the host Python installation or auto-spawns background daemons.
4. **Honest Availability Reporting**: When disabled (`BACKEND_DISABLED`) or unreachable (`CONNECTION_REFUSED`), `checkHealth()` and `generate()` never synthesize fake model responses and never silently leak local prompts to cloud providers.
