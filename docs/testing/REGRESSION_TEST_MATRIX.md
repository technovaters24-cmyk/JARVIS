# Mission 06 Regression Test Matrix

| Feature Area | Verification Method | Status | Notes |
|---|---|---|---|
| Electron `contextIsolation`, `nodeIntegration`, `sandbox` | Static assertion (`tests/securityAndCredentials.test.ts`) | **PASS** | Unchanged in `src/main/index.ts`. |
| DPAPI Credential Isolation | Mock Electron `safeStorage` (`tests/securityAndCredentials.test.ts`) | **PASS** | Plaintext absent on disk; masked in UI status. |
| Gemini & Groq Request/Failover | Mock `fetch` & `ProviderRouter` (`tests/providerRouting.test.ts`) | **PASS (Mocked)** | Live API calls intentionally not executed. |
| Streaming + Cancellation | Mock SSE/NDJSON + `AbortController` (`tests/streaming.test.ts`) | **PASS (Mocked)** | Verified across Gemini, Groq, Local, and `ChatService`. |
| Local Backend Health & Timeout | Loopback `127.0.0.1:0` HTTP servers (`tests/localBackend.test.ts`) | **PASS (Mock Loopback)** | Redirects & oversized payloads blocked. |
| SQLite Persistence, FTS5, Migration | Real `node:sqlite` DB (`tests/sqliteMemory.test.ts`) | **PASS (Real Integration)** | Tested in both Node `26.14.0` and Electron `35.7.5`. |
| Push-to-Talk & Dual TTS | Mock STT + Build (`tests/voiceAndAutomation.test.ts`) | **PASS (Backend Mock + Build)** | Live mic/speaker hardware requires manual desktop run. |
| Trusted Automation & Approval Binding | `DesktopAutomationService` (`tests/voiceAndAutomation.test.ts`) | **PASS** | Parameter tampering & expired TTL rejected. |
