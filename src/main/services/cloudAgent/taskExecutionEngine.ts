import * as crypto from 'crypto';
import { canonicalToolArgsHash, type PolicyEvaluationContext } from './autonomyPolicyEngine';
import type { LocalToolExecutionRecord, LocalToolRegistry } from './localToolRegistry';

export type CloudTaskState =
  | 'CREATED'
  | 'PLANNING'
  | 'WAITING_FOR_APPROVAL'
  | 'READY'
  | 'RUNNING'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'INTERRUPTED';

export interface CloudTaskStepSpec {
  stepId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  dependsOn?: string[];
  idempotent?: boolean;
  maxRetries?: number;
  approvalToken?: PolicyEvaluationContext['approvalToken'];
}

export interface PendingTaskApproval {
  approvalId: string;
  stepId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  paramsHash: string;
  reason: string;
  expiresAtMs: number;
}

export interface CloudTaskRecord {
  taskId: string;
  goal: string;
  state: CloudTaskState;
  steps: CloudTaskStepSpec[];
  completedStepIds: string[];
  results: Record<string, LocalToolExecutionRecord>;
  pendingApproval?: PendingTaskApproval;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface TaskApprovalResumeInput {
  approvalId: string;
  approved: boolean;
  paramsHash: string;
  expiresAtMs?: number;
}

export interface CloudShutdownReport {
  acceptingNewTasks: false;
  finishedTaskIds: string[];
  unresolvedTaskIds: string[];
  pendingApprovalTaskIds: string[];
}

/**
 * Ephemeral local Windows Task Execution Engine supporting 10 lifecycle states,
 * dependency ordering, concurrent/duplicate execution locks, approval resumption,
 * and graceful cloud shutdown.
 * Note: Task maps are in-memory only; cross-restart crash recovery is not implemented locally.
 */
export class TaskExecutionEngine {
  private readonly registry: LocalToolRegistry;
  private readonly tasks = new Map<string, CloudTaskRecord>();
  private readonly executedStepKeys = new Set<string>();
  private readonly activeTaskIds = new Set<string>();
  private readonly taskAbortControllers = new Map<string, AbortController>();
  private acceptingNewTasks = true;

  constructor(registry: LocalToolRegistry) {
    this.registry = registry;
  }

  public isAcceptingTasks(): boolean {
    return this.acceptingNewTasks;
  }

  public resetAcceptingTasks(): void {
    this.acceptingNewTasks = true;
  }

  public createTask(taskId: string, goal: string, steps: CloudTaskStepSpec[]): CloudTaskRecord {
    if (!this.acceptingNewTasks) {
      throw new Error('Rejecting new task: cloud shutdown is in progress.');
    }
    if (this.tasks.has(taskId)) {
      throw new Error(`Duplicate taskId '${taskId}' rejected.`);
    }

    const now = new Date().toISOString();
    const record: CloudTaskRecord = {
      taskId,
      goal,
      state: 'CREATED',
      steps: steps.map((s) => ({ ...s })),
      completedStepIds: [],
      results: {},
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(taskId, record);
    return this.snapshotTask(record);
  }

  public getTask(taskId: string): CloudTaskRecord | undefined {
    const t = this.tasks.get(taskId);
    return t ? this.snapshotTask(t) : undefined;
  }

  public listTasks(): CloudTaskRecord[] {
    return Array.from(this.tasks.values()).map((t) => this.snapshotTask(t));
  }

  private snapshotTask(t: CloudTaskRecord): CloudTaskRecord {
    return {
      ...t,
      steps: [...t.steps],
      completedStepIds: [...t.completedStepIds],
      results: { ...t.results },
    };
  }

  public cancelTask(taskId: string, reason = 'Cancelled'): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;
    if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELLED') {
      return false;
    }
    this.taskAbortControllers.get(taskId)?.abort();
    task.state = 'CANCELLED';
    task.pendingApproval = undefined;
    task.error = reason;
    task.updatedAt = new Date().toISOString();
    return true;
  }

