import type { LocalBackendConfig } from '../../../shared/types';
import { validateLocalBackendConfig } from '../localBackend/validation';
import type { SttProviderKind, TranscribeRequest, TranscribeResult } from './types';

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB cap
export const MAX_RECORDING_DURATION_MS = 60000;

export type SttFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SttServiceDeps {
  getGroqApiKey: () => string | null;
  getLocalConfig: () => LocalBackendConfig | undefined;
  fetchImpl?: SttFetchLike;
}

/**
 * Speech-to-Text service keeping API credentials strictly inside Electron main.
 * Supports Groq Whisper API (cloud) and optional loopback OpenJarvis sidecar STT.
 */
export class VoiceSttService {
  private readonly deps: SttServiceDeps;

  constructor(deps: SttServiceDeps) {
    this.deps = deps;
  }

  public getAvailability(preferred: SttProviderKind): { available: boolean; detail: string } {
    if (preferred === 'none') {
      return { available: false, detail: 'Speech recognition disabled in settings.' };
    }
    if (preferred === 'groq_whisper') {
      const hasKey = Boolean(this.deps.getGroqApiKey());
      return hasKey
        ? { available: true, detail: 'Groq Whisper (whisper-large-v3-turbo) ready (cloud audio).' }
        : { available: false, detail: 'Groq API key required in Settings for Whisper STT.' };
    }
    const localCfg = this.deps.getLocalConfig();
    if (!localCfg?.enabled) {
      return { available: false, detail: 'Local AI sidecar disabled; enable local backend for offline STT.' };
    }
    const val = validateLocalBackendConfig(localCfg);
    if (!val.valid) {
      return { available: false, detail: val.errors.join(' ') };
    }
    return { available: true, detail: `Local loopback STT configured (${localCfg.baseUrl}).` };
  }

  public async transcribe(
    provider: SttProviderKind,
    req: TranscribeRequest
  ): Promise<TranscribeResult> {
    const start = performance.now();

    if (provider === 'none') {
      return {
        success: false,
        text: '',
        provider,
        latencyMs: 0,
        errorCode: 'STT_DISABLED',
        error: 'Speech recognition is disabled.',
      };
    }

    if (!req.audioBytes || req.audioBytes.byteLength < 64) {
      return {
        success: false,
        text: '',
        provider,
        latencyMs: 0,
        errorCode: 'ERR_AUDIO_EMPTY',
        error: 'Captured audio buffer is empty or too short.',
      };
    }

    if (req.audioBytes.byteLength > MAX_AUDIO_BYTES) {
      return {
        success: false,
        text: '',
        provider,
        latencyMs: 0,
        errorCode: 'ERR_AUDIO_TOO_LARGE',
        error: `Captured audio exceeds ${MAX_AUDIO_BYTES / (1024 * 1024)} MB safety limit.`,
      };
    }

    if (req.durationMs !== undefined && req.durationMs > MAX_RECORDING_DURATION_MS) {
      return {
        success: false,
        text: '',
        provider,
        latencyMs: 0,
        errorCode: 'ERR_DURATION_EXCEEDED',
        error: `Recording exceeded ${MAX_RECORDING_DURATION_MS / 1000}s limit.`,
      };
    }

    const fetchFn = this.deps.fetchImpl ?? ((input, init) => fetch(input, init));
    let endpoint = '';
    const headers: Record<string, string> = {};
    let model = '';

    if (provider === 'groq_whisper') {
      const key = this.deps.getGroqApiKey();
      if (!key) {
        return {
          success: false,
          text: '',
          provider,
          latencyMs: 0,
          errorCode: 'ERR_STT_NOT_CONFIGURED',
          error: 'Groq API key not configured. Add it in Settings or switch to text input.',
        };
      }
      endpoint = 'https://api.groq.com/openai/v1/audio/transcriptions';
      headers.Authorization = `Bearer ${key}`;
      model = 'whisper-large-v3-turbo';
    } else {
      const localCfg = this.deps.getLocalConfig();
      if (!localCfg?.enabled) {
        return {
          success: false,
          text: '',
          provider,
          latencyMs: 0,
          errorCode: 'ERR_LOCAL_STT_DISABLED',
          error: 'Local backend is disabled.',
        };
      }
      const val = validateLocalBackendConfig(localCfg);
      if (!val.valid || !val.normalizedBaseUrl) {
        return {
          success: false,
          text: '',
          provider,
          latencyMs: 0,
          errorCode: 'ERR_INVALID_LOCAL_URL',
          error: val.errors.join(' '),
        };
      }
      endpoint = `${val.normalizedBaseUrl}/v1/audio/transcriptions`;
      if (localCfg.sidecarToken?.trim()) {
        headers.Authorization = `Bearer ${localCfg.sidecarToken.trim()}`;
      }
      model = 'whisper-base';
    }

    const form = new FormData();
    const ext = req.mimeType.includes('wav') ? 'wav' : 'webm';
    const blob = new Blob([Buffer.from(req.audioBytes)], { type: req.mimeType || 'audio/webm' });
    form.append('file', blob, `voice-input.${ext}`);
    form.append('model', model);
    form.append('language', 'en');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);

    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: form,
        redirect: 'error',
        signal: controller.signal,
      });

      const latencyMs = Math.round(performance.now() - start);
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        return {
          success: false,
          text: '',
          provider,
          latencyMs,
          errorCode: `HTTP_${response.status}`,
          error: `Transcription request failed (HTTP ${response.status}): ${errBody.slice(0, 200)}`,
        };
      }

      const data = (await response.json()) as { text?: string };
      const text = (data?.text || '').trim();
      if (!text) {
        return {
          success: false,
          text: '',
          provider,
          latencyMs,
          errorCode: 'ERR_NO_SPEECH_DETECTED',
          error: 'No intelligible speech detected in recording.',
        };
      }

      return {
        success: true,
        text,
        provider,
        latencyMs,
      };
    } catch (err: any) {
      return {
        success: false,
        text: '',
        provider,
        latencyMs: Math.round(performance.now() - start),
        errorCode: err?.name === 'AbortError' ? 'ERR_STT_TIMEOUT' : 'ERR_STT_NETWORK',
        error: err?.message || 'Speech recognition transport error.',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
