/**
 * J.A.R.V.I.S. Shared Contract Types
 * Used across Electron Main, Preload bridge, and React Renderer.
 */

export interface SystemTelemetry {
  cpu: {
    usagePercent: number;
    model: string;
    cores: number;
    speedMHz: number;
    isRealHardware: boolean;
  };
  memory: {
    totalGB: number;
    usedGB: number;
    freeGB: number;
    usagePercent: number;
    isRealHardware: boolean;
  };
  battery: {
    percent: number;
    isCharging: boolean;
    powerState: 'AC_POWER' | 'BATTERY_OPTIMAL' | 'BATTERY_LOW' | 'SIMULATED_ARC_CELL';
    timeRemainingMinutes?: number;
    isRealHardware: boolean;
  };
  system: {
    platform: string;
    arch: string;
    hostname: string;
    uptimeSeconds: number;
    osVersion: string;
    protocolState: 'OPTIMAL' | 'ELEVATED' | 'DEFENSE' | 'DIAGNOSTIC';
    threatLevel: 'DEFCON 5' | 'DEFCON 4' | 'DEFCON 3';
    reactorFluxPercent: number;
  };
  timestamp: number;
}

export type CoreVisualState = 'idle' | 'listening' | 'processing' | 'speaking' | 'error';

export type StreamLifecycleState =
  | 'IDLE'
  | 'CONNECTING'
  | 'STREAMING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED';

export type OrchestratorStageDTO =
  | 'thinking'
  | 'selecting_tool'
  | 'waiting_for_approval'
  | 'executing_tool'
  | 'receiving_tool_result'
  | 'generating_final_response'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface ChatStreamEvent {
  requestId: string;
  type: 'start' | 'stage' | 'delta' | 'complete' | 'cancelled' | 'error';
  state: StreamLifecycleState;
  stage?: OrchestratorStageDTO;
  toolName?: string;
  stageDetail?: string;
  delta?: string;
  message?: ChatMessage;
  provider?: string;
  modelUsed?: string;
  failoverOccurred?: boolean;
  error?: {
    code: string;
    message: string;
    provider?: string;
  };
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'jarvis';
  content: string;
  timestamp: string;
  type?: 'text' | 'protocol' | 'diagnostic' | 'warning';
  metadata?: {
    confidenceScore?: number;
    executionTimeMs?: number;
    affectedSubsystems?: string[];
    provider?: string;
    modelUsed?: string;
    failoverOccurred?: boolean;
    primaryError?: string;
    routingReason?: string;
    attemptedProviders?: string[];
  };
}

export interface WindowControlPayload {
  action: 'minimize' | 'maximize' | 'close' | 'is-maximized';
}

export interface DiagnosticResult {
  subsystem: string;
  status: 'ONLINE' | 'STANDBY' | 'DEGRADED';
  integrity: number;
  detail: string;
}

export type CloudProviderId = 'gemini' | 'groq';
export type AIProviderId = CloudProviderId | 'local';

export type LocalBackendKind = 'ollama' | 'openjarvis_sidecar' | 'openai_compat';

export interface LocalBackendConfig {
  enabled: boolean;
  kind: LocalBackendKind;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  sidecarToken?: string;
}

export interface LocalBackendHealth {
  available: boolean;
  kind: LocalBackendKind;
  baseUrl: string;
  latencyMs: number;
  models: string[];
  activeModel: string;
  checkedAt: string;
  error?: string;
  errorCode?: string;
}

export interface ProviderConfig {
  primaryProvider: AIProviderId;
  backupProvider: AIProviderId | 'none';
  autoFailover: boolean;
  allowLocalToCloudFallback?: boolean;
  geminiModel: string;
  groqModel: string;
  local?: LocalBackendConfig;
}

export interface ProviderStatus {
  id: AIProviderId;
  name: string;
  model: string;
  hasKey: boolean;
  maskedKey: string | null;
  isEncrypted: boolean;
  storageType: 'WINDOWS_DPAPI' | 'LOOPBACK_CONFIG' | 'NONE';
  available?: boolean;
  detail?: string;
}

export interface MultiAIStatus {
  config: ProviderConfig;
  providers: Record<AIProviderId, ProviderStatus>;
}

export interface TestProviderResult {
  success: boolean;
  latencyMs: number;
  message: string;
  error?: string;
}

