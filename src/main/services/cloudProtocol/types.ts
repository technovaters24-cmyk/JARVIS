export const CLOUD_PROTOCOL_VERSION = '1.0.0' as const;

export type CloudMessageType =
  | 'client.register'
  | 'auth.challenge'
  | 'auth.verify'
  | 'auth.ok'
  | 'heartbeat.ping'
  | 'heartbeat.pong'
  | 'chat.request'
  | 'chat.response'
  | 'task.create'
  | 'task.update'
  | 'tool.request'
  | 'tool.result'
  | 'approval.request'
  | 'approval.response'
  | 'task.cancel'
  | 'cloud.shutdown'
  | 'error';

export type CloudConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'AUTHENTICATING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'SHUTTING_DOWN'
  | 'ERROR';

export interface CloudEnvelope<T = Record<string, unknown>> {
  version: typeof CLOUD_PROTOCOL_VERSION;
  messageId: string;
  correlationId: string;
  sessionId: string;
  timestamp: string;
  type: CloudMessageType;
  payload: T;
}

export interface ClientRegisterPayload {
  clientId: string;
  deviceName: string;
  platform: 'win32';
  agentVersion: string;
  capabilities: string[];
}

export interface AuthChallengePayload {
  nonce: string;
  expiresAt: string;
}

export interface AuthVerifyPayload {
  clientId: string;
  tokenDigest: string;
  nonce: string;
}

export interface HeartbeatPayload {
  seq: number;
  activeTaskCount: number;
}

export interface ChatRequestPayload {
  prompt: string;
  specialistRole?: 'general' | 'planner' | 'system_analyst' | 'file_assistant';
  ephemeralContext?: Record<string, unknown>;
}

export interface ChatResponsePayload {
  content: string;
  model: string;
  specialistRole: string;
  finished: boolean;
}

export interface TaskCreatePayload {
  taskId: string;
  goal: string;
  steps: Array<{
    stepId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    dependsOn?: string[];
    idempotent?: boolean;
  }>;
}

export interface TaskUpdatePayload {
  taskId: string;
  state: string;
  stepId?: string;
  progressPercent: number;
  detail: string;
}

export interface ToolRequestPayload {
  taskId: string;
  stepId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  timeoutMs?: number;
}

export interface ToolResultPayload {
  taskId: string;
  stepId: string;
  toolName: string;
  success: boolean;
  output?: unknown;
  error?: string;
  errorCode?: string;
  durationMs: number;
}

export interface ApprovalRequestPayload {
  approvalId: string;
  taskId: string;
  stepId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  reason: string;
  impact: string;
  expiresAt: string;
}

export interface ApprovalResponsePayload {
  approvalId: string;
  approved: boolean;
  paramsHash: string;
  decidedAt: string;
}

export interface TaskCancelPayload {
  taskId: string;
  reason: string;
}

export interface CloudShutdownPayload {
  reason: string;
  gracePeriodMs: number;
  preserveMemory: true;
}

export interface CloudErrorPayload {
  code: string;
  message: string;
  retryable: boolean;
}

export interface CloudConnectionStatusSnapshot {
  state: CloudConnectionState;
  transportConnected: boolean;
  authenticated: boolean;
  endpointUrl: string | null;
  sessionId: string | null;
  lastHeartbeatAt: string | null;
  reconnectAttempt: number;
  lastError: string | null;
}

export interface CloudClientConfig {
  endpointUrl: string;
  clientId: string;
  authToken?: string;
  heartbeatIntervalMs?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  connectTimeoutMs?: number;
  authTimeoutMs?: number;
}
