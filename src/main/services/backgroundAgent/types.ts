import type { CloudConnectionStatusSnapshot, CloudSessionStatus } from '../cloudProtocol';
import type { CloudTaskRecord } from '../cloudAgent/taskExecutionEngine';
import type { LocalToolExecutionRecord } from '../cloudAgent/localToolRegistry';

export type CloudShutdownPolicy = 'finish_approved_tasks' | 'cancel_immediately';

export interface BackgroundAgentConfig {
  independentBackgroundExecution: boolean; // default: true
  startWithWindows: boolean; // default: true (app config default only; never alters OS startup in dev)
  autoConnectCloud: boolean; // default: true
  shutdownPolicy: CloudShutdownPolicy; // default: 'finish_approved_tasks'
  reconnectBaseDelayMs: number;
  cloudEndpointUrl: string;
}

export const DEFAULT_BACKGROUND_AGENT_CONFIG: BackgroundAgentConfig = {
  independentBackgroundExecution: true,
  startWithWindows: true,
  autoConnectCloud: true,
  shutdownPolicy: 'finish_approved_tasks',
  reconnectBaseDelayMs: 1000,
  cloudEndpointUrl: '',
};

export interface PipeRpcRequest {
  requestId: string;
  authToken: string;
  method:
    | 'agent.status'
    | 'tools.list'
    | 'tools.execute'
    | 'task.run'
    | 'task.cancel'
    | 'task.list'
    | 'cloud.connect'
    | 'cloud.disconnect'
    | 'shutdown.graceful';
  params?: Record<string, unknown>;
}

export interface PipeRpcResponse {
  requestId: string;
  success: boolean;
  data?: unknown;
  error?: string;
  errorCode?: string;
}

export interface BackgroundAgentStatusSnapshot {
  running: boolean;
  pid: number | null;
  pipeName: string | null;
  startedAt: string | null;
  config: BackgroundAgentConfig;
  cloudConnection: CloudConnectionStatusSnapshot;
  cloudSession: CloudSessionStatus;
  tasks: CloudTaskRecord[];
  recentToolLogs: LocalToolExecutionRecord[];
  lastError?: string;
}
