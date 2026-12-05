# OpenJarvis Memory Architecture

**Inspected Files:**
- `src/openjarvis/prompt/builder.py` (`SystemPromptBuilder`, `PromptSection`)
- `src/openjarvis/memory/service.py` (`MemoryService`, `build_memory_service`)
- `src/openjarvis/memory/extractor.py` (`FactExtractor`)
- `src/openjarvis/memory/store.py` (`Fact`, `FactStore`, `LocalFactStore`, `TRUST_*`, `load_configured_facts`)
- `src/openjarvis/tools/memory_manage.py`, `user_profile_manage.py`
- `src/openjarvis/tools/storage/_stubs.py`, `sqlite.py`, `faiss_backend.py`, `bm25.py`, `colbert_backend.py`, `hybrid.py`, `knowledge_graph.py`, `chunking.py`, `ingest.py`, `context.py`

---

## 1. Three Distinct Memory Layers in OpenJarvis

A major finding from source inspection is that OpenJarvis does **not** use one monolithic memory engine. Instead, it separates memory into three complementary layers:

### Layer 1: Static Persona & Scratchpad Markdown Files (`SOUL.md`, `MEMORY.md`, `USER.md`)
- **Implementation**: `SystemPromptBuilder` (`src/openjarvis/prompt/builder.py`) and agent tools `MemoryManageTool` (`tools/memory_manage.py`) + `UserProfileManageTool` (`tools/user_profile_manage.py`).
- **How it works**:
  - `MemoryFilesConfig` points to `SOUL.md` (agent persona), `MEMORY.md` (explicit agent notes), and `USER.md` (user profile), either globally (`~/.openjarvis/`) or per named persona (`~/.openjarvis/personas/<name>/`).
  - `SystemPromptBuilder` reads these files as UTF-8, truncates them (`head_tail` 70%/20% or simple prefix), and places them in the **`frozen_prefix`** cache segment—separate from **`dynamic_suffix`** (`current_time`, `session_context`, `previous_state`)—so LLM prompt KV caches remain valid across turns.
  - Agents with `memory_manage` or `user_profile_manage` tools can `read`, `add`, `update`, or `remove` bullet lines directly in `MEMORY.md` / `USER.md`.
- **Limitation**: `MemoryManageTool` and `UserProfileManageTool` mutate Markdown files directly without the `InjectionScanner` or `LocalFactStore` quarantine workflow, creating a prompt-injection persistence vector if untrusted external text reaches an agent that has these tools enabled.

### Layer 2: Background Fact Extraction (`MemoryService` + `FactExtractor` + `LocalFactStore`)
- **What it does**: Automatically distills durable user facts from conversations without blocking chat latency.
- **How it works**:
  1. When `memory.enabled = true`, `MemoryService` (`memory/service.py`) starts a daemon thread (`memory-service`) with a bounded queue (`max_queue=256`) and subscribes to `EventType.CHAT_EXCHANGE_COMPLETED` on `EventBus`.
  2. `MemoryService._process()` first scans the raw `(user_text, assistant_text)` exchange via `InjectionScanner`. If `threat_level` is `high` or `critical` (`_blocks_exchange`), the entire exchange is dropped.
  3. Otherwise, `FactExtractor.extract()` (`memory/extractor.py`) invokes a configured small LLM (`memory.extraction_model` or active model, `temperature=0.0`, `max_tokens=512`) to extract up to 10 durable facts (<=200 chars each) as a JSON array (falling back to line parsing). Transport errors like `BrokenPipeError` degrade silently to `[]`.
  4. Each extracted fact is individually scanned again. Clean facts are saved with `trust=TRUST_AUTO` (`"auto"`), while flagged facts are quarantined with `trust=TRUST_UNTRUSTED` (`"untrusted"`).
  5. `LocalFactStore` (`memory/store.py`) persists facts as JSONL (`~/.openjarvis/memory_facts.jsonl`), deduping case-insensitively, capping at `max_facts=1000` (FIFO eviction), atomically rewriting via `tempfile.mkstemp` + `os.replace`, and serializing cross-process access with `msvcrt.locking` (Windows) or `fcntl.flock` (POSIX).
  6. `load_configured_facts()` and `inject_context()` filter out `TRUST_UNTRUSTED` facts (`fact.trusted_for_recall`). Quarantined facts stay inspectable for audit and require explicit human promotion (`promote_reviewed()` -> `TRUST_TRUSTED`).

