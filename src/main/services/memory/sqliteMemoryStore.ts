import * as fs from 'fs';
import * as path from 'path';
import type { ChatMessage } from '../../../shared/types';
import type { ConversationTurn } from '../providers/types';
import {
  DEFAULT_USER_PREFERENCES,
  type AddFactInput,
  type AddFactResult,
  type ExecutionTraceEntry,
  type IContextRetriever,
  type IConversationMemory,
  type ILongTermMemory,
  type IMemoryStore,
  type IPreferenceMemory,
  type MemoryFact,
  type MemoryStoreStats,
  type QuarantinedMemoryRecord,
  type RetrieveContextOptions,
  type RetrievedContextItem,
  type UserPreferences,
} from './types';
import {
  containsSensitiveSecret,
  detectSuspiciousMemoryDirective,
  redactSensitiveText,
} from './safety';

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  };
  close(): void;
};

function loadDatabaseSync(): new (path: string) => SqliteDb {
  // Loaded dynamically so fallback/typechecks stay clean across environments
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sqlite = require('node:sqlite') as { DatabaseSync: new (path: string) => SqliteDb };
  return sqlite.DatabaseSync;
}

function buildFtsQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

export interface SqliteMemoryStoreOptions {
  baseDir: string;
  dbFileName?: string;
}

const DEFAULT_CONVERSATION_ID = 'default-session';

export class SqliteMemoryStore implements IMemoryStore {
  public readonly dbPath: string;
  private readonly baseDir: string;
  private db: SqliteDb;
  private fts5Enabled = false;
  private lastError: string | undefined;

  public readonly conversation: IConversationMemory;
  public readonly preferences: IPreferenceMemory;
  public readonly longTerm: ILongTermMemory;
  public readonly retriever: IContextRetriever;

