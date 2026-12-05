import type { LocalBackendConfig, LocalBackendHealth, LocalBackendKind } from '../../../shared/types';

export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LocalChatRequest {
  messages: LocalChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LocalBackendErrorCode =
  | 'BACKEND_DISABLED'
  | 'INVALID_CONFIG'
  | 'NON_LOOPBACK_REJECTED'
  | 'CONNECTION_REFUSED'
  | 'TIMEOUT'
  | 'MODEL_NOT_FOUND'
  | 'AUTH_ERROR'
  | 'HTTP_ERROR'
  | 'MALFORMED_RESPONSE';

export interface LocalBackendError {
  code: LocalBackendErrorCode;
  message: string;
  statusCode?: number;
  retryable: boolean;
  rawError?: string;
}

export interface LocalTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LocalChatResponse {
  success: boolean;
  content: string;
  modelUsed: string;
  latencyMs: number;
  finishReason?: string;
  usage?: LocalTokenUsage;
  error?: LocalBackendError;
}

export interface LocalStreamChunk {
  delta: string;
  done: boolean;
  modelUsed?: string;
  error?: LocalBackendError;
}

export interface LocalBackendValidationResult {
  valid: boolean;
  errors: string[];
  normalizedBaseUrl?: string;
}

export interface ILocalInferenceBackend {
  readonly kind: LocalBackendKind;
  getConfig(): LocalBackendConfig;
  validateConfig(): LocalBackendValidationResult;
  checkHealth(): Promise<LocalBackendHealth>;
  listModels(): Promise<string[]>;
  generate(request: LocalChatRequest): Promise<LocalChatResponse>;
  streamGenerate(request: LocalChatRequest): AsyncIterable<LocalStreamChunk>;
}

export const DEFAULT_LOCAL_BACKEND_CONFIG: LocalBackendConfig = {
  enabled: false,
  kind: 'ollama',
  baseUrl: 'http://127.0.0.1:11434',
  model: 'qwen3.5:2b',
  timeoutMs: 20000,
};
