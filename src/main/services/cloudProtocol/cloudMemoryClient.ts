import { isSecureCloudEndpoint } from './cloudConnectionManager';
import type {
  CloudConversationRecord,
  CloudLongTermMemoryItem,
  CloudTaskHistoryRecord,
  CloudUserPreferenceRecord,
  ICloudMemoryClient,
} from './cloudMemoryTypes';

export class CloudMemoryUnavailableError extends Error {
  public readonly code = 'ERR_CLOUD_MEMORY_BLOCKED';
  public readonly status = 'BLOCKED' as const;

  constructor(message: string) {
    super(message);
    this.name = 'CloudMemoryUnavailableError';
  }
}

export interface CloudMemoryClientConfig {
  endpointUrl: string;
  authToken: string;
  clientId: string;
  timeoutMs?: number;
}

/**
 * Provider-independent HTTPS Cloud Memory Client.
 * Never silently falls back to local SQLite/JSON storage when offline or unauthenticated.
 */
export class HttpsCloudMemoryClient implements ICloudMemoryClient {
  private readonly baseUrl: string;
  private readonly authToken: string;
  private readonly clientId: string;
  private readonly timeoutMs: number;

  constructor(config: CloudMemoryClientConfig) {
    const check = isSecureCloudEndpoint(config.endpointUrl);
    if (!check.valid) {
      throw new CloudMemoryUnavailableError(check.reason || 'Insecure or invalid cloud memory endpoint.');
    }
    if (!config.authToken || !config.authToken.trim()) {
      throw new CloudMemoryUnavailableError('Cloud memory requires a valid authentication token.');
    }
    this.baseUrl = config.endpointUrl.replace(/\/+$/, '');
    this.authToken = config.authToken;
    this.clientId = config.clientId;
    this.timeoutMs = config.timeoutMs ?? 8000;
  }

  private async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}${route}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
          'X-Jarvis-Client-Id': this.clientId,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new CloudMemoryUnavailableError(`Cloud memory HTTP ${resp.status} for ${route}`);
      }
      return (await resp.json()) as T;
    } catch (err: any) {
      if (err instanceof CloudMemoryUnavailableError) throw err;
      throw new CloudMemoryUnavailableError(
        `Cloud memory unreachable (${err?.message || 'network failure'}); local fallback disabled.`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  public async saveConversationTurn(
    conversationId: string,
    turn: { sender: 'user' | 'jarvis'; content: string; specialistRole?: string }
  ): Promise<void> {
    await this.request('POST', `/memory/conversations/${encodeURIComponent(conversationId)}/turns`, turn);
  }

  public async loadConversation(conversationId: string): Promise<CloudConversationRecord | null> {
    return await this.request('GET', `/memory/conversations/${encodeURIComponent(conversationId)}`);
  }

  public async getUserPreferences(): Promise<CloudUserPreferenceRecord[]> {
    return await this.request('GET', '/memory/preferences');
  }

  public async upsertUserPreference(pref: Omit<CloudUserPreferenceRecord, 'updatedAt'>): Promise<void> {
    await this.request('PUT', '/memory/preferences', pref);
  }

  public async searchKnowledge(query: string, limit = 10): Promise<CloudLongTermMemoryItem[]> {
    return await this.request(
      'GET',
      `/memory/knowledge?q=${encodeURIComponent(query)}&limit=${encodeURIComponent(String(limit))}`
    );
  }

  public async updateLongTermMemory(item: { content: string; category: string }): Promise<CloudLongTermMemoryItem> {
    return await this.request('POST', '/memory/knowledge', item);
  }

  public async deleteLongTermMemory(memoryId: string): Promise<boolean> {
    const res = await this.request<{ deleted: boolean }>(
      'DELETE',
      `/memory/knowledge/${encodeURIComponent(memoryId)}`
    );
    return Boolean(res?.deleted);
  }

  public async recordTaskHistory(record: CloudTaskHistoryRecord): Promise<void> {
    await this.request('POST', '/memory/tasks', record);
  }

  public async listTaskHistory(limit = 20): Promise<CloudTaskHistoryRecord[]> {
    return await this.request('GET', `/memory/tasks?limit=${encodeURIComponent(String(limit))}`);
  }
}

/**
 * Explicit unconfigured boundary when no cloud memory backend is deployed.
 * Refuses writes/reads with BLOCKED error rather than silently writing to local storage.
 */
export class UnconfiguredCloudMemoryClient implements ICloudMemoryClient {
  private fail(): never {
    throw new CloudMemoryUnavailableError(
      'Persistent cloud memory backend is not configured (BLOCKED). Silent local fallback is disabled.'
    );
  }
  public async saveConversationTurn(): Promise<void> { this.fail(); }
  public async loadConversation(): Promise<CloudConversationRecord | null> { this.fail(); }
  public async getUserPreferences(): Promise<CloudUserPreferenceRecord[]> { this.fail(); }
  public async upsertUserPreference(): Promise<void> { this.fail(); }
  public async searchKnowledge(): Promise<CloudLongTermMemoryItem[]> { this.fail(); }
  public async updateLongTermMemory(): Promise<CloudLongTermMemoryItem> { this.fail(); }
  public async deleteLongTermMemory(): Promise<boolean> { this.fail(); }
  public async recordTaskHistory(): Promise<void> { this.fail(); }
  public async listTaskHistory(): Promise<CloudTaskHistoryRecord[]> { this.fail(); }
}