  constructor(options: SqliteMemoryStoreOptions) {
    this.baseDir = options.baseDir;
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
    this.dbPath = path.join(this.baseDir, options.dbFileName || 'jarvis-memory.db');
    this.db = this.openAndInitialize();

    this.conversation = {
      getSavedMessages: () => {
        const rows = this.db
          .prepare(
            `SELECT id, sender, content, timestamp, msg_type, metadata_json
             FROM messages WHERE conversation_id = ? ORDER BY seq ASC`
          )
          .all(DEFAULT_CONVERSATION_ID);
        return rows.map((r) => ({
          id: String(r.id),
          sender: r.sender as 'user' | 'jarvis',
          content: String(r.content),
          timestamp: String(r.timestamp),
          type: (r.msg_type as ChatMessage['type']) || undefined,
          metadata: r.metadata_json ? JSON.parse(String(r.metadata_json)) : undefined,
        }));
      },

      getConversationTurns: (maxTurns = 16): ConversationTurn[] => {
        const messages = this.conversation.getSavedMessages();
        const turns: ConversationTurn[] = [];
        for (const msg of messages.slice(-maxTurns)) {
          if (msg.sender === 'user') {
            turns.push({ role: 'user', text: msg.content });
          } else if (
            msg.sender === 'jarvis' &&
            msg.type !== 'diagnostic' &&
            msg.type !== 'protocol' &&
            msg.type !== 'warning'
          ) {
            turns.push({ role: 'model', text: msg.content });
          }
        }
        return turns;
      },

      appendMessages: (messages: ChatMessage[]) => {
        const now = new Date().toISOString();
        this.ensureDefaultConversation(now);
        const row = this.db
          .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE conversation_id = ?`)
          .get(DEFAULT_CONVERSATION_ID);
        let nextSeq = Number(row?.max_seq ?? 0);

        const insertStmt = this.db.prepare(
          `INSERT OR IGNORE INTO messages
           (id, conversation_id, sender, content, timestamp, msg_type, provider, model, metadata_json, seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        this.db.exec('BEGIN IMMEDIATE');
        try {
          for (const msg of messages) {
            nextSeq += 1;
            insertStmt.run(
              msg.id,
              DEFAULT_CONVERSATION_ID,
              msg.sender,
              msg.content,
              msg.timestamp,
              msg.type ?? null,
              msg.metadata?.provider ?? null,
              msg.metadata?.modelUsed ?? null,
              msg.metadata ? JSON.stringify(msg.metadata) : null,
              nextSeq
            );
          }
          this.db
            .prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`)
            .run(now, DEFAULT_CONVERSATION_ID);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
      },

      clear: () => {
        this.db.prepare(`DELETE FROM messages WHERE conversation_id = ?`).run(DEFAULT_CONVERSATION_ID);
      },
    };

    this.preferences = {
      getPreferences: (): UserPreferences => {
        const rows = this.db
          .prepare(`SELECT pref_key, value_json, updated_at FROM user_preferences`)
          .all();
        const result: Record<string, unknown> = {
          ...DEFAULT_USER_PREFERENCES,
          updatedAt: new Date(0).toISOString(),
        };
        let latest = result.updatedAt as string;
        for (const row of rows) {
          const k = String(row.pref_key);
          try {
            result[k] = JSON.parse(String(row.value_json));
            const upd = String(row.updated_at);
            if (upd > latest) latest = upd;
          } catch {
            // ignore malformed preference
          }
        }
        result.updatedAt = latest;
        return result as unknown as UserPreferences;
      },

      updatePreferences: (partial) => {
        if (partial.preferredFormOfAddress !== undefined) {
          const clean = partial.preferredFormOfAddress.trim().slice(0, 64);
          if (!clean || containsSensitiveSecret(clean)) {
            throw new Error('Invalid or sensitive preferredFormOfAddress rejected.');
          }
          partial = { ...partial, preferredFormOfAddress: clean };
        }

        const now = new Date().toISOString();
        const upsert = this.db.prepare(
          `INSERT INTO user_preferences (id, category, pref_key, value_json, trust_tier, source, updated_at)
           VALUES (?, 'user', ?, ?, 'trusted', 'user_explicit', ?)
           ON CONFLICT(pref_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
        );

        this.db.exec('BEGIN IMMEDIATE');
        try {
          for (const [k, v] of Object.entries(partial)) {
            if (v === undefined) continue;
            upsert.run(`pref-${k}`, k, JSON.stringify(v), now);
          }
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
        return this.preferences.getPreferences();
      },

      resetPreferences: () => {
        this.db.exec('DELETE FROM user_preferences');
        return this.preferences.updatePreferences({ ...DEFAULT_USER_PREFERENCES });
      },
    };

    this.longTerm = {
      addFact: (input: AddFactInput): AddFactResult => {
        const trimmed = input.content.trim();
        if (!trimmed) {
          return { accepted: false, rejectedReason: 'Fact content cannot be empty.' };
        }
        if (containsSensitiveSecret(trimmed)) {
          return {
            accepted: false,
            rejectedReason: 'Sensitive API keys or private credentials cannot be stored in memory.',
          };
        }

        const suspiciousReason = detectSuspiciousMemoryDirective(trimmed);
        const now = new Date().toISOString();

        if (suspiciousReason) {
          const qId = `quar-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          this.db
            .prepare(
              `INSERT INTO memory_quarantine (id, suspicious_content, reason, source, created_at, review_status)
               VALUES (?, ?, ?, ?, ?, 'pending')`
            )
            .run(qId, trimmed.slice(0, 500), suspiciousReason, input.source ?? 'assistant_extracted', now);

          return {
            accepted: true,
            fact: {
              id: qId,
              content: trimmed.slice(0, 300),
              category: input.category ?? 'context',
              trustTier: 'quarantined',
              source: input.source ?? 'assistant_extracted',
              createdAt: now,
              quarantineReason: suspiciousReason,
            },
          };
        }

        const existing = this.db
          .prepare(`SELECT id, content, category, source, trust_tier, created_at FROM long_term_facts WHERE lower(content) = lower(?)`)
          .get(trimmed);
        if (existing) {
          return {
            accepted: true,
            fact: {
              id: String(existing.id),
              content: String(existing.content),
              category: existing.category as MemoryFact['category'],
              trustTier: existing.trust_tier as MemoryFact['trustTier'],
              source: existing.source as MemoryFact['source'],
              createdAt: String(existing.created_at),
            },
          };
        }

        const trustTier =
          input.explicitUserTrust && input.source === 'user_explicit' ? 'trusted' : 'auto';
        const factId = `fact-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const boundedContent = trimmed.slice(0, 300);
        const category = input.category ?? 'context';
        const source = input.source ?? 'user_explicit';

        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db
            .prepare(
              `INSERT INTO long_term_facts (id, content, category, source, trust_tier, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(factId, boundedContent, category, source, trustTier, now, now);
          if (this.fts5Enabled) {
            this.db
              .prepare(`INSERT INTO long_term_facts_fts (fact_id, content) VALUES (?, ?)`)
              .run(factId, boundedContent);
          }
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }

        return {
          accepted: true,
          fact: {
            id: factId,
            content: boundedContent,
            category,
            trustTier,
            source,
            createdAt: now,
          },
        };
      },

      listFacts: (options) => {
        const rows = this.db
          .prepare(
            `SELECT id, content, category, source, trust_tier, created_at
             FROM long_term_facts ORDER BY created_at DESC`
          )
          .all();
        const facts: MemoryFact[] = rows.map((r) => ({
          id: String(r.id),
          content: String(r.content),
          category: r.category as MemoryFact['category'],
          trustTier: r.trust_tier as MemoryFact['trustTier'],
          source: r.source as MemoryFact['source'],
          createdAt: String(r.created_at),
        }));

        if (options?.includeQuarantined) {
          const qRows = this.listQuarantined();
          for (const q of qRows) {
            facts.push({
              id: q.id,
              content: q.suspiciousContent,
              category: 'context',
              trustTier: 'quarantined',
              source: q.source as MemoryFact['source'],
              createdAt: q.createdAt,
              quarantineReason: q.reason,
            });
          }
        }
        return facts;
      },

      promoteFact: (factId: string) => {
        const qRow = this.db
          .prepare(`SELECT id FROM memory_quarantine WHERE id = ?`)
          .get(factId);
        if (qRow) {
          // Quarantined directives cannot be blindly promoted into trusted facts
          return false;
        }
        const res = this.db
          .prepare(`UPDATE long_term_facts SET trust_tier = 'trusted', updated_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), factId);
        return Number(res.changes) > 0;
      },

      removeFact: (factId: string) => {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          const res = this.db.prepare(`DELETE FROM long_term_facts WHERE id = ?`).run(factId);
          if (this.fts5Enabled) {
            this.db.prepare(`DELETE FROM long_term_facts_fts WHERE fact_id = ?`).run(factId);
          }
          this.db.exec('COMMIT');
          return Number(res.changes) > 0;
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
      },
    };

    this.retriever = {
      retrieveContext: (query: string, options?: RetrieveContextOptions): RetrievedContextItem[] => {
        const limit = Math.max(0, options?.limit ?? 5);
        if (!query.trim() || limit === 0) return [];

        if (this.fts5Enabled) {
          const ftsQuery = buildFtsQuery(query);
          if (!ftsQuery) return [];
          const rows = this.db
            .prepare(
              `SELECT f.id, f.content, f.trust_tier, bm25(long_term_facts_fts) AS rank
               FROM long_term_facts_fts fts
               JOIN long_term_facts f ON f.id = fts.fact_id
               WHERE long_term_facts_fts MATCH ?
               ORDER BY rank ASC
               LIMIT ?`
            )
            .all(ftsQuery, limit);

          return rows.map((r) => ({
            id: String(r.id),
            sourceType: 'long_term_fact' as const,
            content: String(r.content),
            score: Number((1 / (1 + Math.abs(Number(r.rank ?? 0)))).toFixed(3)),
            trustTier: r.trust_tier as MemoryFact['trustTier'],
            executable: false,
          }));
        }

        const tokens = query
          .toLowerCase()
          .split(/[^a-z0-9_]+/)
          .filter((t) => t.length >= 2);
        if (tokens.length === 0) return [];
        const facts = this.longTerm.listFacts();
        const scored: RetrievedContextItem[] = [];
        for (const fact of facts) {
          const low = fact.content.toLowerCase();
          const hits = tokens.filter((t) => low.includes(t)).length;
          if (hits > 0) {
            scored.push({
              id: fact.id,
              sourceType: 'long_term_fact',
              content: fact.content,
              score: Number((hits / tokens.length).toFixed(3)),
              trustTier: fact.trustTier,
              executable: false,
            });
          }
        }
        return scored.sort((a, b) => b.score - a.score).slice(0, limit);
      },
    };
  }

  private openAndInitialize(): SqliteDb {
    const DatabaseSync = loadDatabaseSync();
    let db: SqliteDb | undefined;

    try {
      db = new DatabaseSync(this.dbPath);
      const check = db.prepare('PRAGMA quick_check').get();
      const status = String(Object.values(check || {})[0] || '');
      if (status.toLowerCase() !== 'ok') {
        throw new Error(`SQLite quick_check failed: ${status}`);
      }
    } catch (err: any) {
      this.lastError = `Recovered from corrupt/unreadable SQLite file: ${err?.message || 'unknown'}`;
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
      try {
        if (fs.existsSync(this.dbPath)) {
          fs.copyFileSync(this.dbPath, `${this.dbPath}.corrupt-${Date.now()}`);
          fs.unlinkSync(this.dbPath);
        }
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(`${this.dbPath}${suffix}`)) {
            fs.unlinkSync(`${this.dbPath}${suffix}`);
          }
        }
      } catch {
        // ignore backup failure
      }
      db = new DatabaseSync(this.dbPath);
    }

    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        metadata_json TEXT
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        msg_type TEXT,
        provider TEXT,
        model TEXT,
        metadata_json TEXT,
        seq INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq);

      CREATE TABLE IF NOT EXISTS user_preferences (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        pref_key TEXT NOT NULL UNIQUE,
        value_json TEXT NOT NULL,
        trust_tier TEXT NOT NULL,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS long_term_facts (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL,
        source TEXT NOT NULL,
        trust_tier TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_facts_trust ON long_term_facts(trust_tier);

      CREATE TABLE IF NOT EXISTS memory_quarantine (
        id TEXT PRIMARY KEY,
        suspicious_content TEXT NOT NULL,
        reason TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        review_status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quarantine_status ON memory_quarantine(review_status);

      CREATE TABLE IF NOT EXISTS execution_traces (
        trace_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        tool_name TEXT,
        execution_state TEXT NOT NULL,
        detail TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        metadata_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_traces_ts ON execution_traces(timestamp);

      CREATE TABLE IF NOT EXISTS migrations (
        name TEXT PRIMARY KEY,
        completed_at TEXT NOT NULL,
        details_json TEXT
      );
    `);

    try {
      db.exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS long_term_facts_fts USING fts5(fact_id UNINDEXED, content, tokenize='porter unicode61')`
      );
      this.fts5Enabled = true;
    } catch {
      this.fts5Enabled = false;
    }

    return db;
  }

  private ensureDefaultConversation(now: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at)
         VALUES (?, 'J.A.R.V.I.S. Primary Session', ?, ?)`
      )
      .run(DEFAULT_CONVERSATION_ID, now, now);
  }

  public listQuarantined(): QuarantinedMemoryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, suspicious_content, reason, source, created_at, review_status
         FROM memory_quarantine WHERE review_status = 'pending' ORDER BY created_at DESC`
      )
      .all();
    return rows.map((r) => ({
      id: String(r.id),
      suspiciousContent: String(r.suspicious_content),
      reason: String(r.reason),
      source: String(r.source),
      createdAt: String(r.created_at),
      reviewStatus: r.review_status as 'pending' | 'dismissed',
    }));
  }

