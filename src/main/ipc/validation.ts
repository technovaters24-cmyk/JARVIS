import type { IpcMainInvokeEvent, BrowserWindow } from 'electron';
import type {
  AIProviderId,
  BackgroundAgentConfigDTO,
  LocalBackendConfig,
  ProviderConfig,
  VoiceConfigDTO,
} from '../../shared/types';
import { validateLocalBackendConfig } from '../services/localBackend/validation';
import { isSecureCloudEndpoint } from '../services/cloudProtocol/cloudConnectionManager';

const VALID_VOICE_MODES: ReadonlySet<string> = new Set(['CINEMATIC', 'NATURAL']);
const VALID_ACTIVATION_METHODS: ReadonlySet<string> = new Set(['push_to_talk', 'wake_word']);
const VALID_STT_PROVIDERS: ReadonlySet<string> = new Set(['groq_whisper', 'local_sidecar', 'none']);
const ALLOWED_VOICE_KEYS: ReadonlySet<string> = new Set([
  'mode',
  'activationMethod',
  'sttProvider',
  'speechSpeed',
  'volume',
  'muted',
  'autoSpeak',
]);

export const MAX_CHAT_INPUT_CHARS = 32768;
const VALID_PROVIDERS: ReadonlySet<string> = new Set(['gemini', 'groq', 'local']);
const VALID_BACKUPS: ReadonlySet<string> = new Set(['gemini', 'groq', 'local', 'none']);

export function isValidAIProviderId(id: unknown): id is AIProviderId {
  return typeof id === 'string' && VALID_PROVIDERS.has(id);
}

/**
 * Verifies the IPC invocation originates from the active application BrowserWindow
 * on an expected local app/Vite origin, preventing untrusted frame invocation.
 */
export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent,
  mainWindow: BrowserWindow
): void {
  if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted IPC sender rejected.');
  }

  const frameUrl = event.senderFrame?.url || '';
  if (frameUrl) {
    const allowed =
      frameUrl.startsWith('file://') ||
      frameUrl.startsWith('http://localhost:5173') ||
      frameUrl.startsWith('http://127.0.0.1:5173');
    if (!allowed) {
      throw new Error('Untrusted IPC sender frame origin rejected.');
    }
  }
}

export function validateChatInput(text: unknown): string {
  if (typeof text !== 'string') {
    throw new Error('Invalid chat input: expected string.');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Invalid chat input: message cannot be empty.');
  }
  if (trimmed.length > MAX_CHAT_INPUT_CHARS) {
    throw new Error(`Invalid chat input: exceeds ${MAX_CHAT_INPUT_CHARS} character limit.`);
  }
  return trimmed;
}

export function validateProviderConfigPatch(
  raw: unknown,
  currentLocal?: LocalBackendConfig
): Partial<ProviderConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid AI configuration payload.');
  }

  const input = raw as Record<string, unknown>;
  const patch: Partial<ProviderConfig> = {};

  if (input.primaryProvider !== undefined) {
    if (!isValidAIProviderId(input.primaryProvider)) {
      throw new Error(`Invalid primaryProvider '${String(input.primaryProvider)}'.`);
    }
    patch.primaryProvider = input.primaryProvider;
  }

  if (input.backupProvider !== undefined) {
    if (typeof input.backupProvider !== 'string' || !VALID_BACKUPS.has(input.backupProvider)) {
      throw new Error(`Invalid backupProvider '${String(input.backupProvider)}'.`);
    }
    patch.backupProvider = input.backupProvider as AIProviderId | 'none';
  }

  if (input.autoFailover !== undefined) {
    if (typeof input.autoFailover !== 'boolean') {
      throw new Error('Invalid autoFailover flag: expected boolean.');
    }
    patch.autoFailover = input.autoFailover;
  }

  if (input.allowLocalToCloudFallback !== undefined) {
    if (typeof input.allowLocalToCloudFallback !== 'boolean') {
      throw new Error('Invalid allowLocalToCloudFallback flag: expected boolean.');
    }
    patch.allowLocalToCloudFallback = input.allowLocalToCloudFallback;
  }

  if (input.geminiModel !== undefined) {
    if (typeof input.geminiModel !== 'string' || !input.geminiModel.trim() || input.geminiModel.length > 128) {
      throw new Error('Invalid geminiModel name.');
    }
    patch.geminiModel = input.geminiModel.trim();
  }

  if (input.groqModel !== undefined) {
    if (typeof input.groqModel !== 'string' || !input.groqModel.trim() || input.groqModel.length > 128) {
      throw new Error('Invalid groqModel name.');
    }
    patch.groqModel = input.groqModel.trim();
  }

  if (input.local !== undefined) {
    if (!input.local || typeof input.local !== 'object' || Array.isArray(input.local)) {
      throw new Error('Invalid local backend configuration object.');
    }
    const merged: LocalBackendConfig = {
      enabled: false,
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3.5:2b',
      timeoutMs: 20000,
      ...(currentLocal || {}),
      ...(input.local as Partial<LocalBackendConfig>),
    };
    const check = validateLocalBackendConfig(merged);
    if (!check.valid) {
      throw new Error(`Invalid local backend configuration: ${check.errors.join(' ')}`);
    }
    patch.local = merged;
  }

  return patch;
}

