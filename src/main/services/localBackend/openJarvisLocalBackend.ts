import type { LocalBackendConfig, LocalBackendHealth, LocalBackendKind } from '../../../shared/types';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  type ILocalInferenceBackend,
  type LocalBackendError,
  type LocalBackendValidationResult,
  type LocalChatRequest,
  type LocalChatResponse,
  type LocalStreamChunk,
} from './types';
import { validateLocalBackendConfig } from './validation';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const MAX_LOCAL_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_LOCAL_STREAM_BYTES = 4 * 1024 * 1024;

interface LocalBackendEndpoints {
  healthPath: string;
  modelsPath: string;
  chatPath: string;
  isOllamaNative: boolean;
}

function getEndpointsForKind(kind: LocalBackendKind): LocalBackendEndpoints {
  if (kind === 'ollama') {
    return {
      healthPath: '/api/tags',
      modelsPath: '/api/tags',
      chatPath: '/api/chat',
      isOllamaNative: true,
    };
  }
  if (kind === 'openjarvis_sidecar') {
    return {
      healthPath: '/health',
      modelsPath: '/v1/models',
      chatPath: '/v1/chat/completions',
      isOllamaNative: false,
    };
  }
  return {
    healthPath: '/v1/models',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    isOllamaNative: false,
  };
}

function classifyNetworkError(err: unknown, timeoutMs: number): LocalBackendError {
  const errorObj = err as { name?: string; message?: string; cause?: { code?: string } } | undefined;
  const rawMessage = errorObj?.message || 'Unknown local backend transport error';
  if (rawMessage.toLowerCase().includes('redirect')) {
    return {
      code: 'NON_LOOPBACK_REJECTED',
      message: 'Local backend HTTP redirect blocked by security policy.',
      retryable: false,
      rawError: rawMessage,
    };
  }
  const isTimeout = errorObj?.name === 'AbortError' || rawMessage.toLowerCase().includes('abort');
  if (isTimeout) {
    return {
      code: 'TIMEOUT',
      message: `Local AI backend request timed out after ${timeoutMs}ms.`,
      retryable: true,
      rawError: rawMessage,
    };
  }

  return {
    code: 'CONNECTION_REFUSED',
    message: `Local AI backend unreachable: ${rawMessage}`,
    retryable: false,
    rawError: rawMessage,
  };
}

function classifyHttpError(status: number, bodyText: string): LocalBackendError {
  let detail = bodyText.trim();
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } | string };
    if (typeof parsed.error === 'string') {
      detail = parsed.error;
    } else if (parsed.error?.message) {
      detail = parsed.error.message;
    }
  } catch {
    // keep raw detail text
  }

  if (status === 401 || status === 403) {
    return {
      code: 'AUTH_ERROR',
      statusCode: status,
      message: `Local backend rejected bearer token (HTTP ${status}): ${detail || 'Unauthorized'}`,
      retryable: false,
      rawError: detail,
    };
  }

  if (status === 404) {
    return {
      code: 'MODEL_NOT_FOUND',
      statusCode: status,
      message: `Local backend endpoint or model not found (HTTP 404): ${detail || 'Not Found'}`,
      retryable: false,
      rawError: detail,
    };
  }

  return {
    code: 'HTTP_ERROR',
    statusCode: status,
    message: `Local backend returned HTTP ${status}: ${detail || 'Request failed'}`,
    retryable: status >= 500,
    rawError: detail,
  };
}

/**
 * Provider-independent loopback adapter for OpenJarvis sidecars, Ollama, and OpenAI-compatible local runtimes.
 */
export class OpenJarvisLocalBackend implements ILocalInferenceBackend {
  private readonly getConfigFn: () => LocalBackendConfig;
  private readonly fetchFn: FetchLike;

