import {
  createCloudEnvelope,
  validateCloudEnvelope,
  type ApprovalRequestPayload,
  type ApprovalResponsePayload,
  type CloudConnectionManager,
  type CloudEnvelope,
  type CloudErrorPayload,
  type TaskCancelPayload,
  type TaskCreatePayload,
  type TaskUpdatePayload,
  type ToolRequestPayload,
  type ToolResultPayload,
} from '../cloudProtocol';
import { canonicalToolArgsHash } from './autonomyPolicyEngine';
import type { LocalToolRegistry } from './localToolRegistry';
import type { CloudTaskRecord, TaskExecutionEngine } from './taskExecutionEngine';

export interface DispatchOutcome {
  handled: boolean;
  rejectedReason?: string;
  errorCode?: string;
}

/**
 * Authenticated Cloud Message Dispatcher:
 * CloudConnectionManager -> Validation -> LocalToolRegistry / AutonomyPolicyEngine -> TaskExecutionEngine -> Cloud Result Reporting.
 */
export class CloudMessageDispatcher {
  private readonly cloud: CloudConnectionManager;
  private readonly registry: LocalToolRegistry;
  private readonly taskEngine: TaskExecutionEngine;
  private readonly runningTasks: Map<string, Promise<CloudTaskRecord>>;

  constructor(options: {
    cloudConnection: CloudConnectionManager;
    registry: LocalToolRegistry;
    taskEngine: TaskExecutionEngine;
    runningTasks: Map<string, Promise<CloudTaskRecord>>;
  }) {
    this.cloud = options.cloudConnection;
    this.registry = options.registry;
    this.taskEngine = options.taskEngine;
    this.runningTasks = options.runningTasks;
  }

  private sendError(correlationId: string, code: string, message: string, retryable = false): void {
    const status = this.cloud.getStatus();
    const payload: CloudErrorPayload = { code, message, retryable };
    this.cloud.sendRaw(
      createCloudEnvelope('error', status.sessionId || '', correlationId || `err-${Date.now()}`, payload)
    );
  }

  private sendTaskUpdate(correlationId: string, task: CloudTaskRecord, stepId?: string, detail?: string): void {
    const total = Math.max(1, task.steps.length);
    const pct =
      task.state === 'COMPLETED'
        ? 100
        : Math.min(99, Math.round((task.completedStepIds.length / total) * 100));
    const payload: TaskUpdatePayload = {
      taskId: task.taskId,
      state: task.state,
      stepId,
      progressPercent: pct,
      detail: detail || task.error || `Task ${task.state}`,
    };
    const status = this.cloud.getStatus();
    this.cloud.sendRaw(
      createCloudEnvelope('task.update', status.sessionId || '', correlationId, payload)
    );
  }

  private sendPendingApprovalIfAny(correlationId: string, task: CloudTaskRecord): void {
    if (task.state !== 'WAITING_FOR_APPROVAL' || !task.pendingApproval) return;
    const pa = task.pendingApproval;
    const payload: ApprovalRequestPayload = {
      approvalId: pa.approvalId,
      taskId: task.taskId,
      stepId: pa.stepId,
      toolName: pa.toolName,
      arguments: pa.arguments,
      reason: pa.reason,
      impact: 'LOCAL_EXECUTION_REQUIRES_USER_APPROVAL',
      expiresAt: new Date(pa.expiresAtMs).toISOString(),
    };
    const status = this.cloud.getStatus();
    this.cloud.sendRaw(
      createCloudEnvelope('approval.request', status.sessionId || '', correlationId, payload)
    );
  }

