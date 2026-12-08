/**
 * Cloud Memory Client Contracts (Permanent memory resides strictly in the cloud).
 * Replaceable across backend implementations; never coupled to temporary compute runtime.
 */

export interface CloudConversationRecord {
  conversationId: string;
  title: string;
  updatedAt: string;
  messages: Array<{
    messageId: string;
    sender: 'user' | 'jarvis';
    content: string;
    timestamp: string;
    specialistRole?: string;
  }>;
}

export interface CloudUserPreferenceRecord {
  key: string;
  category: string;
  value: unknown;
  updatedAt: string;
}

export interface CloudLongTermMemoryItem {
  memoryId: string;
  content: string;
  category: string;
  confidence: number;
  createdAt: string;
}

export interface CloudTaskHistoryRecord {
  taskId: string;
  goal: string;
  finalState: string;
  startedAt: string;
  completedAt: string;
  summary: string;
}

export interface ICloudMemoryClient {
  saveConversationTurn(
    conversationId: string,
    turn: { sender: 'user' | 'jarvis'; content: string; specialistRole?: string }
  ): Promise<void>;
  loadConversation(conversationId: string): Promise<CloudConversationRecord | null>;
  getUserPreferences(): Promise<CloudUserPreferenceRecord[]>;
  upsertUserPreference(pref: Omit<CloudUserPreferenceRecord, 'updatedAt'>): Promise<void>;
  searchKnowledge(query: string, limit?: number): Promise<CloudLongTermMemoryItem[]>;
  updateLongTermMemory(item: { content: string; category: string }): Promise<CloudLongTermMemoryItem>;
  deleteLongTermMemory(memoryId: string): Promise<boolean>;
  recordTaskHistory(record: CloudTaskHistoryRecord): Promise<void>;
  listTaskHistory(limit?: number): Promise<CloudTaskHistoryRecord[]>;
}
