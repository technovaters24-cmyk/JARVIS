# SQLite Memory Architecture

**Implemented Module:** `src/main/services/memory/sqliteMemoryStore.ts` (`SqliteMemoryStore`)  
**Database Engine:** Built-in `node:sqlite` (`DatabaseSync` verified in Electron `35.7.5` / Node `22.16.0` with **FTS5 + WAL**)  
**Fallback:** `JsonMemoryStore` (`src/main/services/memory/jsonMemoryStore.ts`) if `node:sqlite` fails to initialize

---

## 1. Runtime & Engine Evaluation

| Option | Electron 35.7.5 Compatibility | FTS5 Support | Windows Build / ABI Risk | Verdict |
|---|---|---|---|---|
| **`node:sqlite` (`DatabaseSync`)** | Built-in (`ElectronNode: 22.16.0`, `sqlite:true`) | **Verified (`fts5_ok: 1`)** | Zero (`node-gyp` / MSVC not required) | **Selected & Implemented** |
| **`better-sqlite3`** | Requires native ABI rebuild per Electron major | Yes | Requires MSVC C++ Build Tools + `electron-rebuild` | Deferred / Unneeded |
| **`sql.js` (WASM)** | Pure JS/WASM | Optional build | Higher RAM overhead for in-memory DB snapshots | Unneeded |

## 2. Contextual Retrieval Flow

See [sqlite-memory-pipeline.mmd](../diagrams/sqlite-memory-pipeline.mmd).

- `ChatService` calls `memoryStore.retriever.retrieveContext(cleanText, { limit: 4, includeQuarantined: false })`.
- `SqliteMemoryStore` executes BM25-ranked `FTS5` search (`porter unicode61`) over `long_term_facts_fts` (excluding `memory_quarantine`).
- Results are fenced in `<jarvis_reference_context executable="false">` so models treat memory strictly as passive reference data.