### Layer 3: Document & Knowledge Retrieval (`tools/storage/`)
- **Interface**: `MemoryBackend` ABC (`tools/storage/_stubs.py`) with `store()`, `retrieve()`, `delete()`, `clear()`, returning `RetrievalResult(content, score, source, metadata)`.
- **Backends**:
  1. **`SQLiteMemory` (`tools/storage/sqlite.py`)**: FTS5 + BM25 ranking in `~/.openjarvis/memory.db`. **Critical finding**: despite docstrings calling it the `"zero-dependency default"`, lines 45–56 hard-require the compiled `openjarvis_rust` PyO3 extension and raise `MemoryBackendUnavailable` with **no pure-Python fallback**.
  2. **`FAISSMemory` (`faiss_backend.py`)**: Dense cosine similarity (`faiss.IndexFlatIP` + `SentenceTransformerEmbedder`, in-memory index with soft-delete tracking).
  3. **`BM25Memory` (`bm25.py`)**: Okapi BM25 via `rank-bm25`.
  4. **`ColBERTMemory` (`colbert_backend.py`)**: Late-interaction retrieval via `colbert-ai` + `torch`.
  5. **`HybridMemory` (`hybrid.py`)**: Combines a sparse and dense `MemoryBackend` using Reciprocal Rank Fusion (`RRF_score = sum(weight_i / (k + rank_i))`, `k=60`, `fetch_k = top_k * 3`).
  6. **`KnowledgeGraphMemory` (`knowledge_graph.py`)**: SQLite `entities` + `relations` tables (`knowledge_graph.db`) with `LIKE` search and neighbor traversal. Note: its `store()`/`retrieve()` signature (`store(key, content)`) actually diverges from `MemoryBackend.store(content, *, source, metadata)`.
- **Context Injection (`tools/storage/context.py`)**: `inject_context()` retrieves `top_k=5` documents, filters out untrusted metadata tiers (`RECALLABLE_TRUST_TIERS`), reserves up to half of `max_context_tokens=2048` for recent facts (unless a single top document needs the full budget), and merges everything into the single leading `Role.SYSTEM` message.

---

## 2. Recommended Memory Architecture for J.A.R.V.I.S. Desktop

J.A.R.V.I.S. currently stores only the last 50 UI messages in `chat-messages.json` and sends the last 10–16 turns to Gemini/Groq (`src/main/services/chatService.ts`, `geminiProvider.ts`, `groqProvider.ts`).

### Recommended Starting Point: Single Local SQLite Database (`jarvis-memory.db` via `better-sqlite3` or Node SQLite / Sidecar)
Start with **SQLite + FTS5** inside the Electron main process (or sidecar if Python memory is enabled), using 4 clean tables:
1. `conversations` & `messages`: Replaces flat `chat-messages.json` truncation with searchable, bounded conversation history.
2. `facts` (with `trust_tier`: `'trusted' | 'auto' | 'quarantined'`, `source_message_id`, `confidence`, `created_at`): Adopts OpenJarvis's **background `FactExtractor` + quarantine model** without requiring `openjarvis_rust` or JSONL full-file rewrites.
3. `documents` + `documents_fts` (FTS5 `porter unicode61`): Indexes user-approved local notes/docs (`chunk_size=512`, `overlap=64`).
4. **Persona files (`SOUL.md`, `USER.md`)**: Keep J.A.R.V.I.S. persona and user preferences editable in `userData` and injected into the **frozen system prefix** (preserving Gemini/Groq prompt caching) alongside live OS telemetry.

### Evaluating Alternatives as Requirements Grow
| Option | Strengths | Trade-offs on Dell 14 Plus (16 GB RAM) | Verdict |
|---|---|---|---|
| **SQLite + FTS5 (Starting Point)** | Zero external daemon, ACID transactions, <20 MB RAM, instant startup, native Electron/Python support | Lexical/BM25 matching only; misses pure semantic paraphrases | **Phase 1 Default** |
| **SQLite + `sqlite-vec` + Local MiniLM / Ollama Embeddings** | Hybrid FTS5 + dense vector RRF in one `.db` file (~100–300 MB RAM for `all-MiniLM-L6-v2` or `nomic-embed-text`) | Adds ~150–300 MB RAM and embedding step on ingest | **Phase 2 Upgrade** |
| **FAISS (`faiss-cpu`)** | Fast dense search | In-memory index requires serialization & extra Python deps (`numpy` issues on Py 3.14) | Skip unless scaling >100k chunks |
| **ColBERTv2 (`colbert-ai`)** | High-accuracy late interaction | Pulls PyTorch + heavy GPU/RAM overhead; impractical on 16 GB laptop without discrete GPU | **Not Recommended** |
| **Knowledge Graph (`knowledge_graph.py`)** | Explicit entity-relation queries | Extraction overhead + schema drift risk | Optional later add-on for projects/contacts |
