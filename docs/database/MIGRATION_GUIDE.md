# Legacy JSON to SQLite Migration Guide

Implemented in `SqliteMemoryStore.migrateFromJsonFiles(chatJsonPath, stateJsonPath)`.

## Idempotent Workflow

1. Checks `migrations` table for `'json_v1_import'`. If present, returns immediately (`alreadyMigrated: true`) with zero duplicates.
2. Detects `chat-messages.json` and `jarvis-memory-state.json` in `userData`.
3. If `jarvis-memory.db` already contains messages, creates a `VACUUM INTO` backup first.
4. Imports valid messages (`INSERT OR IGNORE`), user preferences, safe facts (re-checked via `containsSensitiveSecret`), and quarantined facts (preserved in `memory_quarantine`).
5. Records completion in `migrations` (`json_v1_import`).
6. **Retains original JSON files intact** for safety and rollback.

## Corrupt Database Recovery

If `PRAGMA quick_check` fails on startup, `SqliteMemoryStore.openAndInitialize()` backs up `jarvis-memory.db` to `jarvis-memory.db.corrupt-<timestamp>`, removes stale `-wal`/`-shm` sidecars, initializes a fresh schema cleanly, and records the recovery notice in `MemoryStoreStats.lastError`.
