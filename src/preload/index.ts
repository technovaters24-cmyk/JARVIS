import { contextBridge, ipcRenderer } from 'electron';
import type {
  JarvisAPI,
  SystemTelemetry,
  ChatMessage,
  DiagnosticResult,
  MultiAIStatus,
  ProviderConfig,
  SetKeyResult,
  TestProviderResult,
  AIProviderId,
  CloudProviderId,
  LocalBackendHealth,
  ChatStreamEvent,
  MemoryStatusDTO,
  MemoryFactDTO,
  QuarantinedRecordDTO,
  VoiceConfigDTO,
  VoiceStatusDTO,
  VoiceTranscribeResultDTO,
  AutomationPermissionMode,
  AutomationStatusDTO,
  ActionApprovalPromptDTO,
  ActionExecutionResultDTO,
  BackgroundAgentConfigDTO,
  BackgroundAgentStatusDTO,
  CloudSessionStatusDTO,
} from '../shared/types';

// Inlined IPC channel constants for strict sandboxed preload compatibility
// (Sandboxed preloads cannot use relative CommonJS requires)
const IPC = {
  WINDOW_MINIMIZE: 'jarvis:window:minimize',
  WINDOW_MAXIMIZE: 'jarvis:window:maximize',
  WINDOW_CLOSE: 'jarvis:window:close',
  WINDOW_IS_MAXIMIZED: 'jarvis:window:is-maximized',

  TELEMETRY_GET: 'jarvis:telemetry:get',
  TELEMETRY_STREAM: 'jarvis:telemetry:stream',

  CHAT_SEND: 'jarvis:chat:send',
  CHAT_STREAM_START: 'jarvis:chat:stream-start',
  CHAT_STREAM_CANCEL: 'jarvis:chat:stream-cancel',
  CHAT_STREAM_EVENT: 'jarvis:chat:stream-event',
  CHAT_CLEAR: 'jarvis:chat:clear',
  CHAT_GET_HISTORY: 'jarvis:chat:get-history',
  DIAGNOSTIC_RUN: 'jarvis:diagnostic:run',
  APP_INFO: 'jarvis:app:info',

  AI_STATUS: 'jarvis:ai:status',
  AI_SET_CONFIG: 'jarvis:ai:set-config',
  AI_SET_KEY: 'jarvis:ai:set-key',
  AI_DELETE_KEY: 'jarvis:ai:delete-key',
  AI_TEST_PROVIDER: 'jarvis:ai:test-provider',
  LOCAL_HEALTH: 'jarvis:local:health',

  MEMORY_STATUS: 'jarvis:memory:status',
  MEMORY_LIST_FACTS: 'jarvis:memory:list-facts',
  MEMORY_ADD_FACT: 'jarvis:memory:add-fact',
  MEMORY_REMOVE_FACT: 'jarvis:memory:remove-fact',
  MEMORY_LIST_QUARANTINE: 'jarvis:memory:list-quarantine',
  MEMORY_DISMISS_QUARANTINE: 'jarvis:memory:dismiss-quarantine',
  MEMORY_BACKUP: 'jarvis:memory:backup',

  VOICE_STATUS: 'jarvis:voice:status',
  VOICE_SET_CONFIG: 'jarvis:voice:set-config',
  VOICE_TRANSCRIBE: 'jarvis:voice:transcribe',

  AUTOMATION_STATUS: 'jarvis:automation:status',
  AUTOMATION_SET_MODE: 'jarvis:automation:set-mode',
  AUTOMATION_EXECUTE: 'jarvis:automation:execute',
  AUTOMATION_APPROVAL_REQUEST: 'jarvis:automation:approval-request',
  AUTOMATION_APPROVAL_RESPONSE: 'jarvis:automation:approval-response',

  BG_AGENT_STATUS: 'jarvis:bg-agent:status',
  BG_AGENT_SET_CONFIG: 'jarvis:bg-agent:set-config',
  BG_AGENT_START: 'jarvis:bg-agent:start',
  BG_AGENT_STOP: 'jarvis:bg-agent:stop',
  CLOUD_SESSION_CONTROL: 'jarvis:cloud:session-control',
} as const;

