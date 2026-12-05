export type VoicePersonalityMode = 'CINEMATIC' | 'NATURAL';
export type VoiceActivationMethod = 'push_to_talk' | 'wake_word';
export type SttProviderKind = 'groq_whisper' | 'local_sidecar' | 'none';

export interface VoiceConfig {
  mode: VoicePersonalityMode;
  activationMethod: VoiceActivationMethod;
  sttProvider: SttProviderKind;
  speechSpeed: number; // 0.75..1.5
  volume: number; // 0.0..1.0
  muted: boolean;
  autoSpeak: boolean;
}

export interface WakeWordStatus {
  supported: boolean;
  engine: string;
  phrase: string;
  active: boolean;
  reason: string;
}

export interface VoiceSubsystemStatus {
  config: VoiceConfig;
  sttAvailable: boolean;
  sttDetail: string;
  ttsAvailable: boolean;
  ttsDetail: string;
  wakeWord: WakeWordStatus;
}

export interface TranscribeRequest {
  audioBytes: Uint8Array;
  mimeType: string;
  durationMs?: number;
}

export interface TranscribeResult {
  success: boolean;
  text: string;
  provider: SttProviderKind;
  latencyMs: number;
  error?: string;
  errorCode?: string;
}

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  mode: 'CINEMATIC',
  activationMethod: 'push_to_talk',
  sttProvider: 'groq_whisper',
  speechSpeed: 1.0,
  volume: 0.9,
  muted: false,
  autoSpeak: true,
};
