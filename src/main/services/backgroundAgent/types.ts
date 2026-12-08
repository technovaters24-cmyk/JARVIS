import type { CloudConnectionStatusSnapshot, CloudSessionStatus } from '../cloudProtocol';
import type { CloudTaskRecord } from '../cloudAgent/taskExecutionEngine';
import type { LocalToolExecutionRecord } from '../cloudAgent/localToolRegistry';

export type CloudShutdownPolicy = 'finish_approved_tasks' | 'cancel_immediately';
export type AgentLifecycleMode = 'service' | 'ui';
export type UiCloseAction = 'hide_to_background' | 'exit_app';

export interface BackgroundAgentConfig {
  lifecycleMode: AgentLifecycleMode; // 'service' keeps agent alive when UI closes; 'ui' ties lifetime to UI
  uiCloseAction: UiCloseAction; // 'hide_to_background' vs 'exit_app'
  independentBackgroundExecution: boolean; // default: true
  startWithWindows: boolean; // default: true (app config default only; never alters OS startup in dev)
  autoConnectCloud: boolean; // default: true
  autoRestartWorker: boolean; // default: true
  shutdownPolicy: CloudShutdownPolicy; // default: 'finish_approved_tasks'
  reconnectBaseDelayMs: number;
  cloudEndpointUrl: string;
}

export const DEFAULT_BACKGROUND_AGENT_CONFIG: BackgroundAgentConfig = {
  lifecycleMode: 'service',
  uiCloseAction: 'hide_to_background',
  independentBackgroundExecution: true,
  startWithWindows: true,
  autoConnectCloud: true,
  autoRestartWorker: true,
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
    | 'task.resume'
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
