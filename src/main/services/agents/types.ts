export type ToolRiskTier = 'allowlisted_safe' | 'requires_approval' | 'forbidden';

export type AgentExecutionState =
  | 'idle'
  | 'planning'
  | 'awaiting_approval'
  | 'executing_tool'
  | 'completed'
  | 'failed';

export interface ToolCallRequest {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  riskTier: ToolRiskTier;
  readOnly: boolean;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ToolExecutionResult {
  toolCallId: string;
  toolName: string;
  allowed: boolean;
  success: boolean;
  riskTier: ToolRiskTier;
  output?: unknown;
  error?: string;
  blockedReason?: string;
  durationMs: number;
}

export interface AgentTask {
  id: string;
  goal: string;
  plannedCalls: ToolCallRequest[];
  maxSteps?: number;
}

export interface AgentTraceRecord {
  traceId: string;
  taskId: string;
  agentId: string;
  stepIndex: number;
  state: AgentExecutionState;
  action: string;
  detail: string;
  timestamp: string;
  durationMs?: number;
}

export interface AgentRunResult {
  taskId: string;
  agentId: string;
  finalState: AgentExecutionState;
  success: boolean;
  summary: string;
  toolResults: ToolExecutionResult[];
  traces: AgentTraceRecord[];
  error?: string;
}

export type ApprovalHandler = (request: ToolCallRequest, reason: string) => Promise<boolean>;

export interface IToolRegistry {
  register(tool: ToolDefinition): void;
  get(name: string): ToolDefinition | undefined;
  listAllowedNames(): string[];
}

export interface IActionPolicyGate {
  evaluateAndExecute(
    request: ToolCallRequest,
    approvalHandler?: ApprovalHandler
  ): Promise<ToolExecutionResult>;
}

export interface ITraceRecorder {
  record(entry: AgentTraceRecord): void;
  getTraces(): AgentTraceRecord[];
}

export interface IAgent {
  readonly id: string;
  run(task: AgentTask, approvalHandler?: ApprovalHandler): Promise<AgentRunResult>;
}
