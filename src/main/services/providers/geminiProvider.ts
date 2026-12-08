import {
  decodeWireToolName,
  encodeWireToolName,
  type IAIProvider,
  type ConversationTurn,
  type ProviderExecutionResult,
  type StreamCallbacks,
  type ToolCompletionOptions,
} from './types';
import type {
  NormalizedToolCall,
  ProviderToolDefinition,
  ToolCompletionResult,
  ToolTurnMessage,
} from '../agents/toolSchema';
import { consumeSseStream } from './sseStream';
import type { TestProviderResult } from '../../../shared/types';

export class GeminiProvider implements IAIProvider {
  public readonly id = 'gemini';
  public readonly displayName = 'Google Gemini';
  public readonly defaultModel = 'gemini-3.8-flash';

  private buildRequestBody(
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string
  ) {
    const contents: Array<{ role: 'user' | 'model'; parts: [{ text: string }] }> = [];
    for (const turn of history.slice(-10)) {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
    contents.push({
      role: 'user',
      parts: [{ text: userMessage }],
    });
    return {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 1024,
      },
    };
  }

  private classifyHttpError(status: number, apiErrorMsg: string): ProviderExecutionResult {
    if (status === 429) {
      return {
        success: false,
        statusCode: 429,
        isQuotaError: true,
        rawError: apiErrorMsg,
        content: `Sir, the primary Google Gemini neural uplink has reached bandwidth / quota saturation (HTTP 429). Details: ${apiErrorMsg || 'Quota exceeded'}.`,
        subsystems: ['GEMINI_QUOTA_SATURATION', 'BANDWIDTH_THROTTLE'],
      };
    }
    if (status === 503) {
      return {
        success: false,
        statusCode: 503,
        isTemporaryServerError: true,
        rawError: apiErrorMsg,
        content: `Google Gemini neural cluster capacity alert (HTTP 503): High demand spike. Details: ${apiErrorMsg || 'Service Unavailable'}.`,
        subsystems: ['GEMINI_CAPACITY_SPIKE'],
      };
    }
    if (status === 401 || status === 403) {
      return {
        success: false,
        statusCode: status,
        isAuthError: true,
        rawError: apiErrorMsg,
        content: `Google Gemini authentication failure (HTTP ${status}): The stored API key was rejected. Details: ${apiErrorMsg || 'Access denied'}.`,
        subsystems: ['AUTH_REJECTED'],
      };
    }
    return {
      success: false,
      statusCode: status,
      rawError: apiErrorMsg,
      content: `Google Gemini transmission error (HTTP ${status}): ${apiErrorMsg || 'Service error'}.`,
      subsystems: ['GEMINI_ERROR'],
    };
  }