export interface MemoryStatusDTO {
  engine: 'sqlite_fts5' | 'json_fallback';
  available: boolean;
  dbPath: string;
  conversationCount: number;
  messageCount: number;
  factCount: number;
  quarantinedCount: number;
  traceCount: number;
  migrationCompleted: boolean;
  fts5Enabled: boolean;
  lastError?: string;
}

export interface MemoryFactDTO {
  id: string;
  content: string;
  category: 'preference' | 'project' | 'context' | 'note';
  trustTier: 'trusted' | 'auto' | 'quarantined';
  source: 'user_explicit' | 'assistant_extracted';
  createdAt: string;
}

export interface QuarantinedRecordDTO {
  id: string;
  suspiciousContent: string;
  reason: string;
  source: string;
  createdAt: string;
  reviewStatus: 'pending' | 'dismissed';
}

export type VoicePersonalityMode = 'CINEMATIC' | 'NATURAL';
export type VoiceActivationMethod = 'push_to_talk' | 'wake_word';
export type SttProviderKind = 'groq_whisper' | 'local_sidecar' | 'none';

export interface VoiceConfigDTO {
  mode: VoicePersonalityMode;
  activationMethod: VoiceActivationMethod;
  sttProvider: SttProviderKind;
  speechSpeed: number;
  volume: number;
  muted: boolean;
  autoSpeak: boolean;
}

export interface VoiceStatusDTO {
  config: VoiceConfigDTO;
  sttAvailable: boolean;
  sttDetail: string;
  ttsAvailable: boolean;
  ttsDetail: string;
  wakeWord: {
    supported: boolean;
    engine: string;
    phrase: string;
    active: boolean;
    reason: string;
  };
}

export interface VoiceTranscribeResultDTO {
  success: boolean;
  text: string;
  provider: SttProviderKind;
  latencyMs: number;
  error?: string;
  errorCode?: string;
}

export type AutomationPermissionMode = 'TRUSTED' | 'STRICT_APPROVAL';

export interface ActionApprovalPromptDTO {
  approvalId: string;
  actionName: string;
  targetResource: string;
  reason: string;
  expectedEffect: string;
  expiresAt: string;
}

export interface ActionAuditLogDTO {
  actionId: string;
  actionName: string;
  sanitizedParams: Record<string, unknown>;
  riskTier: 'allowlisted_safe' | 'requires_approval' | 'forbidden';
  approvalState: 'auto_trusted' | 'approved' | 'rejected' | 'forbidden' | 'expired' | 'param_mismatch';
  success: boolean;
  detail: string;
  timestamp: string;
  error?: string;
}

export interface AutomationStatusDTO {
  permissionMode: AutomationPermissionMode;
  trustedActions: string[];
  approvalRequiredActions: string[];
  forbiddenActionsCount: number;
  recentLogs: ActionAuditLogDTO[];
}

export interface ActionExecutionResultDTO {
  toolCallId: string;
  toolName: string;
  allowed: boolean;
  success: boolean;
  riskTier: 'allowlisted_safe' | 'requires_approval' | 'forbidden';
  output?: unknown;
  error?: string;
  blockedReason?: string;
  durationMs: number;
}

export interface BackgroundAgentConfigDTO {
  lifecycleMode: 'service' | 'ui';
  uiCloseAction: 'hide_to_background' | 'exit_app';
  independentBackgroundExecution: boolean;
  startWithWindows: boolean;
  autoConnectCloud: boolean;
  autoRestartWorker: boolean;
  shutdownPolicy: 'finish_approved_tasks' | 'cancel_immediately';
  reconnectBaseDelayMs: number;
  cloudEndpointUrl: string;
}

export interface CloudSessionStatusDTO {
  providerLabel: string;
  state: string;
  sessionId: string | null;
  startedAt: string | null;
  gpuAvailable: boolean;
  capacityWarning?: string;
  lastError?: string;
}