  public async dispatch(rawEnvelope: unknown): Promise<DispatchOutcome> {
    const validated = validateCloudEnvelope(rawEnvelope);
    if (!validated.valid || !validated.envelope) {
      return {
        handled: false,
        errorCode: 'ERR_INVALID_ENVELOPE',
        rejectedReason: validated.error || 'Malformed cloud envelope.',
      };
    }

    const env: CloudEnvelope = validated.envelope;

    if (env.type === 'cloud.shutdown') {
      const graceMs = Number((env.payload as { gracePeriodMs?: number })?.gracePeriodMs ?? 3000);
      await this.taskEngine.handleCloudShutdown(this.runningTasks, graceMs);
      return { handled: true };
    }

    if (env.type === 'error') {
      return { handled: true };
    }

    // All command/task/tool dispatches strictly require an authenticated cloud session
    if (!this.cloud.isAuthenticated()) {
      const reason = `Rejected '${env.type}': cloud session is not authenticated.`;
      this.sendError(env.correlationId, 'ERR_UNAUTHENTICATED_SESSION', reason, false);
      return { handled: false, errorCode: 'ERR_UNAUTHENTICATED_SESSION', rejectedReason: reason };
    }

    switch (env.type) {
      case 'task.create':
        return await this.handleTaskCreate(env);
      case 'tool.request':
        return await this.handleToolRequest(env);
      case 'approval.response':
        return await this.handleApprovalResponse(env);
      case 'task.cancel':
        return this.handleTaskCancel(env);
      default:
        return {
          handled: false,
          errorCode: 'ERR_UNSUPPORTED_DISPATCH_TYPE',
          rejectedReason: `Unsupported cloud dispatch type '${env.type}'.`,
        };
    }
  }

  private async handleTaskCreate(env: CloudEnvelope): Promise<DispatchOutcome> {
    const p = env.payload as Partial<TaskCreatePayload>;
    if (
      typeof p.taskId !== 'string' ||
      !p.taskId.trim() ||
      typeof p.goal !== 'string' ||
      !Array.isArray(p.steps)
    ) {
      const reason = 'Invalid task.create payload: taskId, goal, and steps[] are required.';
      this.sendError(env.correlationId, 'ERR_INVALID_TASK_PAYLOAD', reason, false);
      return { handled: false, errorCode: 'ERR_INVALID_TASK_PAYLOAD', rejectedReason: reason };
    }

    try {
      const task = this.taskEngine.createTask(p.taskId.trim(), p.goal, p.steps);
      this.sendTaskUpdate(env.correlationId, task, undefined, 'Task created');
      const runPromise = this.taskEngine.executeTask(task.taskId, (progress) => {
        this.sendTaskUpdate(env.correlationId, progress);
      });
      this.runningTasks.set(task.taskId, runPromise);
      const finalRecord = await runPromise.finally(() => {
        this.runningTasks.delete(task.taskId);
      });
      this.sendPendingApprovalIfAny(env.correlationId, finalRecord);
      return { handled: true };
    } catch (err: any) {
      const reason = err?.message || 'Task creation/execution rejected.';
      this.sendError(env.correlationId, 'ERR_TASK_REJECTED', reason, false);
      return { handled: false, errorCode: 'ERR_TASK_REJECTED', rejectedReason: reason };
    }
  }

