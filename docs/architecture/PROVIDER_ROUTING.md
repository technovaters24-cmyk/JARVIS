# Provider Routing Architecture

**Implemented Module:** `src/main/services/routing/providerRouter.ts` (`ProviderRouter`)  
**Manager Facade:** `src/main/services/aiProviderManager.ts` (`AIProviderManager`)  
**Configuration Store:** `src/main/services/aiConfigService.ts` (`AIConfigService`)

---

## 1. Routing Capabilities

`ProviderRouter` unifies `gemini` (`GeminiProvider`), `groq` (`GroqProvider`), and `local` (`LocalAIProvider`) while preserving J.A.R.V.I.S. Desktop's multi-AI failover contract:

- **Manual Strict Selection**: When `autoFailover === false` or `explicitProvider` is supplied without `allowFallback: true`, `ProviderRouter` executes **only** the selected provider and returns a structured error if it fails—never switching providers silently.
- **Explicit Fallback (`autoFailover: true`)**: When `primaryProvider` fails due to missing key/readiness or eligible failures (`429`, `500`, `503`, timeout, quota, or local unavailability—excluding cloud auth errors `401`/`403` so bad API keys are reported honestly), `ProviderRouter` attempts the configured `backupProvider` **at most once** (no infinite retry loops).
- **Local-to-Cloud Privacy Boundary**: Inspired by OpenJarvis's `MultiEngine`, when `primaryProvider === 'local'`, failover to `gemini` or `groq` is **blocked by default** (`allowLocalToCloudFallback: false`) with `routingReason: 'local_to_cloud_fallback_blocked_for_privacy'`. Users must explicitly opt in to allow local prompts to escalate to cloud providers.
- **Clear Provider Reporting**: Every response (`AIResponse`) reports `provider`, `providerName`, `modelUsed`, `failoverOccurred`, `routingReason`, `attemptedProviders`, and structured error metadata forwarded onto `ChatMessage.metadata`.

---

## 2. Decision Flow

```mermaid
flowchart TD
    Start["ChatService / AIProviderManager.generateResponse()"] --> Select["Resolve primaryId\n(explicitProvider ?? config.primaryProvider)"]
    Select --> Ready{"Is primaryId ready?\n(Cloud API key OR local enabled + valid loopback)"}

    Ready -->|No| CheckFB1{"autoFailover == true\nand backup configured\nand privacy permits?"}
    CheckFB1 -->|Yes| ExecBackup1["Run backupProvider once"]
    CheckFB1 -->|No| ErrUnready["Return structured offline/privacy error\n(No silent switch)"]

    Ready -->|Yes| ExecPrim["Run primaryProvider once"]
    ExecPrim --> PrimOK{"Success?"}
    PrimOK -->|Yes| ReturnPrim["Return primary content\n(failoverOccurred = false)"]
    PrimOK -->|No| CheckTrigger{"Failover eligible?\n(429/500/503/timeout/local down)"}

    CheckTrigger -->|No| ReturnPrimErr["Return primary structuredError\n(e.g. AUTH_ERROR)"]
    CheckTrigger -->|Yes| CheckFB2{"autoFailover == true\nand backup configured\nand privacy permits?"}
    CheckFB2 -->|No| ReturnPrimErr
    CheckFB2 -->|Yes| ExecBackup2["Run backupProvider once"]
    ExecBackup2 --> BackupOK{"Success?"}
    BackupOK -->|Yes| ReturnFB["Return backup content\n(failoverOccurred = true)"]
    BackupOK -->|No| ReturnDual["Return dual-failure diagnostic"]
```

---

## 3. Compatibility Guarantees

- Existing `DEFAULT_CONFIG` remains `primaryProvider: 'gemini'`, `backupProvider: 'groq'`, `autoFailover: true`, `allowLocalToCloudFallback: false`, and `local.enabled: false`.
- `GeminiProvider` and `GroqProvider` retain their existing API request formats, 10-turn context window, single transient retry, and 15s `AbortController` timeouts.
- Cloud API keys stay exclusively in `CredentialStorageService` (`safeStorage` DPAPI) and are never requested for `'local'`.

---

## 4. Designed Future Extensions (Deferred)

- Complexity-weighted automatic routing (short queries -> Groq / local `qwen3.5:2b`; deep coding/analysis -> Gemini) modeled on OpenJarvis `HeuristicRouter`.
- Streaming token fan-out across IPC (`jarvis:chat:stream-chunk`).
