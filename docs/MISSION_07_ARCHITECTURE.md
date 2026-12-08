# Mission 07 Architecture & Repository Audit
## Cloud Brain Migration & Lightweight Windows Agent Architecture

**Audit Date:** 2026-12-08  
**Branch:** `mission-07/cloud-brain-windows-agent` (branched from `3ab153d`)  
**Target Laptop:** Dell 14 Plus DB14250 (Intel Core Ultra 7 256V, 16 GB RAM, Intel Arc 140V, Windows 11, Node 26.14.0 / Electron 35.7.5)

---

## 1. Repository Audit Summary

### Existing Components Reused
- **Electron Security Shell (`src/main/index.ts`, `src/preload/index.ts`, `index.html`)**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, and typed `window.jarvisAPI` via `contextBridge`.
- **DPAPI Credential Vault (`src/main/services/credentialStorageService.ts`)**: Encrypts persistent tokens/keys using Windows DPAPI (`safeStorage`) in Electron main.
- **IPC Validation Layer (`src/main/ipc/validation.ts`, `handlers.ts`)**: `assertTrustedIpcSender()`, `validateChatInput()`, `validateVoiceConfigPatch()`.
- **System Telemetry & Diagnostics (`src/main/services/systemService.ts`)**: Real CPU/RAM sampling via Node `os`.
- **HUD & Voice Foundations (`src/renderer/`)**: Arc Reactor HUD, `ActionApprovalModal.tsx`, `SettingsView.tsx`, real push-to-talk `voiceRuntime.ts` (`MediaRecorder` + `AnalyserNode`) and dual TTS profiles.

### Existing Functionality Modified or Scoped for Cloud-First Architecture
- **Cloud-Only Routing**: Previously `AIProviderManager` / `ProviderRouter` supported optional `local` LLM fallback. Under Mission 07's cloud-first architecture, `CloudBrainService` enforces **cloud-only inference** (single active cloud model, no local LLM fallback) for Cloud Brain sessions while keeping existing Gemini/Groq providers functional.
- **Permanent Memory Conflict Identified**: Earlier `SqliteMemoryStore` (`jarvis-memory.db`) stored permanent conversational history locally. Under Mission 07 fixed decisions (§3 & §10), permanent conversational memory is **cloud-only** (`ICloudMemoryClient`), while the lightweight Windows execution client keeps only temporary task execution state and short-lived ephemeral caches (existing `jarvis-memory.db` is left untouched on disk rather than deleted, and Cloud Brain tasks never write permanent conversation history to a local DB).
- **Separate Windows Background Agent**: Previously `DesktopAutomationService` ran only inside Electron's main process. Mission 07 extracts an independent **per-user Windows background worker** (`src/main/services/backgroundAgent/`) communicating over an authenticated **Windows Named Pipe** (`\\.\pipe\jarvis-bg-agent-...`) so local execution survives UI close and handles graceful cloud shutdown independently.

---

## 2. Target Cloud-First Architecture

```mermaid
flowchart LR
    subgraph Cloud ["Cloud Brain Infrastructure (Replaceable / On-Demand)"]
        Session["Cloud Session Host\n(ICloudHostingSessionProvider)"]
        Brain["Single Cloud AI Model\n(Hybrid Reasoning + Specialist Roles)"]
        CloudMem["Permanent Cloud Memory\n(Conversations, Facts, Tasks, RAG)"]
    end

    subgraph WinUser ["Windows 11 User Session (Unprivileged)"]
        subgraph ElectronUI ["Electron HUD (Main + Sandboxed Renderer)"]
            UI["React HUD + Approvals + Settings"]
            IPC["Typed Electron IPC (contextBridge)"]
            PipeClient["Authenticated Named Pipe Client"]
        end

        subgraph BgAgent ["Separate Background Agent Process"]
            ConnMgr["CloudConnectionManager\n(HTTPS + WSS + Heartbeat + Backoff)"]
            TaskEng["TaskExecutionEngine\n(10 States + Graceful Shutdown)"]
            Policy["AutonomyPolicyEngine\n(AUTOMATIC/CONDITIONAL/APPROVAL/PROHIBITED)"]
            Tools["LocalToolRegistry\n(File, App, System, Restricted Terminal, Browser)"]
        end
    end

    UI <-->|"window.jarvisAPI"| IPC
    IPC <-->|"Named Pipe + Per-Session Token"| PipeClient
    PipeClient <-->|"\\.\pipe\jarvis-bg-agent-..."| BgAgent
    ConnMgr <-->|"HTTPS + WSS (v1.0.0 Envelope)"| Session
    Session <--> Brain
    Brain <--> CloudMem
    ConnMgr --> TaskEng
    TaskEng --> Policy
    Policy --> Tools
```
