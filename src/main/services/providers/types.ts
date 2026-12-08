import type { AIProviderId, TestProviderResult } from '../../../shared/types';
import type {
  ProviderToolDefinition,
  ToolCompletionResult,
  ToolTurnMessage,
} from '../agents/toolSchema';

export interface ConversationTurn {
  role: 'user' | 'model';
  text: string;
}

export interface ProviderExecutionResult {
  success: boolean;
  content: string;
  statusCode?: number;
  isQuotaError?: boolean;
  isTemporaryServerError?: boolean;
  isAuthError?: boolean;
  subsystems?: string[];
  rawError?: string;
}

export interface StreamCallbacks {
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
}

export interface ToolCompletionOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function encodeWireToolName(name: string): string {
  return name.replace(/\./g, '__');
}

export function decodeWireToolName(wireName: string): string {
  return wireName.replace(/__/g, '.');
}

export interface IAIProvider {
  readonly id: AIProviderId;
  readonly displayName: string;
  readonly defaultModel: string;

  generateResponse(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string
  ): Promise<ProviderExecutionResult>;

  streamResponse?(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string,
    callbacks: StreamCallbacks
  ): Promise<ProviderExecutionResult>;

  generateWithTools?(
    apiKey: string,
    model: string,
    messages: ToolTurnMessage[],
    tools: ProviderToolDefinition[],
    options?: ToolCompletionOptions
  ): Promise<ToolCompletionResult>;

  testConnection(apiKey: string, model: string): Promise<TestProviderResult>;
}