export function validateVoiceConfigPatch(raw: unknown): Partial<VoiceConfigDTO> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid voice configuration payload: expected object.');
  }

  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!ALLOWED_VOICE_KEYS.has(key)) {
      throw new Error(`Unsupported voice configuration property '${key}'.`);
    }
  }

  const patch: Partial<VoiceConfigDTO> = {};

  if (input.mode !== undefined) {
    if (typeof input.mode !== 'string' || !VALID_VOICE_MODES.has(input.mode)) {
      throw new Error(`Invalid voice mode '${String(input.mode)}'.`);
    }
    patch.mode = input.mode as VoiceConfigDTO['mode'];
  }

  if (input.activationMethod !== undefined) {
    if (
      typeof input.activationMethod !== 'string' ||
      !VALID_ACTIVATION_METHODS.has(input.activationMethod)
    ) {
      throw new Error(`Invalid activationMethod '${String(input.activationMethod)}'.`);
    }
    patch.activationMethod = input.activationMethod as VoiceConfigDTO['activationMethod'];
  }

  if (input.sttProvider !== undefined) {
    if (typeof input.sttProvider !== 'string' || !VALID_STT_PROVIDERS.has(input.sttProvider)) {
      throw new Error(`Invalid sttProvider '${String(input.sttProvider)}'.`);
    }
    patch.sttProvider = input.sttProvider as VoiceConfigDTO['sttProvider'];
  }

  if (input.speechSpeed !== undefined) {
    if (
      typeof input.speechSpeed !== 'number' ||
      !Number.isFinite(input.speechSpeed) ||
      input.speechSpeed < 0.75 ||
      input.speechSpeed > 1.5
    ) {
      throw new Error('Invalid speechSpeed: expected finite number between 0.75 and 1.5.');
    }
    patch.speechSpeed = input.speechSpeed;
  }

  if (input.volume !== undefined) {
    if (
      typeof input.volume !== 'number' ||
      !Number.isFinite(input.volume) ||
      input.volume < 0 ||
      input.volume > 1
    ) {
      throw new Error('Invalid volume: expected finite number between 0.0 and 1.0.');
    }
    patch.volume = input.volume;
  }

  if (input.muted !== undefined) {
    if (typeof input.muted !== 'boolean') {
      throw new Error('Invalid muted flag: expected boolean.');
    }
    patch.muted = input.muted;
  }

  if (input.autoSpeak !== undefined) {
    if (typeof input.autoSpeak !== 'boolean') {
      throw new Error('Invalid autoSpeak flag: expected boolean.');
    }
    patch.autoSpeak = input.autoSpeak;
  }

  return patch;
}

export function validateBackgroundAgentConfigPatch(
  raw: unknown
): Partial<BackgroundAgentConfigDTO> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid background agent config payload.');
  }
  const input = raw as Record<string, unknown>;
  const allowed = new Set([
    'lifecycleMode',
    'uiCloseAction',
    'independentBackgroundExecution',
    'startWithWindows',
    'autoConnectCloud',
    'autoRestartWorker',
    'shutdownPolicy',
    'reconnectBaseDelayMs',
    'cloudEndpointUrl',
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new Error(`Unknown background agent config key '${key}'.`);
  }

  const patch: Partial<BackgroundAgentConfigDTO> = {};
  if (input.lifecycleMode !== undefined) {
    if (input.lifecycleMode !== 'service' && input.lifecycleMode !== 'ui') {
      throw new Error('Invalid lifecycleMode.');
    }
    patch.lifecycleMode = input.lifecycleMode;
  }
  if (input.uiCloseAction !== undefined) {
    if (input.uiCloseAction !== 'hide_to_background' && input.uiCloseAction !== 'exit_app') {
      throw new Error('Invalid uiCloseAction.');
    }
    patch.uiCloseAction = input.uiCloseAction;
  }
  if (input.autoRestartWorker !== undefined) {
    if (typeof input.autoRestartWorker !== 'boolean') {
      throw new Error('autoRestartWorker must be boolean.');
    }
    patch.autoRestartWorker = input.autoRestartWorker;
  }
  if (input.independentBackgroundExecution !== undefined) {
    if (typeof input.independentBackgroundExecution !== 'boolean') {
      throw new Error('independentBackgroundExecution must be boolean.');
    }
    patch.independentBackgroundExecution = input.independentBackgroundExecution;
  }
  if (input.startWithWindows !== undefined) {
    if (typeof input.startWithWindows !== 'boolean') {
      throw new Error('startWithWindows must be boolean.');
    }
    patch.startWithWindows = input.startWithWindows;
  }
  if (input.autoConnectCloud !== undefined) {
    if (typeof input.autoConnectCloud !== 'boolean') {
      throw new Error('autoConnectCloud must be boolean.');
    }
    patch.autoConnectCloud = input.autoConnectCloud;
  }
  if (input.shutdownPolicy !== undefined) {
    if (input.shutdownPolicy !== 'finish_approved_tasks' && input.shutdownPolicy !== 'cancel_immediately') {
      throw new Error('Invalid shutdownPolicy.');
    }
    patch.shutdownPolicy = input.shutdownPolicy;
  }
  if (input.reconnectBaseDelayMs !== undefined) {
    if (
      typeof input.reconnectBaseDelayMs !== 'number' ||
      !Number.isFinite(input.reconnectBaseDelayMs) ||
      input.reconnectBaseDelayMs < 200 ||
      input.reconnectBaseDelayMs > 60000
    ) {
      throw new Error('reconnectBaseDelayMs must be between 200 and 60000.');
    }
    patch.reconnectBaseDelayMs = input.reconnectBaseDelayMs;
  }
  if (input.cloudEndpointUrl !== undefined) {
    if (typeof input.cloudEndpointUrl !== 'string') {
      throw new Error('cloudEndpointUrl must be a string.');
    }
    const trimmed = input.cloudEndpointUrl.trim();
    if (trimmed.length > 0) {
      const check = isSecureCloudEndpoint(trimmed);
      if (!check.valid) throw new Error(check.reason || 'Invalid cloudEndpointUrl.');
    }
    patch.cloudEndpointUrl = trimmed;
  }
  return patch;
}
