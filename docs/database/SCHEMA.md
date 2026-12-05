# SQLite Database Schema (`jarvis-memory.db`)

Location: `<app.getPath('userData')>/jarvis-memory.db` (`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;`).

## Tables

- **`conversations`**: `id TEXT PRIMARY KEY`, `title TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `metadata_json TEXT`
- **`messages`**: `id TEXT PRIMARY KEY`, `conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`, `sender TEXT NOT NULL`, `content TEXT NOT NULL`, `timestamp TEXT NOT NULL`, `msg_type TEXT`, `provider TEXT`, `model TEXT`, `metadata_json TEXT`, `seq INTEGER NOT NULL` (`idx_messages_conv_seq`)
- **`user_preferences`**: `id TEXT PRIMARY KEY`, `category TEXT NOT NULL`, `pref_key TEXT NOT NULL UNIQUE`, `value_json TEXT NOT NULL`, `trust_tier TEXT NOT NULL`, `source TEXT NOT NULL`, `updated_at TEXT NOT NULL`
- **`long_term_facts`**: `id TEXT PRIMARY KEY`, `content TEXT NOT NULL UNIQUE`, `category TEXT NOT NULL`, `source TEXT NOT NULL`, `trust_tier TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` (`idx_facts_trust`)
- **`long_term_facts_fts` (`FTS5`)**: `fact_id UNINDEXED`, `content`, `tokenize='porter unicode61'`
- **`memory_quarantine`**: `id TEXT PRIMARY KEY`, `suspicious_content TEXT NOT NULL`, `reason TEXT NOT NULL`, `source TEXT NOT NULL`, `created_at TEXT NOT NULL`, `review_status TEXT NOT NULL` (`idx_quarantine_status`)
- **`execution_traces`**: `trace_id TEXT PRIMARY KEY`, `agent_id TEXT NOT NULL`, `task_id TEXT NOT NULL`, `tool_name TEXT`, `execution_state TEXT NOT NULL`, `detail TEXT NOT NULL`, `timestamp TEXT NOT NULL`, `metadata_json TEXT` (`idx_traces_ts`)
- **`migrations`**: `name TEXT PRIMARY KEY`, `completed_at TEXT NOT NULL`, `details_json TEXT`
