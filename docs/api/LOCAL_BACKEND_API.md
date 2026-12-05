# Local Backend & IPC API Contract

This document defines the HTTP loopback contract implemented by `OpenJarvisLocalBackend` (`src/main/services/localBackend/openJarvisLocalBackend.ts`) and the typed Electron IPC additions in `src/shared/constants.ts`, `src/shared/types.ts`, and `src/preload/index.ts`.

---

## 1. Local Loopback HTTP Protocol Contract

All local HTTP communication is restricted by `isLoopbackHostname()` (`127.0.0.1`, `localhost`, `::1`, `[::1]`) on `http:` / `https:`. Non-loopback URLs (including `0.0.0.0`) fail immediately with `NON_LOOPBACK_REJECTED` / `INVALID_CONFIG`.

### Backend Profiles

| Kind | Health Check Endpoint | Models Endpoint | Chat Generation Endpoint | Auth Header |
|---|---|---|---|---|
| `ollama` | `GET /api/tags` | `GET /api/tags` | `POST /api/chat` (`stream: false \| true`) | Optional `Authorization: Bearer <sidecarToken>` |
| `openjarvis_sidecar` | `GET /health` | `GET /v1/models` | `POST /v1/chat/completions` (`stream: false \| true`) | `Authorization: Bearer <sidecarToken>` (recommended) |
| `openai_compat` | `GET /v1/models` | `GET /v1/models` | `POST /v1/chat/completions` (`stream: false \| true`) | Optional `Authorization: Bearer <sidecarToken>` |

### Configuration Options (`LocalBackendConfig`)

```typescript
export interface LocalBackendConfig {
  enabled: boolean; // default: false
  kind: 'ollama' | 'openjarvis_sidecar' | 'openai_compat'; // default: 'ollama'
  baseUrl: string; // default: 'http://127.0.0.1:11434'
  model: string; // default: 'qwen3.5:2b'
  timeoutMs: number; // valid range: 1000..120000, default: 20000
  sidecarToken?: string;
}
```

### Health Response (`LocalBackendHealth`)

```typescript
export interface LocalBackendHealth {
  available: boolean;
  kind: LocalBackendKind;
  baseUrl: string;
  latencyMs: number;
  models: string[];
  activeModel: string;
  checkedAt: string;
  error?: string;
  errorCode?: string;
}
```

### Structured Errors (`LocalBackendErrorCode`)

- `BACKEND_DISABLED`: `local.enabled === false` (zero network requests issued)
- `INVALID_CONFIG`: Invalid model name, kind, timeout, or URL syntax
- `NON_LOOPBACK_REJECTED`: Non-loopback host (`0.0.0.0`, LAN IP, external domain)
- `CONNECTION_REFUSED`: Target port unreachable or refused connection
- `TIMEOUT`: `AbortController` aborted request after configured `timeoutMs`
- `MODEL_NOT_FOUND`: HTTP 404 from local runtime
- `AUTH_ERROR`: HTTP 401/403 from local runtime
- `HTTP_ERROR`: Other HTTP 4xx/5xx error (`retryable: status >= 500`)
- `MALFORMED_RESPONSE`: Non-JSON or missing text payload

---

## 2. Typed Electron IPC Extensions (`window.jarvisAPI`)

| Channel | Preload Method | Request / Validation | Response |
|---|---|---|---|
| `jarvis:local:health` | `checkLocalBackendHealth()` | None | `Promise<LocalBackendHealth>` |
| `jarvis:ai:status` | `getAIStatus()` | None | `MultiAIStatus` with `providers.local` status (`LOOPBACK_CONFIG` / `NONE`, never cloud secrets) |
| `jarvis:ai:set-config` | `setAIConfig(config)` | Validates `local` loopback config cleanly; rejects non-loopback `baseUrl` | Updated `ProviderConfig` |
| `jarvis:ai:set-key` | `setApiKey(provider, key)` | Accepts `'gemini' \| 'groq'` only; rejects `'local'` | `SetKeyResult` |
| `jarvis:ai:delete-key` | `deleteApiKey(provider)` | Accepts `'gemini' \| 'groq'` only | `boolean` |
| `jarvis:ai:test-provider` | `testProvider(provider)` | `'gemini' \| 'groq' \| 'local'` | `TestProviderResult` |