const api: JarvisAPI = {
  minimize: async () => {
    await ipcRenderer.invoke(IPC.WINDOW_MINIMIZE);
  },
  maximize: async () => {
    await ipcRenderer.invoke(IPC.WINDOW_MAXIMIZE);
  },
  close: async () => {
    await ipcRenderer.invoke(IPC.WINDOW_CLOSE);
  },
  isMaximized: async () => {
    return await ipcRenderer.invoke(IPC.WINDOW_IS_MAXIMIZED);
  },

  getSystemTelemetry: async (): Promise<SystemTelemetry> => {
    return await ipcRenderer.invoke(IPC.TELEMETRY_GET);
  },
  onTelemetryUpdate: (callback: (telemetry: SystemTelemetry) => void) => {
    const subscription = (_event: Electron.IpcRendererEvent, telemetry: SystemTelemetry) => {
      callback(telemetry);
    };
    ipcRenderer.on(IPC.TELEMETRY_STREAM, subscription);
    return () => {
      ipcRenderer.removeListener(IPC.TELEMETRY_STREAM, subscription);
    };
  },

  sendMessage: async (text: string): Promise<ChatMessage> => {
    return await ipcRenderer.invoke(IPC.CHAT_SEND, text);
  },
  sendMessageStream: async (requestId: string, text: string) => {
    return await ipcRenderer.invoke(IPC.CHAT_STREAM_START, requestId, text);
  },
  cancelMessageStream: async (requestId: string): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.CHAT_STREAM_CANCEL, requestId);
  },
  onChatStreamEvent: (callback: (event: ChatStreamEvent) => void) => {
    const subscription = (_event: Electron.IpcRendererEvent, payload: ChatStreamEvent) => {
      callback(payload);
    };
    ipcRenderer.on(IPC.CHAT_STREAM_EVENT, subscription);
    return () => {
      ipcRenderer.removeListener(IPC.CHAT_STREAM_EVENT, subscription);
    };
  },
  clearChatHistory: async (): Promise<void> => {
    await ipcRenderer.invoke(IPC.CHAT_CLEAR);
  },
  getChatHistory: async (): Promise<ChatMessage[]> => {
    return await ipcRenderer.invoke(IPC.CHAT_GET_HISTORY);
  },
  runDiagnostic: async (): Promise<DiagnosticResult[]> => {
    return await ipcRenderer.invoke(IPC.DIAGNOSTIC_RUN);
  },
  getAppInfo: async () => {
    return await ipcRenderer.invoke(IPC.APP_INFO);
  },

  getAIStatus: async (): Promise<MultiAIStatus> => {
    return await ipcRenderer.invoke(IPC.AI_STATUS);
  },
  setAIConfig: async (config: Partial<ProviderConfig>): Promise<ProviderConfig> => {
    return await ipcRenderer.invoke(IPC.AI_SET_CONFIG, config);
  },
  setApiKey: async (provider: CloudProviderId, key: string): Promise<SetKeyResult> => {
    return await ipcRenderer.invoke(IPC.AI_SET_KEY, provider, key);
  },
  deleteApiKey: async (provider: CloudProviderId): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.AI_DELETE_KEY, provider);
  },
  testProvider: async (provider: AIProviderId): Promise<TestProviderResult> => {
    return await ipcRenderer.invoke(IPC.AI_TEST_PROVIDER, provider);
  },
  checkLocalBackendHealth: async (): Promise<LocalBackendHealth> => {
    return await ipcRenderer.invoke(IPC.LOCAL_HEALTH);
  },

  getMemoryStatus: async (): Promise<MemoryStatusDTO> => {
    return await ipcRenderer.invoke(IPC.MEMORY_STATUS);
  },
  listMemoryFacts: async (): Promise<MemoryFactDTO[]> => {
    return await ipcRenderer.invoke(IPC.MEMORY_LIST_FACTS);
  },
  addMemoryFact: async (content: string, category?: MemoryFactDTO['category']) => {
    return await ipcRenderer.invoke(IPC.MEMORY_ADD_FACT, content, category);
  },
  removeMemoryFact: async (factId: string): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.MEMORY_REMOVE_FACT, factId);
  },
  listQuarantinedMemory: async (): Promise<QuarantinedRecordDTO[]> => {
    return await ipcRenderer.invoke(IPC.MEMORY_LIST_QUARANTINE);
  },
  dismissQuarantinedMemory: async (id: string): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.MEMORY_DISMISS_QUARANTINE, id);
  },
  exportMemoryBackup: async () => {
    return await ipcRenderer.invoke(IPC.MEMORY_BACKUP);
  },

  getVoiceStatus: async (): Promise<VoiceStatusDTO> => {
    return await ipcRenderer.invoke(IPC.VOICE_STATUS);
  },
  setVoiceConfig: async (config: Partial<VoiceConfigDTO>): Promise<VoiceConfigDTO> => {
    return await ipcRenderer.invoke(IPC.VOICE_SET_CONFIG, config);
  },
  transcribeVoiceAudio: async (
    audioBytes: Uint8Array,
    mimeType: string,
    durationMs?: number
  ): Promise<VoiceTranscribeResultDTO> => {
    return await ipcRenderer.invoke(IPC.VOICE_TRANSCRIBE, audioBytes, mimeType, durationMs);
  },

  getAutomationStatus: async (): Promise<AutomationStatusDTO> => {
    return await ipcRenderer.invoke(IPC.AUTOMATION_STATUS);
  },
  setAutomationMode: async (mode: AutomationPermissionMode): Promise<AutomationStatusDTO> => {
    return await ipcRenderer.invoke(IPC.AUTOMATION_SET_MODE, mode);
  },
  executeAutomationAction: async (
    actionName: string,
    args: Record<string, unknown>,
    reason?: string
  ): Promise<ActionExecutionResultDTO> => {
    return await ipcRenderer.invoke(IPC.AUTOMATION_EXECUTE, actionName, args, reason);
  },
  onActionApprovalRequest: (callback: (prompt: ActionApprovalPromptDTO) => void) => {
    const sub = (_event: Electron.IpcRendererEvent, prompt: ActionApprovalPromptDTO) => {
      callback(prompt);
    };
    ipcRenderer.on(IPC.AUTOMATION_APPROVAL_REQUEST, sub);
    return () => {
      ipcRenderer.removeListener(IPC.AUTOMATION_APPROVAL_REQUEST, sub);
    };
  },
  respondActionApproval: async (approvalId: string, approved: boolean): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.AUTOMATION_APPROVAL_RESPONSE, approvalId, approved);
  },

  getBackgroundAgentStatus: async (): Promise<BackgroundAgentStatusDTO> => {
    return await ipcRenderer.invoke(IPC.BG_AGENT_STATUS);
  },
  setBackgroundAgentConfig: async (
    config: Partial<BackgroundAgentConfigDTO>
  ): Promise<BackgroundAgentConfigDTO> => {
    return await ipcRenderer.invoke(IPC.BG_AGENT_SET_CONFIG, config);
  },
  startBackgroundAgent: async (): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.BG_AGENT_START);
  },
  stopBackgroundAgent: async (): Promise<boolean> => {
    return await ipcRenderer.invoke(IPC.BG_AGENT_STOP);
  },
  controlCloudSession: async (action: 'start' | 'stop' | 'restart'): Promise<CloudSessionStatusDTO> => {
    return await ipcRenderer.invoke(IPC.CLOUD_SESSION_CONTROL, action);
  },
};

// Secure bridge exposure into the renderer's main world
contextBridge.exposeInMainWorld('jarvisAPI', api);