  public async streamResponse(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string,
    callbacks: StreamCallbacks
  ): Promise<ProviderExecutionResult> {
    const targetModel = model?.trim() || this.defaultModel;
    const requestBody = this.buildRequestBody(systemPrompt, history, userMessage);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    const onExternalAbort = () => controller.abort();
    if (callbacks.signal) {
      if (callbacks.signal.aborted) {
        clearTimeout(timeout);
        return {
          success: false,
          content: 'Stream cancelled by operator.',
          subsystems: ['STREAM_CANCELLED'],
        };
      }
      callbacks.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:streamGenerateContent?alt=sse&key=${apiKey}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const apiErrorMsg = (errorData as any)?.error?.message || '';
        return this.classifyHttpError(response.status, apiErrorMsg);
      }

      let fullText = '';
      const { aborted } = await consumeSseStream(response, {
        signal: controller.signal,
        onDataPayload: (payload) => {
          if (payload === '[DONE]') return false;
          try {
            const parsed = JSON.parse(payload) as any;
            const delta = parsed?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (typeof delta === 'string' && delta.length > 0) {
              fullText += delta;
              callbacks.onDelta(delta);
            }
          } catch {
            // Skip malformed SSE JSON chunk safely
          }
          return true;
        },
      });

      if (aborted || callbacks.signal?.aborted) {
        return {
          success: false,
          content: fullText || 'Stream cancelled by operator.',
          subsystems: ['STREAM_CANCELLED'],
        };
      }

      return {
        success: true,
        statusCode: 200,
        content:
          fullText.trim() ||
          'Directive acknowledged, Sir. No explicit textual data payload was returned by the inference model.',
        subsystems: ['GEMINI_NEURAL_UPLINK', 'STREAM_ACTIVE'],
      };
    } catch (err: any) {
      if (callbacks.signal?.aborted) {
        return {
          success: false,
          content: 'Stream cancelled by operator.',
          subsystems: ['STREAM_CANCELLED'],
        };
      }
      const isTimeout = err?.name === 'AbortError';
      return {
        success: false,
        isTemporaryServerError: isTimeout,
        rawError: err?.message,
        content: isTimeout
          ? 'Google Gemini neural uplink streaming timeout.'
          : `Google Gemini network connection unreachable: ${err?.message || 'Network anomaly'}.`,
        subsystems: ['NET_ANOMALY'],
      };
    } finally {
      clearTimeout(timeout);
      callbacks.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  public async generateWithTools(
    apiKey: string,
    model: string,
    messages: ToolTurnMessage[],
    tools: ProviderToolDefinition[],
    options?: ToolCompletionOptions
  ): Promise<ToolCompletionResult> {
    const targetModel = model?.trim() || this.defaultModel;
    const systemParts: Array<{ text: string }> = [];
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemParts.push({ text: msg.content });
      } else if (msg.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: msg.content }] });
      } else if (msg.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) parts.push({ text: msg.content });
        for (const tc of msg.toolCalls ?? []) {
          parts.push({
            functionCall: {
              name: encodeWireToolName(tc.name),
              args: tc.arguments,
            },
          });
        }
        if (parts.length > 0) contents.push({ role: 'model', parts });
      } else if (msg.role === 'tool') {
        let parsedResp: unknown = msg.content;
        try {
          parsedResp = JSON.parse(msg.content);
        } catch {
          parsedResp = { output: msg.content };
        }
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: encodeWireToolName(msg.toolName),
                response: { result: parsedResp },
              },
            },
          ],
        });
      }
    }

    const requestBody: Record<string, unknown> = {
      ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
      contents,
      generationConfig: { temperature: 0.4, maxOutputTokens: 1024 },
    };

    if (tools.length > 0) {
      requestBody.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: encodeWireToolName(t.name),
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
      requestBody.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }

    const controller = new AbortController();
    const timeoutMs = options?.timeoutMs ?? 20000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${apiKey}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const apiErrorMsg = (errorData as any)?.error?.message || '';
        const err = this.classifyHttpError(response.status, apiErrorMsg);
        return { ...err, toolCalls: [] };
      }

      const data = (await response.json()) as any;
      const parts = (data?.candidates?.[0]?.content?.parts || []) as Array<Record<string, any>>;
      const textChunks: string[] = [];
      const toolCalls: NormalizedToolCall[] = [];

      for (const part of parts) {
        if (typeof part.text === 'string' && part.text.trim()) {
          textChunks.push(part.text.trim());
        }
        if (part.functionCall && typeof part.functionCall.name === 'string') {
          const args =
            part.functionCall.args && typeof part.functionCall.args === 'object' && !Array.isArray(part.functionCall.args)
              ? (part.functionCall.args as Record<string, unknown>)
              : {};
          toolCalls.push({
            id: `gem-tc-${Date.now()}-${toolCalls.length}`,
            name: decodeWireToolName(part.functionCall.name),
            arguments: args,
          });
        }
      }

      return {
        success: true,
        statusCode: 200,
        content: textChunks.join('\n').trim(),
        toolCalls,
        subsystems: ['GEMINI_NEURAL_UPLINK', toolCalls.length > 0 ? 'TOOL_CALLING_ACTIVE' : 'COGNITIVE_CORE'],
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      return {
        success: false,
        content: options?.signal?.aborted
          ? 'Tool orchestration cancelled by operator.'
          : isTimeout
          ? `Google Gemini tool call request timed out (${timeoutMs}ms).`
          : `Google Gemini network connection unreachable: ${err?.message || 'Network anomaly'}.`,
        toolCalls: [],
        isTemporaryServerError: isTimeout && !options?.signal?.aborted,
        rawError: err?.message,
        subsystems: [options?.signal?.aborted ? 'ORCHESTRATION_CANCELLED' : 'NET_ANOMALY'],
      };
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
    }
  }

  public async generateResponse(
    apiKey: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string
  ): Promise<ProviderExecutionResult> {
    const targetModel = model?.trim() || this.defaultModel;

    // Format conversation history for Gemini API
    const contents: Array<{ role: 'user' | 'model'; parts: [{ text: string }] }> = [];

    const recentHistory = history.slice(-10);
    for (const turn of recentHistory) {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }

    contents.push({
      role: 'user',
      parts: [{ text: userMessage }],
    });

    const requestBody = {
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 1024,
      },
    };

    const maxAttempts = 2;
    let attempt = 0;

    while (attempt < maxAttempts) {
      attempt++;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${apiKey}`;
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          const status = response.status;
          const apiErrorMsg = (errorData as any)?.error?.message || '';

          if (status === 503 && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 1200 * attempt));
            continue;
          }

          if (status === 429) {
            return {
              success: false,
              statusCode: 429,
              isQuotaError: true,
              rawError: apiErrorMsg,
              content: `Sir, the primary Google Gemini neural uplink has reached bandwidth / quota saturation (HTTP 429). Details: ${apiErrorMsg || 'Quota exceeded'}.`,
              subsystems: ['GEMINI_QUOTA_SATURATION', 'BANDWIDTH_THROTTLE'],
            };
          }

          if (status === 503) {
            return {
              success: false,
              statusCode: 503,
              isTemporaryServerError: true,
              rawError: apiErrorMsg,
              content: `Google Gemini neural cluster capacity alert (HTTP 503): High demand spike. Details: ${apiErrorMsg || 'Service Unavailable'}.`,
              subsystems: ['GEMINI_CAPACITY_SPIKE'],
            };
          }

          if (status === 401 || status === 403) {
            return {
              success: false,
              statusCode: status,
              isAuthError: true,
              rawError: apiErrorMsg,
              content: `Google Gemini authentication failure (HTTP ${status}): The stored API key was rejected. Details: ${apiErrorMsg || 'Access denied'}.`,
              subsystems: ['AUTH_REJECTED'],
            };
          }

          return {
            success: false,
            statusCode: status,
            rawError: apiErrorMsg,
            content: `Google Gemini transmission error (HTTP ${status}): ${apiErrorMsg || 'Service error'}.`,
            subsystems: ['GEMINI_ERROR'],
          };
        }

        const data = (await response.json()) as any;
        const candidateText =
          data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ||
          'Directive acknowledged, Sir. No explicit textual data payload was returned by the inference model.';

        return {
          success: true,
          statusCode: 200,
          content: candidateText,
          subsystems: ['GEMINI_NEURAL_UPLINK', 'COGNITIVE_CORE'],
        };
      } catch (err: any) {
        clearTimeout(timeout);
        const isTimeout = err?.name === 'AbortError';

        if (attempt < maxAttempts && !isTimeout) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }

        return {
          success: false,
          isTemporaryServerError: isTimeout,
          rawError: err?.message,
          content: isTimeout
            ? 'Google Gemini neural uplink latency timeout (15.0s).'
            : `Google Gemini network connection unreachable: ${err?.message || 'Network anomaly'}.`,
          subsystems: ['NET_ANOMALY'],
        };
      }
    }

    return {
      success: false,
      isTemporaryServerError: true,
      content: `Google Gemini neural uplink retry exhaustion for model '${targetModel}'.`,
      subsystems: ['RETRY_EXHAUSTION'],
    };
  }

  public async testConnection(apiKey: string, model: string): Promise<TestProviderResult> {
    const startTime = performance.now();
    const targetModel = model?.trim() || this.defaultModel;

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${apiKey}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Ping test. Reply with one word: READY.' }] }],
        }),
      });

      const latencyMs = Math.round(performance.now() - startTime);

      if (response.ok) {
        const data = (await response.json()) as any;
        const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || 'READY';
        return {
          success: true,
          latencyMs,
          message: `Uplink Verified (HTTP 200). Latency: ${latencyMs}ms. Response: "${reply}"`,
        };
      }

      const errData = await response.json().catch(() => ({}));
      const msg = (errData as any)?.error?.message || `HTTP ${response.status}`;
      return {
        success: false,
        latencyMs,
        message: `Uplink Failed (HTTP ${response.status})`,
        error: msg,
      };
    } catch (err: any) {
      const latencyMs = Math.round(performance.now() - startTime);
      return {
        success: false,
        latencyMs,
        message: 'Connection Unreachable',
        error: err?.message || 'Host network error',
      };
    }
  }
}

export const geminiProvider = new GeminiProvider();
