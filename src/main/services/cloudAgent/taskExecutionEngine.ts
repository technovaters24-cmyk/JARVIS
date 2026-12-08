import type { PolicyEvaluationContext } from './autonomyPolicyEngine';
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
  approvalToken?: PolicyEvaluationContext['approvalToken'];
}

export interface CloudTaskRecord {
  taskId: string;
  goal: string;
  state: CloudTaskState;
  steps: CloudTaskStepSpec[];
  completedStepIds: string[];
  results: Record<string, LocalToolExecutionRecord>;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface CloudShutdownReport {
  acceptingNewTasks: false;
  finishedTaskIds: string[];
  unresolvedTaskIds: string[];
}

/**
 * Ephemeral local Windows Task Execution Engine supporting 10 lifecycle states,
 * dependency ordering, duplicate/non-idempotent execution guards, and graceful cloud shutdown.
 * Stores transient execution state in memory only (no permanent local conversational DB).
 */
export class TaskExecutionEngine {
  private readonly registry: LocalToolRegistry;
  private readonly tasks = new Map<string, CloudTaskRecord>();
  private readonly executedStepKeys = new Set<string>();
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
    task.state = 'CANCELLED';
    task.error = reason;
    task.updatedAt = new Date().toISOString();
    return true;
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

    const transition = (next: CloudTaskState, error?: string) => {
      task.state = next;
      if (error) task.error = error;
      task.updatedAt = new Date().toISOString();
      onProgress?.(this.snapshotTask(task));
    };

    transition('PLANNING');
    transition('READY');
    transition('RUNNING');

    for (const step of task.steps) {
      if ((task.state as CloudTaskState) === 'CANCELLED' || (task.state as CloudTaskState) === 'INTERRUPTED') {
        return this.snapshotTask(task);
      }

      // Dependency verification
      for (const dep of step.dependsOn ?? []) {
        if (!task.completedStepIds.includes(dep)) {
          transition('FAILED', `Unsatisfied dependency '${dep}' for step '${step.stepId}'.`);
          return this.snapshotTask(task);
        }
      }

      // Duplicate execution prevention
      const execKey = `${taskId}:${step.stepId}`;
      if (this.executedStepKeys.has(execKey)) {
        transition('FAILED', `Duplicate step execution prevented for '${step.stepId}'.`);
        return this.snapshotTask(task);
      }

      this.executedStepKeys.add(execKey);
      const result = await this.registry.executeTool(step.toolName, step.arguments, step.approvalToken);
      task.results[step.stepId] = result;

      if (!result.success) {
        if (result.errorCode === 'ERR_APPROVAL_REQUIRED') {
          // Allow re-attempt once valid approval arrives
          this.executedStepKeys.delete(execKey);
          transition('WAITING_FOR_APPROVAL', result.error);
          return this.snapshotTask(task);
        }
        transition('FAILED', result.error || `Step '${step.stepId}' failed.`);
        return this.snapshotTask(task);
      }

      task.completedStepIds.push(step.stepId);
    }

    transition('VERIFYING');
    const allDone = task.steps.every((s) => task.completedStepIds.includes(s.stepId));
    if (!allDone) {
      transition('FAILED', 'Task verification failed: incomplete steps.');
      return this.snapshotTask(task);
    }

    transition('COMPLETED');
    return this.snapshotTask(task);
  }

  /**
   * Graceful Cloud Shutdown (§9):
   * Stops accepting new tasks, waits for currently running/safe tasks up to gracePeriodMs,
   * interrupts pending/waiting tasks safely, and reports unresolved task IDs.
   */
  public async handleCloudShutdown(
    runningPromises: Map<string, Promise<CloudTaskRecord>>,
    gracePeriodMs = 3000
  ): Promise<CloudShutdownReport> {
    this.acceptingNewTasks = false;
    const finishedTaskIds: string[] = [];
    const unresolvedTaskIds: string[] = [];

    if (runningPromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(runningPromises.values())),
        new Promise((r) => setTimeout(r, gracePeriodMs)),
      ]);
    }

    for (const task of this.tasks.values()) {
      if (task.state === 'COMPLETED') {
        finishedTaskIds.push(task.taskId);
      } else if (task.state !== 'FAILED' && task.state !== 'CANCELLED') {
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
    };
  }
}
