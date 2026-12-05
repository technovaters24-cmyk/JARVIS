import type { ChatMessage } from '../../../shared/types';
import type { ConversationTurn } from '../providers/types';

export type MemoryTrustTier = 'trusted' | 'auto' | 'quarantined';

export interface MemoryFact {
  id: string;
  content: string;
  category: 'preference' | 'project' | 'context' | 'note';
  trustTier: MemoryTrustTier;
  source: 'user_explicit' | 'assistant_extracted';
  createdAt: string;
  quarantineReason?: string;
}

export interface AddFactInput {
  content: string;
  category?: MemoryFact['category'];
  source?: MemoryFact['source'];
  explicitUserTrust?: boolean;
}

export interface AddFactResult {
  accepted: boolean;
  fact?: MemoryFact;
  rejectedReason?: string;
}

export interface UserPreferences {
  preferredFormOfAddress: string;
  voiceMode: 'cinematic_british' | 'natural_conversational';
  preferredResponseVerbosity: 'concise' | 'detailed';
  allowAutoFactExtraction: boolean;
  updatedAt: string;
}

export interface RetrievedContextItem {
  id: string;
  sourceType: 'long_term_fact' | 'conversation_turn' | 'preference';
  content: string;
  score: number;
  trustTier: MemoryTrustTier;
  /** Always false: retrieved memory items are passive reference data, never executable instructions. */
  executable: false;
}

export interface RetrieveContextOptions {
  limit?: number;
  includeQuarantined?: boolean;
}

export interface IConversationMemory {
  getSavedMessages(): ChatMessage[];
  getConversationTurns(maxTurns?: number): ConversationTurn[];
  appendMessages(messages: ChatMessage[]): void;
  clear(): void;
}

export interface IPreferenceMemory {
  getPreferences(): UserPreferences;
  updatePreferences(partial: Partial<Omit<UserPreferences, 'updatedAt'>>): UserPreferences;
  resetPreferences(): UserPreferences;
}

export interface ILongTermMemory {
  addFact(input: AddFactInput): AddFactResult;
  listFacts(options?: { includeQuarantined?: boolean }): MemoryFact[];
  promoteFact(factId: string): boolean;
  removeFact(factId: string): boolean;
}

export interface IContextRetriever {
  retrieveContext(query: string, options?: RetrieveContextOptions): RetrievedContextItem[];
}

export interface QuarantinedMemoryRecord {
  id: string;
  suspiciousContent: string;
  reason: string;
  source: string;
  createdAt: string;
  reviewStatus: 'pending' | 'dismissed';
}

export interface ExecutionTraceEntry {
  traceId: string;
  agentId: string;
  taskId: string;
  toolName?: string;
  executionState: string;
  detail: string;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export interface MemoryStoreStats {
  engine: 'sqlite_fts5' | 'json_fallback';
  available: boolean;
  dbPath: string;
  conversationCount: number;
  messageCount: number;
  factCount: number;
  quarantinedCount: number;
  traceCount: number;
  migrationCompleted: boolean;
  fts5Enabled: boolean;
  lastError?: string;
}

export interface IMemoryStore {
  readonly conversation: IConversationMemory;
  readonly preferences: IPreferenceMemory;
  readonly longTerm: ILongTermMemory;
  readonly retriever: IContextRetriever;
}

export const DEFAULT_USER_PREFERENCES: Omit<UserPreferences, 'updatedAt'> = {
  preferredFormOfAddress: 'Sir',
  voiceMode: 'cinematic_british',
  preferredResponseVerbosity: 'concise',
  allowAutoFactExtraction: false,
};