export interface BackgroundAgentStatusDTO {
  running: boolean;
  pid: number | null;
  pipeName: string | null;
  startedAt: string | null;
  config: BackgroundAgentConfigDTO;
  cloudConnection: {
    state: string;
    transportConnected: boolean;
    authenticated: boolean;
    endpointUrl: string | null;
    sessionId: string | null;
    lastHeartbeatAt: string | null;
    reconnectAttempt: number;
    lastError: string | null;
  };
  cloudSession: CloudSessionStatusDTO;
  tasks: Array<{
    taskId: string;
    goal: string;
    state: string;
    completedStepIds?: string[];
    steps?: Array<{ stepId: string }>;
    pendingApproval?: { approvalId: string; stepId: string; toolName: string; reason: string };
    error?: string;
    updatedAt: string;
  }>;
  lastError?: string;
}

export interface SetKeyResult {
  success: boolean;
  error?: string;
}

export interface JarvisAPI {
  // Window Operations
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;

  // Telemetry Operations
  getSystemTelemetry: () => Promise<SystemTelemetry>;
  onTelemetryUpdate: (callback: (telemetry: SystemTelemetry) => void) => () => void;

  // AI Assistant Operations
  sendMessage: (text: string) => Promise<ChatMessage>;
  sendMessageStream: (requestId: string, text: string) => Promise<{ accepted: boolean; requestId: string; error?: string }>;
  cancelMessageStream: (requestId: string) => Promise<boolean>;
  onChatStreamEvent: (callback: (event: ChatStreamEvent) => void) => () => void;
  clearChatHistory: () => Promise<void>;
  getChatHistory: () => Promise<ChatMessage[]>;
  runDiagnostic: () => Promise<DiagnosticResult[]>;
  getAppInfo: () => Promise<{ name: string; version: string; electronVersion: string }>;

  // AI Neural Link Status & Configuration
  getAIStatus: () => Promise<MultiAIStatus>;
  setAIConfig: (config: Partial<ProviderConfig>) => Promise<ProviderConfig>;
  setApiKey: (provider: CloudProviderId, key: string) => Promise<SetKeyResult>;
  deleteApiKey: (provider: CloudProviderId) => Promise<boolean>;
  testProvider: (provider: AIProviderId) => Promise<TestProviderResult>;
  checkLocalBackendHealth: () => Promise<LocalBackendHealth>;

  // Persistent Memory Operations
  getMemoryStatus: () => Promise<MemoryStatusDTO>;
  listMemoryFacts: () => Promise<MemoryFactDTO[]>;
  addMemoryFact: (content: string, category?: MemoryFactDTO['category']) => Promise<{ accepted: boolean; reason?: string }>;
  removeMemoryFact: (factId: string) => Promise<boolean>;
  listQuarantinedMemory: () => Promise<QuarantinedRecordDTO[]>;
  dismissQuarantinedMemory: (id: string) => Promise<boolean>;
  exportMemoryBackup: () => Promise<{ success: boolean; path?: string; error?: string }>;

  // Voice Intelligence Operations
  getVoiceStatus: () => Promise<VoiceStatusDTO>;
  setVoiceConfig: (config: Partial<VoiceConfigDTO>) => Promise<VoiceConfigDTO>;
  transcribeVoiceAudio: (audioBytes: Uint8Array, mimeType: string, durationMs?: number) => Promise<VoiceTranscribeResultDTO>;

  // Trusted Desktop Automation Operations
  getAutomationStatus: () => Promise<AutomationStatusDTO>;
  setAutomationMode: (mode: AutomationPermissionMode) => Promise<AutomationStatusDTO>;
  executeAutomationAction: (actionName: string, args: Record<string, unknown>, reason?: string) => Promise<ActionExecutionResultDTO>;
  onActionApprovalRequest: (callback: (prompt: ActionApprovalPromptDTO) => void) => () => void;
  respondActionApproval: (approvalId: string, approved: boolean) => Promise<boolean>;

  // Cloud Brain & Windows Background Agent Operations
  getBackgroundAgentStatus: () => Promise<BackgroundAgentStatusDTO>;
  setBackgroundAgentConfig: (config: Partial<BackgroundAgentConfigDTO>) => Promise<BackgroundAgentConfigDTO>;
  startBackgroundAgent: () => Promise<boolean>;
  stopBackgroundAgent: () => Promise<boolean>;
  controlCloudSession: (action: 'start' | 'stop' | 'restart') => Promise<CloudSessionStatusDTO>;
}

declare global {
  interface Window {
    jarvisAPI: JarvisAPI;
  }
}
