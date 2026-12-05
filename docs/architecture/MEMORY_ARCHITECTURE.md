# Memory System Architecture & SQLite Evaluation

**Implemented Foundation:** `src/main/services/memory/{types.ts,safety.ts,jsonMemoryStore.ts,index.ts}`  
**Compatibility Integration:** `src/main/services/chatService.ts` (`getMemoryStore()`)

---

## 1. Four-Responsibility Memory Design

Following Mission 04 findings (where OpenJarvis cleanly separates persona files, quarantined fact extraction, and document storage), `IMemoryStore` cleanly separates four concerns:

1. **`IConversationMemory`**: Preserves UI chat messages (`chat-messages.json`, max 50 messages) and bounded multi-turn model context (`ConversationTurn[]`, max 16 turns, excluding `'warning'` error notices).
2. **`IPreferenceMemory`**: Stores explicit non-secret user preferences (`preferredFormOfAddress`, `voiceMode`, `preferredResponseVerbosity`, `allowAutoFactExtraction`).
3. **`ILongTermMemory`**: Stores structured facts (`MemoryFact`) with strict provenance and trust tiers (`trusted` | `auto` | `quarantined`).
4. **`IContextRetriever`**: Queries long-term memory returning scored `RetrievedContextItem[]` objects always tagged `executable: false` (passive reference context only).

---

## 2. Security & Anti-Poisoning Controls (`safety.ts`)

- **No Silent Secret Collection (`containsSensitiveSecret`)**: Rejects saving any string matching common key formats (`AIza...`, `gsk_...`, `sk-...`, `ghp_...`, `Bearer ...`, private key blocks).
- **Injection Quarantine (`detectSuspiciousMemoryDirective`)**: Directives matching prompt-override or execution phrases (`ignore previous instructions`, `<system>`, `shell_exec`, `powershell -enc`, `disable sandbox`) are quarantined with `trustTier: 'quarantined'`, excluded from `listFacts()` and `retrieveContext()`, and blocked from promotion via `promoteFact()`.
- **Non-Executable Retrieval**: Retrieved context items carry `executable: false` and are never executed as commands or tool calls.

---

## 3. SQLite Evaluation vs. Minimal JSON Foundation

| Storage Option | Pros for J.A.R.V.I.S. Desktop | Cons / Constraints on Windows 11 + Electron 35 | Decision |
|---|---|---|---|
| **`JsonMemoryStore` (`chat-messages.json` + `jarvis-memory-state.json`)** | Zero native dependencies, 100% compatible with existing `ChatService`, instant build under Electron 35 & Node 26 | Linear scan retrieval, capped history (50 messages / 250 facts) | **Implemented in Mission 05** |
| **SQLite + FTS5 (`better-sqlite3` or Node SQLite)** | ACID transactions, sub-millisecond BM25 full-text search across thousands of turns & docs, <20 MB RAM | Native addon (`better-sqlite3`) requires Electron ABI rebuild / MSVC C++ Build Tools; Electron 35 bundles older Chromium Node than standalone Node `26.14.0` where `node:sqlite` exists | **Recommended for Mission 06** behind the already-built `IMemoryStore` interface |
| **OpenJarvis `SQLiteMemory` (`openjarvis_rust`)** | Hybrid RRF + Rust FTS5 | Hard-requires Python 3.11–3.13 + Rust + MSVC toolchain | **Deferred** (sidecar-only if OpenJarvis sidecar is enabled) |

---

## 4. Remaining Work

- Implement `SqliteMemoryStore` conforming to `IMemoryStore` once native Electron ABI packaging (`electron-rebuild` or pure WASM SQLite evaluation) is verified.
- Add opt-in UI toggle and approval flow in Settings before enabling automated `FactExtractor` summarization.