  public async resumeTask(
    taskId: string,
    approval: TaskApprovalResumeInput,
    onProgress?: (task: CloudTaskRecord) => void
  ): Promise<CloudTaskRecord> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Unknown taskId '${taskId}'.`);
    }
    if (task.state !== 'WAITING_FOR_APPROVAL' || !task.pendingApproval) {
      throw new Error(`Task '${taskId}' is not waiting for approval (state=${task.state}).`);
    }
    const pending = task.pendingApproval;
    if (approval.approvalId !== pending.approvalId) {
      throw new Error(`Approval ID mismatch for task '${taskId}'.`);
    }
    if (Date.now() > (approval.expiresAtMs ?? pending.expiresAtMs)) {
      task.pendingApproval = undefined;
      task.state = 'FAILED';
      task.error = 'Pending approval expired before resumption.';
      task.updatedAt = new Date().toISOString();
      onProgress?.(this.snapshotTask(task));
      return this.snapshotTask(task);
    }
    if (approval.paramsHash !== pending.paramsHash) {
      throw new Error(`Approval parameter hash mismatch for task '${taskId}'.`);
    }

    if (!approval.approved) {
      task.pendingApproval = undefined;
      task.state = 'CANCELLED';
      task.error = `Operation '${pending.toolName}' rejected by user.`;
      task.updatedAt = new Date().toISOString();
      onProgress?.(this.snapshotTask(task));
      return this.snapshotTask(task);
    }

    const step = task.steps.find((s) => s.stepId === pending.stepId);
    if (!step) {
      throw new Error(`Pending step '${pending.stepId}' not found in task '${taskId}'.`);
    }
    step.approvalToken = {
      approvalId: approval.approvalId,
      taskId,
      paramsHash: approval.paramsHash,
      expiresAtMs: approval.expiresAtMs ?? pending.expiresAtMs,
      approved: true,
    };
    task.pendingApproval = undefined;
    task.error = undefined;
    return await this.executeTask(taskId, onProgress);
  }

  public async executeTask(
    taskId: string,
    onProgress?: (task: CloudTaskRecord) => void
  ): Promise<CloudTaskRecord> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Unknown taskId '${taskId}'.`);
    }

    if (task.state === 'CANCELLED') {
      return this.snapshotTask(task);
    }

    if (this.activeTaskIds.has(taskId)) {
      throw new Error(`Concurrent execution prevented: task '${taskId}' is already running.`);
    }

    this.activeTaskIds.add(taskId);
    const controller = new AbortController();
    this.taskAbortControllers.set(taskId, controller);

    const transition = (next: CloudTaskState, error?: string) => {
      task.state = next;
      if (error !== undefined) task.error = error;
      task.updatedAt = new Date().toISOString();
      onProgress?.(this.snapshotTask(task));
    };

    try {
      if (task.state === 'CREATED') {
        transition('PLANNING');
      }
      transition('READY');
      transition('RUNNING');

      for (const step of task.steps) {
        if (controller.signal.aborted || (task.state as CloudTaskState) === 'CANCELLED' || (task.state as CloudTaskState) === 'INTERRUPTED') {
          return this.snapshotTask(task);
        }

        // Preserve previously completed steps when resuming from WAITING_FOR_APPROVAL
        if (task.completedStepIds.includes(step.stepId)) {
          continue;
        }

        // Dependency verification
        for (const dep of step.dependsOn ?? []) {
          if (!task.completedStepIds.includes(dep)) {
            transition('FAILED', `Unsatisfied dependency '${dep}' for step '${step.stepId}'.`);
            return this.snapshotTask(task);
          }
        }

        const execKey = `${taskId}:${step.stepId}`;
        if (this.executedStepKeys.has(execKey)) {
          transition('FAILED', `Duplicate step execution prevented for '${step.stepId}'.`);
          return this.snapshotTask(task);
        }

        this.executedStepKeys.add(execKey);
        const maxAttempts = step.idempotent === true ? Math.max(1, (step.maxRetries ?? 0) + 1) : 1;
        let result!: LocalToolExecutionRecord;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          result = await this.registry.executeTool(step.toolName, step.arguments, step.approvalToken, taskId);
          if (result.success || result.errorCode === 'ERR_APPROVAL_REQUIRED') break;
          if (attempt < maxAttempts && !controller.signal.aborted) {
            await new Promise((r) => setTimeout(r, 20 * attempt));
          }
        }
        task.results[step.stepId] = result;

        if (!result.success) {
          if (result.errorCode === 'ERR_APPROVAL_REQUIRED') {
            this.executedStepKeys.delete(execKey);
            task.pendingApproval = {
              approvalId: `apr-${crypto.randomBytes(6).toString('hex')}`,
              stepId: step.stepId,
              toolName: step.toolName,
              arguments: { ...step.arguments },
              paramsHash: canonicalToolArgsHash(step.toolName, step.arguments),
              reason: result.error || `Tool '${step.toolName}' requires user approval.`,
              expiresAtMs: Date.now() + 5 * 60 * 1000,
            };
            transition('WAITING_FOR_APPROVAL', result.error);
            return this.snapshotTask(task);
          }
          transition('FAILED', result.error || `Step '${step.stepId}' failed.`);
          return this.snapshotTask(task);
        }

        task.completedStepIds.push(step.stepId);
      }

      if (controller.signal.aborted) {
        return this.snapshotTask(task);
      }

      transition('VERIFYING');
      const allDone = task.steps.every((s) => task.completedStepIds.includes(s.stepId));
      if (!allDone) {
        transition('FAILED', 'Task verification failed: incomplete steps.');
        return this.snapshotTask(task);
      }

      transition('COMPLETED');
      return this.snapshotTask(task);
    } finally {
      this.activeTaskIds.delete(taskId);
      this.taskAbortControllers.delete(taskId);
    }
  }

  /**
   * Graceful Cloud Shutdown (§11):
   * Stops accepting new tasks, waits for currently running/safe tasks up to gracePeriodMs,
   * interrupts pending/waiting tasks safely (preserving pending approvals), and reports unresolved task IDs.
   */
  public async handleCloudShutdown(
    runningPromises: Map<string, Promise<CloudTaskRecord>>,
    gracePeriodMs = 3000
  ): Promise<CloudShutdownReport> {
    this.acceptingNewTasks = false;
    const finishedTaskIds: string[] = [];
    const unresolvedTaskIds: string[] = [];
    const pendingApprovalTaskIds: string[] = [];

    if (runningPromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(runningPromises.values())),
        new Promise((r) => setTimeout(r, gracePeriodMs)),
      ]);
    }

    for (const task of this.tasks.values()) {
      if (task.state === 'COMPLETED') {
        finishedTaskIds.push(task.taskId);
      } else if (task.state === 'WAITING_FOR_APPROVAL') {
        pendingApprovalTaskIds.push(task.taskId);
        unresolvedTaskIds.push(task.taskId);
      } else if (task.state !== 'FAILED' && task.state !== 'CANCELLED') {
        this.taskAbortControllers.get(task.taskId)?.abort();
        task.state = 'INTERRUPTED';
        task.error = 'Suspended cleanly due to cloud shutdown.';
        task.updatedAt = new Date().toISOString();
        unresolvedTaskIds.push(task.taskId);
      }
    }

    return {
      acceptingNewTasks: false,
      finishedTaskIds,
      unresolvedTaskIds,
      pendingApprovalTaskIds,
    };
  }
}
