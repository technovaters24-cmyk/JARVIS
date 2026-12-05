import * as fs from 'fs';
import * as path from 'path';
import type { ChatMessage } from '../../../shared/types';
import type { ConversationTurn } from '../providers/types';
import {
  DEFAULT_USER_PREFERENCES,
  type AddFactInput,
  type AddFactResult,
  type IContextRetriever,
  type IConversationMemory,
  type ILongTermMemory,
  type IMemoryStore,
  type IPreferenceMemory,
  type MemoryFact,
  type RetrieveContextOptions,
  type RetrievedContextItem,
  type UserPreferences,
} from './types';
import { containsSensitiveSecret, detectSuspiciousMemoryDirective } from './safety';

interface LongTermMemoryFile {
  version: number;
  preferences: UserPreferences;
  facts: MemoryFact[];
}

export interface JsonMemoryStoreOptions {
  baseDir: string;
  chatMessagesFile?: string;
  memoryStateFile?: string;
  maxPersistedMessages?: number;
  maxFacts?: number;
}

function tokenizeWords(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length >= 2);
}

/**
 * Safe minimal persistent memory foundation using existing JSON files in app userData.
 * Evaluates as a zero-native-dependency bridge prior to SQLite FTS5 adoption in Mission 06.
 */
export class JsonMemoryStore implements IMemoryStore {
  private readonly chatPath: string;
  private readonly statePath: string;
  private readonly maxPersistedMessages: number;
  private readonly maxFacts: number;

  private loadedChat = false;
  private loadedState = false;
  private savedMessages: ChatMessage[] = [];
  private turns: ConversationTurn[] = [];
  private preferencesState: UserPreferences = {
    ...DEFAULT_USER_PREFERENCES,
    updatedAt: new Date(0).toISOString(),
  };
  private factsState: MemoryFact[] = [];

  public readonly conversation: IConversationMemory;
  public readonly preferences: IPreferenceMemory;
  public readonly longTerm: ILongTermMemory;
  public readonly retriever: IContextRetriever;