  public dismissQuarantined(id: string): boolean {
    const res = this.db
      .prepare(`UPDATE memory_quarantine SET review_status = 'dismissed' WHERE id = ?`)
      .run(id);
    return Number(res.changes) > 0;
  }

  public recordTrace(entry: ExecutionTraceEntry): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO execution_traces
         (trace_id, agent_id, task_id, tool_name, execution_state, detail, timestamp, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.traceId,
        entry.agentId,
        entry.taskId,
        entry.toolName ?? null,
        entry.executionState,
        redactSensitiveText(entry.detail),
        entry.timestamp,
        entry.metadata ? redactSensitiveText(JSON.stringify(entry.metadata)) : null
      );
  }

  public listRecentTraces(limit = 50): ExecutionTraceEntry[] {
    const rows = this.db
      .prepare(
        `SELECT trace_id, agent_id, task_id, tool_name, execution_state, detail, timestamp, metadata_json
         FROM execution_traces ORDER BY timestamp DESC LIMIT ?`
      )
      .all(limit);
    return rows.map((r) => ({
      traceId: String(r.trace_id),
      agentId: String(r.agent_id),
      taskId: String(r.task_id),
      toolName: r.tool_name ? String(r.tool_name) : undefined,
      executionState: String(r.execution_state),
      detail: String(r.detail),
      timestamp: String(r.timestamp),
      metadata: r.metadata_json ? JSON.parse(String(r.metadata_json)) : undefined,
    }));
  }

  public getStats(): MemoryStoreStats {
    const convCount = Number(
      this.db.prepare(`SELECT COUNT(*) AS c FROM conversations`).get()?.c ?? 0
    );
    const msgCount = Number(
      this.db.prepare(`SELECT COUNT(*) AS c FROM messages`).get()?.c ?? 0
    );
    const factCount = Number(
      this.db.prepare(`SELECT COUNT(*) AS c FROM long_term_facts`).get()?.c ?? 0
    );
    const quarCount = Number(
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM memory_quarantine WHERE review_status = 'pending'`)
        .get()?.c ?? 0
    );
    const traceCount = Number(
      this.db.prepare(`SELECT COUNT(*) AS c FROM execution_traces`).get()?.c ?? 0
    );
    const migrated = Boolean(
      this.db.prepare(`SELECT name FROM migrations WHERE name = 'json_v1_import'`).get()
    );

    return {
      engine: 'sqlite_fts5',
      available: true,
      dbPath: this.dbPath,
      conversationCount: convCount,
      messageCount: msgCount,
      factCount,
      quarantinedCount: quarCount,
      traceCount,
      migrationCompleted: migrated,
      fts5Enabled: this.fts5Enabled,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  public exportBackup(targetPath?: string): string {
    const dest =
      targetPath ||
      path.join(
        this.baseDir,
        `jarvis-memory-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`
      );
    const escaped = dest.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
    return dest;
  }

  /**
   * Idempotent migration from legacy Mission 05 JSON files (`chat-messages.json`, `jarvis-memory-state.json`).
   * Retains original JSON files intact after verified import.
   */
  public migrateFromJsonFiles(chatJsonPath: string, stateJsonPath: string): {
    alreadyMigrated: boolean;
    importedMessages: number;
    importedFacts: number;
    importedQuarantined: number;
  } {
    const done = this.db
      .prepare(`SELECT name FROM migrations WHERE name = 'json_v1_import'`)
      .get();
    if (done) {
      return {
        alreadyMigrated: true,
        importedMessages: 0,
        importedFacts: 0,
        importedQuarantined: 0,
      };
    }

    let importedMessages = 0;
    let importedFacts = 0;
    let importedQuarantined = 0;
    const now = new Date().toISOString();

    if (fs.existsSync(this.dbPath) && fs.statSync(this.dbPath).size > 0) {
      const msgRow = this.db.prepare(`SELECT COUNT(*) AS c FROM messages`).get();
      if (Number(msgRow?.c ?? 0) > 0) {
        this.exportBackup();
      }
    }

    if (fs.existsSync(chatJsonPath)) {
      const raw = JSON.parse(fs.readFileSync(chatJsonPath, 'utf-8'));
      if (Array.isArray(raw)) {
        const validMsgs = raw.filter(
          (m) => m && typeof m.id === 'string' && typeof m.content === 'string'
        ) as ChatMessage[];
        if (validMsgs.length > 0) {
          this.conversation.appendMessages(validMsgs);
          importedMessages = validMsgs.length;
        }
      }
    }

    if (fs.existsSync(stateJsonPath)) {
      const rawState = JSON.parse(fs.readFileSync(stateJsonPath, 'utf-8')) as {
        preferences?: Partial<UserPreferences>;
        facts?: Array<{
          content: string;
          category?: MemoryFact['category'];
          source?: MemoryFact['source'];
          trustTier?: MemoryFact['trustTier'];
        }>;
      };

      if (rawState?.preferences) {
        const { updatedAt: _u, ...prefs } = rawState.preferences;
        try {
          this.preferences.updatePreferences(prefs);
        } catch {
          // ignore invalid preference field during migration
        }
      }

      if (Array.isArray(rawState?.facts)) {
        for (const f of rawState.facts) {
          if (!f || typeof f.content !== 'string') continue;
          const res = this.longTerm.addFact({
            content: f.content,
            category: f.category,
            source: f.source,
            explicitUserTrust: f.trustTier === 'trusted',
          });
          if (res.accepted && res.fact) {
            if (res.fact.trustTier === 'quarantined') importedQuarantined += 1;
            else importedFacts += 1;
          }
        }
      }
    }

    this.db
      .prepare(`INSERT OR REPLACE INTO migrations (name, completed_at, details_json) VALUES ('json_v1_import', ?, ?)`)
      .run(
        now,
        JSON.stringify({ importedMessages, importedFacts, importedQuarantined })
      );

    return {
      alreadyMigrated: false,
      importedMessages,
      importedFacts,
      importedQuarantined,
    };
  }

  public close(): void {
    this.db.close();
  }
}
