# Mission 06 Test & Verification Results

**Date:** 2026-12-05  
**Branch:** `mission-06/intelligence-voice-memory`  
**Observed Runtime:** Windows 11, Electron `35.7.5` (Node `22.16.0`, `node:sqlite` + `FTS5` verified), host Node `v26.14.0`, Python `3.15.2`

---

## 1. Automated Suite (`npm test`)

Command: `npm test` (`tsc -p tsconfig.test.json && node --test dist/test-build/tests/*.test.js`)  
**Result:** **37 / 37 tests passed across 14 suites** (`0` failed, `0` skipped, `~317.5 ms`).

| Test Suite | Test Type | Scope Verified | Result |
|---|---|---|---|
| `tests/localBackend.test.ts` | Unit + Mock Loopback HTTP (`127.0.0.1:0`) | Loopback validation, Ollama `/api/tags`+`/api/chat`, Sidecar bearer auth, `CONNECTION_REFUSED`, `TIMEOUT`, SSE streaming | **9 / 9 PASS** |
| `tests/providerRouting.test.ts` | Unit + Mock Fetch + Mock Providers | Gemini & Groq compatibility, strict manual selection, explicit `429` failover, `local -> cloud` privacy boundary | **6 / 6 PASS** |
| `tests/streaming.test.ts` | Unit + Mock Fetch + Mock Loopback HTTP | Gemini/Groq/Local SSE & NDJSON streaming, `AbortController` cancellation, no mid-stream stitching, duplicate `requestId` rejection | **5 / 5 PASS** |
| `tests/sqliteMemory.test.ts` | **Real SQLite Integration (`node:sqlite` + `FTS5`)** | `jarvis-memory.db` creation, restart persistence, FTS5 search, secret rejection, quarantine, idempotent JSON migration, backup, corrupt DB recovery | **3 / 3 PASS** |
| `tests/memoryAndAgents.test.ts` | Unit + Temp Disk | `JsonMemoryStore` fallback, `LoopGuard` identical + ping-pong cycles, `AllowlistToolRegistry`, `ActionPolicyGate` | **4 / 4 PASS** |
| `tests/voiceAndAutomation.test.ts` | Unit + Mock Fetch | Audio bounds, Groq Whisper STT mock, `HonestLocalWakeWordAdapter`, allowlisted/forbidden actions, parameter-bound & TTL approval invalidation, trace redaction | **4 / 4 PASS** |
| `tests/securityAndCredentials.test.ts` | Static Scan + Mock Electron Harness | `contextIsolation`/`nodeIntegration`/`sandbox` preserved, renderer credential isolation, DPAPI mock vault, IPC sender/payload validation, redirect & OOM guards | **6 / 6 PASS** |

---

## 2. Build & Runtime Probes

- **`npm run build`** (`tsc -p tsconfig.node.json && vite build`): **PASSED (`0` errors)** — Vite built 2170 modules.
- **Electron 35.7.5 `node:sqlite` + `FTS5` Probe**: `ElectronNode:22.16.0 sqlite:true`, `fts5_ok: 1` (**PASS**).
- **Windows SAPI Voice Probe**: `Microsoft David Desktop (en-US)`, `Microsoft Zira Desktop (en-US)` — no `en-GB` installed on host.
- **Live Cloud / Local LLM / Hardware Mic UI Tests**: **NOT RUN** (no live API quota spent; no Ollama/Python 3.13 sidecar installed; no interactive GUI click-through session run).