  constructor(options: JsonMemoryStoreOptions) {
    if (!fs.existsSync(options.baseDir)) {
      fs.mkdirSync(options.baseDir, { recursive: true });
    }
    this.chatPath = path.join(options.baseDir, options.chatMessagesFile || 'chat-messages.json');
    this.statePath = path.join(options.baseDir, options.memoryStateFile || 'jarvis-memory-state.json');
    this.maxPersistedMessages = options.maxPersistedMessages ?? 50;
    this.maxFacts = options.maxFacts ?? 250;

    this.conversation = {
      getSavedMessages: () => {
        this.ensureChatLoaded();
        return [...this.savedMessages];
      },
      getConversationTurns: (maxTurns = 16) => {
        this.ensureChatLoaded();
        return this.turns.slice(-maxTurns);
      },
      appendMessages: (messages) => {
        this.ensureChatLoaded();
        for (const msg of messages) {
          this.savedMessages.push(msg);
          if (msg.sender === 'user') {
            this.turns.push({ role: 'user', text: msg.content });
          } else if (
            msg.sender === 'jarvis' &&
            msg.type !== 'diagnostic' &&
            msg.type !== 'protocol' &&
            msg.type !== 'warning'
          ) {
            this.turns.push({ role: 'model', text: msg.content });
          }
        }
        if (this.turns.length > 16) {
          this.turns = this.turns.slice(-16);
        }
        this.persistChat();
      },
      clear: () => {
        this.loadedChat = true;
        this.savedMessages = [];
        this.turns = [];
        try {
          if (fs.existsSync(this.chatPath)) {
            fs.unlinkSync(this.chatPath);
          }
        } catch {
          // ignore
        }
      },
    };

    this.preferences = {
      getPreferences: () => {
        this.ensureStateLoaded();
        return { ...this.preferencesState };
      },
      updatePreferences: (partial) => {
        this.ensureStateLoaded();
        if (partial.preferredFormOfAddress !== undefined) {
          const cleanAddress = partial.preferredFormOfAddress.trim().slice(0, 64);
          if (!cleanAddress || containsSensitiveSecret(cleanAddress)) {
            throw new Error('Invalid or sensitive preferredFormOfAddress rejected.');
          }
          partial = { ...partial, preferredFormOfAddress: cleanAddress };
        }
        this.preferencesState = {
          ...this.preferencesState,
          ...partial,
          updatedAt: new Date().toISOString(),
        };
        this.persistState();
        return { ...this.preferencesState };
      },
      resetPreferences: () => {
        this.ensureStateLoaded();
        this.preferencesState = {
          ...DEFAULT_USER_PREFERENCES,
          updatedAt: new Date().toISOString(),
        };
        this.persistState();
        return { ...this.preferencesState };
      },
    };

    this.longTerm = {
      addFact: (input: AddFactInput): AddFactResult => {
        this.ensureStateLoaded();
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

        const existing = this.factsState.find(
          (f) => f.content.toLowerCase() === trimmed.toLowerCase()
        );
        if (existing) {
          return { accepted: true, fact: existing };
        }

        const suspiciousReason = detectSuspiciousMemoryDirective(trimmed);
        const trustTier = suspiciousReason
          ? 'quarantined'
          : input.explicitUserTrust && input.source === 'user_explicit'
          ? 'trusted'
          : 'auto';

        const fact: MemoryFact = {
          id: `fact-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          content: trimmed.slice(0, 300),
          category: input.category ?? 'context',
          trustTier,
          source: input.source ?? 'user_explicit',
          createdAt: new Date().toISOString(),
          ...(suspiciousReason ? { quarantineReason: suspiciousReason } : {}),
        };

        this.factsState.push(fact);
        if (this.factsState.length > this.maxFacts) {
          this.factsState = this.factsState.slice(-this.maxFacts);
        }
        this.persistState();
        return { accepted: true, fact };
      },

      listFacts: (options) => {
        this.ensureStateLoaded();
        const includeQuarantined = Boolean(options?.includeQuarantined);
        return this.factsState
          .filter((f) => includeQuarantined || f.trustTier !== 'quarantined')
          .map((f) => ({ ...f }));
      },

      promoteFact: (factId: string) => {
        this.ensureStateLoaded();
        const target = this.factsState.find((f) => f.id === factId);
        if (!target || detectSuspiciousMemoryDirective(target.content)) {
          return false;
        }
        target.trustTier = 'trusted';
        delete target.quarantineReason;
        this.persistState();
        return true;
      },

      removeFact: (factId: string) => {
        this.ensureStateLoaded();
        const before = this.factsState.length;
        this.factsState = this.factsState.filter((f) => f.id !== factId);
        if (this.factsState.length !== before) {
          this.persistState();
          return true;
        }
        return false;
      },
    };

    this.retriever = {
      retrieveContext: (query: string, options?: RetrieveContextOptions): RetrievedContextItem[] => {
        this.ensureStateLoaded();
        this.ensureChatLoaded();
        const limit = options?.limit ?? 5;
        const includeQuarantined = Boolean(options?.includeQuarantined);
        const queryTokens = new Set(tokenizeWords(query));
        if (queryTokens.size === 0 || limit <= 0) {
          return [];
        }

        const results: RetrievedContextItem[] = [];
        for (const fact of this.factsState) {
          if (!includeQuarantined && fact.trustTier === 'quarantined') {
            continue;
          }
          const factTokens = tokenizeWords(fact.content);
          const hits = factTokens.filter((t) => queryTokens.has(t)).length;
          if (hits > 0) {
            const score = hits / Math.max(queryTokens.size, 1);
            results.push({
              id: fact.id,
              sourceType: 'long_term_fact',
              content: fact.content,
              score: Number(score.toFixed(3)),
              trustTier: fact.trustTier,
              executable: false,
            });
          }
        }

        return results.sort((a, b) => b.score - a.score).slice(0, limit);
      },
    };
  }

  private ensureChatLoaded(): void {
    if (this.loadedChat) return;
    try {
      if (fs.existsSync(this.chatPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.chatPath, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.savedMessages = parsed;
          this.turns = [];
          for (const msg of parsed.slice(-16)) {
            if (msg?.sender === 'user') {
              this.turns.push({ role: 'user', text: String(msg.content || '') });
            } else if (
              msg?.sender === 'jarvis' &&
              msg.type !== 'diagnostic' &&
              msg.type !== 'protocol' &&
              msg.type !== 'warning'
            ) {
              this.turns.push({ role: 'model', text: String(msg.content || '') });
            }
          }
        }
      }
    } catch {
      try {
        if (fs.existsSync(this.chatPath)) {
          fs.copyFileSync(this.chatPath, `${this.chatPath}.corrupt-${Date.now()}`);
        }
      } catch {
        // ignore backup error
      }
      this.savedMessages = [];
      this.turns = [];
    }
    this.loadedChat = true;
  }

  private persistChat(): void {
    try {
      const sliced = this.savedMessages.slice(-this.maxPersistedMessages);
      fs.writeFileSync(this.chatPath, JSON.stringify(sliced, null, 2), 'utf-8');
    } catch (err: any) {
      console.error('Failed to persist chat messages:', err?.message);
    }
  }

  private ensureStateLoaded(): void {
    if (this.loadedState) return;
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as Partial<LongTermMemoryFile>;
        if (parsed?.preferences) {
          this.preferencesState = {
            ...DEFAULT_USER_PREFERENCES,
            ...parsed.preferences,
          };
        }
        if (Array.isArray(parsed?.facts)) {
          this.factsState = parsed.facts.filter(
            (f) => f && typeof f.content === 'string' && !containsSensitiveSecret(f.content)
          );
        }
      }
    } catch {
      try {
        if (fs.existsSync(this.statePath)) {
          fs.copyFileSync(this.statePath, `${this.statePath}.corrupt-${Date.now()}`);
        }
      } catch {
        // ignore backup error
      }
      this.factsState = [];
    }
    this.loadedState = true;
  }

  private persistState(): void {
    try {
      const payload: LongTermMemoryFile = {
        version: 1,
        preferences: this.preferencesState,
        facts: this.factsState,
      };
      fs.writeFileSync(this.statePath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (err: any) {
      console.error('Failed to persist memory state:', err?.message);
    }
  }
}