  private async handleToolRequest(env: CloudEnvelope): Promise<DispatchOutcome> {
    const p = env.payload as Partial<ToolRequestPayload>;
    if (
      typeof p.taskId !== 'string' ||
      !p.taskId.trim() ||
      typeof p.stepId !== 'string' ||
      !p.stepId.trim() ||
      typeof p.toolName !== 'string' ||
      !p.toolName.trim() ||
      !p.arguments ||
      typeof p.arguments !== 'object' ||
      Array.isArray(p.arguments)
    ) {
      const reason = 'Invalid tool.request payload.';
      this.sendError(env.correlationId, 'ERR_INVALID_TOOL_REQUEST', reason, false);
      return { handled: false, errorCode: 'ERR_INVALID_TOOL_REQUEST', rejectedReason: reason };
    }

    const res = await this.registry.executeTool(p.toolName, p.arguments, undefined, p.taskId);
    const status = this.cloud.getStatus();

    if (!res.success && res.errorCode === 'ERR_APPROVAL_REQUIRED') {
      const approvalPayload: ApprovalRequestPayload = {
        approvalId: `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        taskId: p.taskId,
        stepId: p.stepId,
        toolName: p.toolName,
        arguments: p.arguments,
        reason: res.error || 'Explicit local user approval required.',
        impact: 'LOCAL_EXECUTION_REQUIRES_USER_APPROVAL',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      };
      this.cloud.sendRaw(
        createCloudEnvelope('approval.request', status.sessionId || '', env.correlationId, approvalPayload)
      );
      return { handled: true };
    }

    const resultPayload: ToolResultPayload = {
      taskId: p.taskId,
      stepId: p.stepId,
      toolName: p.toolName,
      success: res.success,
      output: res.output,
      error: res.error,
      errorCode: res.errorCode,
      durationMs: res.durationMs,
    };
    this.cloud.sendRaw(
      createCloudEnvelope('tool.result', status.sessionId || '', env.correlationId, resultPayload)
    );
    return { handled: true };
  }

  private async handleApprovalResponse(env: CloudEnvelope): Promise<DispatchOutcome> {
    const p = env.payload as Partial<ApprovalResponsePayload> & { taskId?: string };
    if (
      typeof p.approvalId !== 'string' ||
      typeof p.approved !== 'boolean' ||
      typeof p.paramsHash !== 'string'
    ) {
      const reason = 'Invalid approval.response payload.';
      this.sendError(env.correlationId, 'ERR_INVALID_APPROVAL_RESPONSE', reason, false);
      return { handled: false, errorCode: 'ERR_INVALID_APPROVAL_RESPONSE', rejectedReason: reason };
    }

    const waitingTask = this.taskEngine
      .listTasks()
      .find(
        (t) =>
          t.state === 'WAITING_FOR_APPROVAL' &&
          t.pendingApproval?.approvalId === p.approvalId &&
          (!p.taskId || t.taskId === p.taskId)
      );

    if (!waitingTask) {
      const reason = `No pending approval task matching approvalId '${p.approvalId}'.`;
      this.sendError(env.correlationId, 'ERR_APPROVAL_NOT_FOUND', reason, false);
      return { handled: false, errorCode: 'ERR_APPROVAL_NOT_FOUND', rejectedReason: reason };
    }

    try {
      const expectedHash = canonicalToolArgsHash(
        waitingTask.pendingApproval!.toolName,
        waitingTask.pendingApproval!.arguments
      );
      if (p.paramsHash !== expectedHash) {
        throw new Error('Approval parameter hash mismatch.');
      }

      const runPromise = this.taskEngine.resumeTask(
        waitingTask.taskId,
        {
          approvalId: p.approvalId,
          approved: p.approved,
          paramsHash: p.paramsHash,
        },
        (progress) => {
          this.sendTaskUpdate(env.correlationId, progress);
        }
      );
      this.runningTasks.set(waitingTask.taskId, runPromise);
      const resumed = await runPromise.finally(() => {
        this.runningTasks.delete(waitingTask.taskId);
      });
      this.sendPendingApprovalIfAny(env.correlationId, resumed);
      return { handled: true };
    } catch (err: any) {
      const reason = err?.message || 'Approval resumption failed.';
      this.sendError(env.correlationId, 'ERR_APPROVAL_RESUME_FAILED', reason, false);
      return { handled: false, errorCode: 'ERR_APPROVAL_RESUME_FAILED', rejectedReason: reason };
    }
  }

  private handleTaskCancel(env: CloudEnvelope): DispatchOutcome {
    const p = env.payload as Partial<TaskCancelPayload>;
    if (typeof p.taskId !== 'string' || !p.taskId.trim()) {
      const reason = 'Invalid task.cancel payload: taskId is required.';
      this.sendError(env.correlationId, 'ERR_INVALID_TASK_CANCEL', reason, false);
      return { handled: false, errorCode: 'ERR_INVALID_TASK_CANCEL', rejectedReason: reason };
    }
    const cancelled = this.taskEngine.cancelTask(p.taskId.trim(), p.reason || 'Cancelled by cloud');
    const task = this.taskEngine.getTask(p.taskId.trim());
    if (cancelled && task) {
      this.sendTaskUpdate(env.correlationId, task, undefined, p.reason || 'Cancelled by cloud');
    }
    return { handled: true };
  }
}
