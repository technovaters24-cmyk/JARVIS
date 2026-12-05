# Current J.A.R.V.I.S. Desktop Architecture (Mark IV)

**Inspected Workspace:** `p:\anti gravity\JArvis`  
**Stack:** Electron `^35.0.0`, React `^19.0.0`, TypeScript `^5.8.2`, Vite `^6.2.0`, Node.js `24.21.0` (`package.json`)

---

## 1. Process & Security Architecture

J.A.R.V.I.S. Desktop enforces strict Electron process isolation (`src/main/index.ts:17-22`):

| Setting | Configured Value | Enforcement Location |
|---|---|---|
| `contextIsolation` | `true` | `src/main/index.ts:18` |
| `nodeIntegration` | `false` | `src/main/index.ts:19` |
| `sandbox` | `true` | `src/main/index.ts:20` |
| `frame` | `false` (custom HUD titlebar) | `src/main/index.ts:14` |
| Content Security Policy | `default-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://fonts.gstatic.com data:; script-src 'self' 'unsafe-inline'; ...` | `index.html:7-10` |
| External Window Links | Only `http:`/`https:` via `shell.openExternal()`, new windows denied | `src/main/index.ts:34-39` |
| Single Instance & Summon | `app.requestSingleInstanceLock()` + `CommandOrControl+Shift+J` global shortcut | `src/main/index.ts:60-85` |

### Typed Preload Bridge (`src/preload/index.ts`, `src/shared/constants.ts`, `src/shared/types.ts`)
- Because `sandbox: true` prevents relative `require()` calls in preload, `src/preload/index.ts` inlines the 16 `IPC_CHANNELS` constants (`jarvis:window:*`, `jarvis:telemetry:*`, `jarvis:chat:*`, `jarvis:diagnostic:run`, `jarvis:app:info`, `jarvis:ai:*`).
- Exposes a strictly typed `window.jarvisAPI` (`JarvisAPI` interface in `src/shared/types.ts:108-132`) via `contextBridge.exposeInMainWorld('jarvisAPI', api)`.

---

## 2. Electron Main-Process Services (`src/main/`)

| Service | File | Responsibility |
|---|---|---|
| **IPC Registration** | `src/main/ipc/handlers.ts` | Registers `ipcMain.handle` endpoints, validates payload types (e.g. `typeof text === 'string'`), and pushes `TELEMETRY_STREAM` every 2000 ms. |
| **Credential Vault** | `src/main/services/credentialStorageService.ts` | Encrypts Gemini & Groq API keys into JSON v2 schema via Electron `safeStorage.encryptString()` (Windows DPAPI) stored in `%APPDATA%\jarvis-desktop\credentials.enc` (or `userData`). Caches keys in main-process memory only; returns masked previews (`abcd...wxyz`) to UI. |
| **AI Config** | `src/main/services/aiConfigService.ts` | Persists `ProviderConfig` (`primaryProvider: 'gemini'`, `backupProvider: 'groq'`, `autoFailover: true`, `geminiModel: 'gemini-3.8-flash'`, `groqModel: 'llama-3.3-70b-versatile'`) to `ai-config.json`. |
| **Provider Manager** | `src/main/services/aiProviderManager.ts` | Builds live system prompt with host telemetry (`getSystemInstruction()`), invokes primary provider, and fails over to backup on missing key or HTTP `429`/`500`/`503`/timeout. Falls back to an honest offline heuristic message if neither uplink is available. |
| **Providers** | `src/main/services/providers/{types,geminiProvider,groqProvider}.ts` | Implements `IAIProvider` over `fetch()` with 15s `AbortController` timeouts, last-10-turn history window, 1 retry on transient 503/network failures, `maxOutputTokens: 1024`, `temperature: 0.7`. |
| **Chat Service** | `src/main/services/chatService.ts` | Handles local slash commands (`/clear`, `/help`, `/diag`, `/diagnostics`), keeps bounded 16-turn `ConversationTurn[]` context and last-50 `ChatMessage[]` persisted in `chat-messages.json`. |
| **System Telemetry** | `src/main/services/systemService.ts` | Samples real CPU thread utilization and physical RAM via Node.js `os`, alongside explicitly flagged (`isRealHardware: false`) simulated battery/Arc Reactor flux metrics. |
| **Env Service** | `src/main/services/envService.ts` | Reads non-secret `.env` keys (`GEMINI_MODEL`, etc.) while explicitly skipping `GEMINI_API_KEY` and `GROQ_API_KEY` so secrets never bypass `safeStorage`. |

---

## 3. React Renderer HUD (`src/renderer/`)

- **Layout & Core (`App.tsx`, `components/core/ArcReactorCore.tsx`, `CoreStatusGreeting.tsx`)**: Animated canvas/CSS Arc Reactor core reacting to `CoreVisualState` (`'idle' | 'listening' | 'processing' | 'speaking'`).
- **Tactical Audio (`components/common/AudioSynthesizer.ts`)**: Web Audio API procedural UI sound effects (clicks, voice activation chimes, alerts).
- **Navigation & Views**: `LeftSidebar.tsx`, `ChatInterface.tsx`, `RightPanel.tsx` (CPU/RAM gauges, power flux, chronometer, DEFCON matrix), `MonitorView.tsx`, `ApplicationsView.tsx`, `DiagnosticsView.tsx`, `SettingsView.tsx`, and `BottomCommandBar.tsx` (command input + mic toggle UI).

---

## 4. Current Architectural Gaps Relative to Roadmap Goals

1. **No Streaming Responses**: `GeminiProvider` and `GroqProvider` wait for full `generateContent` / `chat/completions` completion before returning, delaying first token and preventing low-latency TTS pipelining.
2. **No Local Inference Fallback**: When offline or rate-limited on both Gemini and Groq, J.A.R.V.I.S. has no local Ollama / `llama.cpp` provider.
3. **Minimal Memory & Context Window**: `chat-messages.json` stores only the last 50 messages and passes the last 10–16 turns linearly—no durable fact extraction, semantic/FTS5 search, or persona/memory files.
4. **No Tool-Calling Loop or Automation Engine**: `ChatService` supports only 3 hardcoded slash directives; there is no structured tool registry, `LoopGuard`, or trusted allowlist + approval workflow.
5. **Voice Intelligence Not Yet Wired**: `BottomCommandBar.tsx` and `ArcReactorCore.tsx` already model `listening` and `speaking` states, but real `"Hey J.A.R.V.I.S."` wake-word spotting, VAD, STT, and dual-mode TTS (cinematic British vs. natural conversational) are not yet implemented.
6. **No Interaction Traces**: Latency and provider metadata are attached to individual `ChatMessage` objects in memory/JSON, without a queryable trace store (`traces.db`) or evaluation suite.