  constructor(options?: {
    getConfig?: () => LocalBackendConfig;
    fetchImpl?: FetchLike;
  }) {
    this.getConfigFn = options?.getConfig ?? (() => ({ ...DEFAULT_LOCAL_BACKEND_CONFIG }));
    this.fetchFn = options?.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  public get kind(): LocalBackendKind {
    return this.getConfig().kind;
  }

  public getConfig(): LocalBackendConfig {
    return {
      ...DEFAULT_LOCAL_BACKEND_CONFIG,
      ...this.getConfigFn(),
    };
  }

  public validateConfig(): LocalBackendValidationResult {
    return validateLocalBackendConfig(this.getConfig());
  }

  private buildValidationError(validation: LocalBackendValidationResult): LocalBackendError {
    const joined = validation.errors.join(' ');
    const isNonLoopback = joined.toLowerCase().includes('non-loopback');
    return {
      code: isNonLoopback ? 'NON_LOOPBACK_REJECTED' : 'INVALID_CONFIG',
      message: joined || 'Invalid local backend configuration.',
      retryable: false,
      rawError: joined,
    };
  }

  private buildHeaders(config: LocalBackendConfig): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = config.sidecarToken?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    try {
      return await this.fetchFn(url, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private async readBoundedText(response: Response, maxBytes = MAX_LOCAL_RESPONSE_BYTES): Promise<string> {
    if (!response.body) {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
        throw new Error(`Local backend response exceeded ${maxBytes} byte limit.`);
      }
      return text;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Local backend response exceeded ${maxBytes} byte limit.`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');
  }

  private parseModelNames(payload: unknown): string[] {
    if (!payload || typeof payload !== 'object') return [];
    const record = payload as { models?: Array<{ name?: string; id?: string }>; data?: Array<{ id?: string }> };
    if (Array.isArray(record.models)) {
      return record.models
        .map((m) => m.name || m.id || '')
        .filter((name) => name.length > 0);
    }
    if (Array.isArray(record.data)) {
      return record.data
        .map((m) => m.id || '')
        .filter((name) => name.length > 0);
    }
    return [];
  }

  public async checkHealth(): Promise<LocalBackendHealth> {
    const config = this.getConfig();
    const checkedAt = new Date().toISOString();
    const startTime = performance.now();

    if (!config.enabled) {
      return {
        available: false,
        kind: config.kind,
        baseUrl: config.baseUrl,
        latencyMs: 0,
        models: [],
        activeModel: config.model,
        checkedAt,
        errorCode: 'BACKEND_DISABLED',
        error: 'Local AI backend is disabled in configuration.',
      };
    }

    const validation = this.validateConfig();
    if (!validation.valid || !validation.normalizedBaseUrl) {
      const err = this.buildValidationError(validation);
      return {
        available: false,
        kind: config.kind,
        baseUrl: config.baseUrl,
        latencyMs: 0,
        models: [],
        activeModel: config.model,
        checkedAt,
        errorCode: err.code,
        error: err.message,
      };
    }

    const endpoints = getEndpointsForKind(config.kind);
    const probeTimeout = Math.min(config.timeoutMs, 5000);

    try {
      const response = await this.fetchWithTimeout(
        `${validation.normalizedBaseUrl}${endpoints.healthPath}`,
        { method: 'GET', headers: this.buildHeaders(config) },
        probeTimeout
      );

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const err = classifyHttpError(response.status, body);
        return {
          available: false,
          kind: config.kind,
          baseUrl: validation.normalizedBaseUrl,
          latencyMs: Math.round(performance.now() - startTime),
          models: [],
          activeModel: config.model,
          checkedAt,
          errorCode: err.code,
          error: err.message,
        };
      }

      let models: string[] = [];
      if (endpoints.healthPath === endpoints.modelsPath) {
        const data = await response.json().catch(() => null);
        models = this.parseModelNames(data);
      } else {
        models = await this.listModels().catch(() => []);
      }

      return {
        available: true,
        kind: config.kind,
        baseUrl: validation.normalizedBaseUrl,
        latencyMs: Math.round(performance.now() - startTime),
        models,
        activeModel: config.model,
        checkedAt,
      };
    } catch (err: unknown) {
      const netErr = classifyNetworkError(err, probeTimeout);
      return {
        available: false,
        kind: config.kind,
        baseUrl: validation.normalizedBaseUrl,
        latencyMs: Math.round(performance.now() - startTime),
        models: [],
        activeModel: config.model,
        checkedAt,
        errorCode: netErr.code,
        error: netErr.message,
      };
    }
  }

  public async listModels(): Promise<string[]> {
    const config = this.getConfig();
    if (!config.enabled) return [];

    const validation = this.validateConfig();
    if (!validation.valid || !validation.normalizedBaseUrl) return [];

    const endpoints = getEndpointsForKind(config.kind);
    const response = await this.fetchWithTimeout(
      `${validation.normalizedBaseUrl}${endpoints.modelsPath}`,
      { method: 'GET', headers: this.buildHeaders(config) },
      Math.min(config.timeoutMs, 5000)
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} listing local models`);
    }
    const payload = await response.json();
    return this.parseModelNames(payload);
  }

  private buildChatPayload(
    config: LocalBackendConfig,
    request: LocalChatRequest,
    stream: boolean
  ): { endpoints: LocalBackendEndpoints; targetModel: string; body: Record<string, unknown> } {
    const endpoints = getEndpointsForKind(config.kind);
    const targetModel = request.model?.trim() || config.model;

    if (endpoints.isOllamaNative) {
      return {
        endpoints,
        targetModel,
        body: {
          model: targetModel,
          messages: request.messages,
          stream,
          options: {
            temperature: request.temperature ?? 0.7,
            num_predict: request.maxTokens ?? 1024,
          },
        },
      };
    }

    return {
      endpoints,
      targetModel,
      body: {
        model: targetModel,
        messages: request.messages,
        temperature: request.temperature ?? 0.7,
        max_tokens: request.maxTokens ?? 1024,
        stream,
      },
    };
  }

  public async generate(request: LocalChatRequest): Promise<LocalChatResponse> {
    const startTime = performance.now();
    const config = this.getConfig();
    const targetModel = request.model?.trim() || config.model;

    if (!config.enabled) {
      return {
        success: false,
        content: 'Local AI backend is disabled. Enable it in Settings or select Gemini/Groq.',
        modelUsed: targetModel,
        latencyMs: 0,
        error: {
          code: 'BACKEND_DISABLED',
          message: 'Local AI backend is disabled.',
          retryable: false,
        },
      };
    }

    const validation = this.validateConfig();
    if (!validation.valid || !validation.normalizedBaseUrl) {
      const err = this.buildValidationError(validation);
      return {
        success: false,
        content: err.message,
        modelUsed: targetModel,
        latencyMs: 0,
        error: err,
      };
    }

    const timeoutMs = request.timeoutMs ?? config.timeoutMs;
    const { endpoints, body } = this.buildChatPayload(config, request, false);

    try {
      const response = await this.fetchWithTimeout(
        `${validation.normalizedBaseUrl}${endpoints.chatPath}`,
        {
          method: 'POST',
          headers: this.buildHeaders(config),
          body: JSON.stringify(body),
        },
        timeoutMs,
        request.signal
      );

      const latencyMs = Math.round(performance.now() - startTime);

      if (!response.ok) {
        const text = await this.readBoundedText(response, 64 * 1024).catch(() => '');
        const err = classifyHttpError(response.status, text);
        return {
          success: false,
          content: err.message,
          modelUsed: targetModel,
          latencyMs,
          error: err,
        };
      }

      const rawText = await this.readBoundedText(response, MAX_LOCAL_RESPONSE_BYTES);
      let data: Record<string, unknown> | null = null;
      try {
        data = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        data = null;
      }
      if (!data) {
        const err: LocalBackendError = {
          code: 'MALFORMED_RESPONSE',
          message: 'Local backend returned invalid JSON payload.',
          retryable: false,
        };
        return {
          success: false,
          content: err.message,
          modelUsed: targetModel,
          latencyMs,
          error: err,
        };
      }

      return this.extractChatResponse(data, targetModel, latencyMs, endpoints.isOllamaNative);
    } catch (err: unknown) {
      const netErr = classifyNetworkError(err, timeoutMs);
      return {
        success: false,
        content: netErr.message,
        modelUsed: targetModel,
        latencyMs: Math.round(performance.now() - startTime),
        error: netErr,
      };
    }
  }

  private extractChatResponse(
    data: Record<string, unknown>,
    targetModel: string,
    latencyMs: number,
    isOllamaNative: boolean
  ): LocalChatResponse {
    if (isOllamaNative) {
      const msg = data.message as { content?: string } | undefined;
      const content = msg?.content?.trim();
      if (!content) {
        return {
          success: false,
          content: 'Local Ollama engine returned an empty response payload.',
          modelUsed: (data.model as string) || targetModel,
          latencyMs,
          error: {
            code: 'MALFORMED_RESPONSE',
            message: 'Missing message.content in Ollama /api/chat response.',
            retryable: false,
          },
        };
      }
      const promptTokens = typeof data.prompt_eval_count === 'number' ? data.prompt_eval_count : undefined;
      const completionTokens = typeof data.eval_count === 'number' ? data.eval_count : undefined;
      return {
        success: true,
        content,
        modelUsed: (data.model as string) || targetModel,
        latencyMs,
        finishReason: (data.done_reason as string) || 'stop',
        usage: {
          promptTokens,
          completionTokens,
          totalTokens:
            promptTokens !== undefined && completionTokens !== undefined
              ? promptTokens + completionTokens
              : undefined,
        },
      };
    }

    const choices = data.choices as
      | Array<{ message?: { content?: string }; finish_reason?: string }>
      | undefined;
    const content = choices?.[0]?.message?.content?.trim();
    if (!content) {
      return {
        success: false,
        content: 'Local OpenAI-compatible backend returned an empty response payload.',
        modelUsed: (data.model as string) || targetModel,
        latencyMs,
        error: {
          code: 'MALFORMED_RESPONSE',
          message: 'Missing choices[0].message.content in response.',
          retryable: false,
        },
      };
    }

    const usageObj = data.usage as
      | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      | undefined;

    return {
      success: true,
      content,
      modelUsed: (data.model as string) || targetModel,
      latencyMs,
      finishReason: choices?.[0]?.finish_reason || 'stop',
      usage: usageObj
        ? {
            promptTokens: usageObj.prompt_tokens,
            completionTokens: usageObj.completion_tokens,
            totalTokens: usageObj.total_tokens,
          }
        : undefined,
    };
  }

  public async *streamGenerate(request: LocalChatRequest): AsyncIterable<LocalStreamChunk> {
    const config = this.getConfig();
    if (!config.enabled) {
      yield {
        delta: '',
        done: true,
        error: {
          code: 'BACKEND_DISABLED',
          message: 'Local AI backend is disabled.',
          retryable: false,
        },
      };
      return;
    }

    const validation = this.validateConfig();
    if (!validation.valid || !validation.normalizedBaseUrl) {
      yield {
        delta: '',
        done: true,
        error: this.buildValidationError(validation),
      };
      return;
    }

    const timeoutMs = request.timeoutMs ?? config.timeoutMs;
    const { endpoints, targetModel, body } = this.buildChatPayload(config, request, true);

    let response: Response;
    try {
      response = await this.fetchWithTimeout(
        `${validation.normalizedBaseUrl}${endpoints.chatPath}`,
        {
          method: 'POST',
          headers: this.buildHeaders(config),
          body: JSON.stringify(body),
        },
        timeoutMs,
        request.signal
      );
    } catch (err: unknown) {
      yield {
        delta: '',
        done: true,
        modelUsed: targetModel,
        error: classifyNetworkError(err, timeoutMs),
      };
      return;
    }

    if (!response.ok) {
      const text = await this.readBoundedText(response, 64 * 1024).catch(() => '');
      yield {
        delta: '',
        done: true,
        modelUsed: targetModel,
        error: classifyHttpError(response.status, text),
      };
      return;
    }

    if (!response.body) {
      yield {
        delta: '',
        done: true,
        modelUsed: targetModel,
        error: {
          code: 'MALFORMED_RESPONSE',
          message: 'Streaming response body was null.',
          retryable: false,
        },
      };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamBytes = 0;

    try {
      while (true) {
        if (request.signal?.aborted) {
          await reader.cancel().catch(() => {});
          yield {
            delta: '',
            done: true,
            modelUsed: targetModel,
            error: {
              code: 'TIMEOUT',
              message: 'Local stream cancelled by caller.',
              retryable: false,
            },
          };
          return;
        }
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          streamBytes += value.byteLength;
          if (streamBytes > MAX_LOCAL_STREAM_BYTES) {
            await reader.cancel().catch(() => {});
            yield {
              delta: '',
              done: true,
              modelUsed: targetModel,
              error: {
                code: 'MALFORMED_RESPONSE',
                message: `Local stream exceeded ${MAX_LOCAL_STREAM_BYTES} byte limit.`,
                retryable: false,
              },
            };
            return;
          }
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith(':')) continue;

          if (endpoints.isOllamaNative) {
            let parsed: { message?: { content?: string }; done?: boolean; model?: string };
            try {
              parsed = JSON.parse(line);
            } catch {
              continue;
            }
            yield {
              delta: parsed.message?.content ?? '',
              done: Boolean(parsed.done),
              modelUsed: parsed.model || targetModel,
            };
          } else if (line.startsWith('data:')) {
            const payloadStr = line.slice(5).trim();
            if (payloadStr === '[DONE]') {
              yield { delta: '', done: true, modelUsed: targetModel };
              return;
            }
            let parsed: {
              choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
              model?: string;
            };
            try {
              parsed = JSON.parse(payloadStr);
            } catch {
              continue;
            }
            const delta = parsed.choices?.[0]?.delta?.content ?? '';
            const finished = parsed.choices?.[0]?.finish_reason != null;
            yield {
              delta,
              done: finished,
              modelUsed: parsed.model || targetModel,
            };
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
