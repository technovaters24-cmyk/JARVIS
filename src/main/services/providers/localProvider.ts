import type {
  IAIProvider,
  ConversationTurn,
  ProviderExecutionResult,
  StreamCallbacks,
  ToolCompletionOptions,
} from './types';
import type {
  ProviderToolDefinition,
  ToolCompletionResult,
  ToolTurnMessage,
} from '../agents/toolSchema';
import type { LocalBackendHealth, TestProviderResult } from '../../../shared/types';
import type { ILocalInferenceBackend, LocalChatMessage } from '../localBackend/types';
import { OpenJarvisLocalBackend } from '../localBackend/openJarvisLocalBackend';

/**
 * Adapts an ILocalInferenceBackend (Ollama / OpenJarvis sidecar / OpenAI-compat loopback runtime)
 * to J.A.R.V.I.S.'s uniform IAIProvider interface.
 */
export class LocalAIProvider implements IAIProvider {
  public readonly id = 'local' as const;
  public readonly displayName = 'Local AI (OpenJarvis / Ollama)';
  public readonly defaultModel = 'qwen3.5:2b';

  private readonly backend: ILocalInferenceBackend;

  constructor(backend: ILocalInferenceBackend) {
    this.backend = backend;
  }

  public async checkHealth(): Promise<LocalBackendHealth> {
    return this.backend.checkHealth();
  }

  public async generateResponse(
    _apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string
  ): Promise<ProviderExecutionResult> {
    const messages: LocalChatMessage[] = [{ role: 'system', content: systemPrompt }];

    const recentHistory = history.slice(-10);
    for (const turn of recentHistory) {
      messages.push({
        role: turn.role === 'model' ? 'assistant' : 'user',
        content: turn.text,
      });
    }
    messages.push({ role: 'user', content: userMessage });

    const res = await this.backend.generate({
      messages,
      model: model?.trim() || this.defaultModel,
      temperature: 0.7,
      maxTokens: 1024,
    });

    if (res.success) {
      return {
        success: true,
        statusCode: 200,
        content: res.content,
        subsystems: ['LOCAL_INFERENCE_ENGINE', `BACKEND_${this.backend.kind.toUpperCase()}`],
      };
    }

    const code = res.error?.code;
    return {
      success: false,
      statusCode: res.error?.statusCode,
      isTemporaryServerError: Boolean(res.error?.retryable),
      isAuthError: code === 'AUTH_ERROR',
      rawError: res.error?.rawError || res.error?.message,
      content: res.content,
      subsystems: [`LOCAL_${code || 'UNAVAILABLE'}`],
    };
  }

  public async streamResponse(
    _apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string,
    callbacks: StreamCallbacks
  ): Promise<ProviderExecutionResult> {
    const messages: LocalChatMessage[] = [{ role: 'system', content: systemPrompt }];
    for (const turn of history.slice(-10)) {
      messages.push({
        role: turn.role === 'model' ? 'assistant' : 'user',
        content: turn.text,
      });
    }
    messages.push({ role: 'user', content: userMessage });

    let fullText = '';
    for await (const chunk of this.backend.streamGenerate({
      messages,
      model: model?.trim() || this.defaultModel,
      temperature: 0.7,
      maxTokens: 1024,
      signal: callbacks.signal,
    })) {
      if (chunk.error) {
        return {
          success: false,
          statusCode: chunk.error.statusCode,
          isTemporaryServerError: chunk.error.retryable,
          isAuthError: chunk.error.code === 'AUTH_ERROR',
          rawError: chunk.error.rawError || chunk.error.message,
          content: fullText || chunk.error.message,
          subsystems: [`LOCAL_${chunk.error.code}`],
        };
      }
      if (chunk.delta) {
        fullText += chunk.delta;
        callbacks.onDelta(chunk.delta);
      }
    }

    if (callbacks.signal?.aborted) {
      return {
        success: false,
        content: fullText || 'Stream cancelled by operator.',
        subsystems: ['STREAM_CANCELLED'],
      };
    }

    return {
      success: true,
      statusCode: 200,
      content: fullText.trim() || 'Directive acknowledged, Sir.',
      subsystems: ['LOCAL_INFERENCE_ENGINE', `BACKEND_${this.backend.kind.toUpperCase()}`, 'STREAM_ACTIVE'],
    };
  }

  public async generateWithTools(
    _apiKey: string,
    model: string,
    messages: ToolTurnMessage[],
    tools: ProviderToolDefinition[],
    options?: ToolCompletionOptions
  ): Promise<ToolCompletionResult> {
    if (this.backend instanceof OpenJarvisLocalBackend) {
      return await this.backend.generateWithTools(messages, tools, {
        model: model?.trim() || this.defaultModel,
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
      });
    }
    return {
      success: false,
      content: 'Configured local backend does not support structured tool calling.',
      toolCalls: [],
      subsystems: ['LOCAL_TOOL_CALLING_UNSUPPORTED'],
    };
  }

  public async testConnection(_apiKey: string, model: string): Promise<TestProviderResult> {
    const health = await this.backend.checkHealth();
    if (!health.available) {
      return {
        success: false,
        latencyMs: health.latencyMs,
        message: health.errorCode || 'Local Backend Unavailable',
        error: health.error || `No healthy ${health.kind} runtime at ${health.baseUrl}`,
      };
    }

    const targetModel = model?.trim() || health.activeModel || this.defaultModel;
    const modelListed =
      health.models.length === 0 || health.models.some((m) => m === targetModel || m.startsWith(`${targetModel}:`));

    return {
      success: true,
      latencyMs: health.latencyMs,
      message: modelListed
        ? `Loopback Healthy (${health.kind}, ${health.latencyMs}ms). Model '${targetModel}' detected.`
        : `Loopback Healthy (${health.kind}, ${health.latencyMs}ms), but model '${targetModel}' not pulled yet (${health.models.length} models listed).`,
    };
  }
}

export function createLocalProvider(backend: ILocalInferenceBackend): LocalAIProvider {
  return new LocalAIProvider(backend);
}
