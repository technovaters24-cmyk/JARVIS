import { redactSensitiveText } from '../memory/safety';
import { LoopGuard } from './loopGuard';
import type {
  AgentExecutionState,
  AgentRunResult,
  AgentTask,
  AgentTraceRecord,
  ApprovalHandler,
  IActionPolicyGate,
  IAgent,
  ITraceRecorder,
  ToolExecutionResult,
} from './types';

export class InMemoryTraceRecorder implements ITraceRecorder {
  private readonly records: AgentTraceRecord[] = [];
  private readonly maxRecords: number;

  constructor(maxRecords = 200) {
    this.maxRecords = maxRecords;
  }

  public record(entry: AgentTraceRecord): void {
    this.records.push({
      ...entry,
      detail: redactSensitiveText(entry.detail),
    });
    if (this.records.length > this.maxRecords) {
      this.records.shift();
    }
  }

  public getTraces(): AgentTraceRecord[] {
    return this.records.map((r) => ({ ...r }));
  }
}

/**
 * Bounded, policy-gated modular agent runner inspired by OpenJarvis's BaseAgent + ToolUsingAgent.
 * Never executes arbitrary computer control; delegates all tool invocations to ActionPolicyGate.
 */
export class ModularAgentRunner implements IAgent {
  public readonly id: string;
  private readonly policyGate: IActionPolicyGate;
  private readonly traceRecorder: ITraceRecorder;

  constructor(options: {
    id?: string;
    policyGate: IActionPolicyGate;
    traceRecorder?: ITraceRecorder;
  }) {
    this.id = options.id || 'jarvis-modular-agent';
    this.policyGate = options.policyGate;
    this.traceRecorder = options.traceRecorder ?? new InMemoryTraceRecorder();
  }

  private emitTrace(
    traceId: string,
    taskId: string,
    stepIndex: number,
    state: AgentExecutionState,
    action: string,
    detail: string,
    durationMs?: number
  ): AgentTraceRecord {
    const entry: AgentTraceRecord = {
      traceId,
      taskId,
      agentId: this.id,
      stepIndex,
      state,
      action,
      detail: redactSensitiveText(detail),
      timestamp: new Date().toISOString(),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
    this.traceRecorder.record(entry);
    return entry;
  }

  public async run(task: AgentTask, approvalHandler?: ApprovalHandler): Promise<AgentRunResult> {
    const traceId = `trace-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const traces: AgentTraceRecord[] = [];
    const toolResults: ToolExecutionResult[] = [];
    const loopGuard = new LoopGuard({ maxSteps: task.maxSteps ?? 10 });

    traces.push(this.emitTrace(traceId, task.id, 0, 'planning', 'task_started', task.goal));

    try {
      for (let i = 0; i < task.plannedCalls.length; i++) {
        const call = task.plannedCalls[i];
        const stepIndex = i + 1;

        const guardVerdict = loopGuard.checkAndRecord(call);
        if (guardVerdict.blocked) {
          const msg = guardVerdict.reason || 'Blocked by LoopGuard';
          traces.push(
            this.emitTrace(traceId, task.id, stepIndex, 'failed', 'loop_guard_block', msg)
          );
          return {
            taskId: task.id,
            agentId: this.id,
            finalState: 'failed',
            success: false,
            summary: msg,
            toolResults,
            traces,
            error: msg,
          };
        }

        traces.push(
          this.emitTrace(
            traceId,
            task.id,
            stepIndex,
            'executing_tool',
            'tool_dispatch',
            `Dispatching allowlist check for '${call.toolName}'`
          )
        );

        const result = await this.policyGate.evaluateAndExecute(call, approvalHandler);
        toolResults.push(result);

        if (!result.allowed) {
          traces.push(
            this.emitTrace(
              traceId,
              task.id,
              stepIndex,
              'failed',
              'policy_blocked',
              result.blockedReason || result.error || 'Blocked by policy gate',
              result.durationMs
            )
          );
          return {
            taskId: task.id,
            agentId: this.id,
            finalState: 'failed',
            success: false,
            summary: result.blockedReason || `Action '${call.toolName}' was blocked.`,
            toolResults,
            traces,
            error: result.error,
          };
        }

        traces.push(
          this.emitTrace(
            traceId,
            task.id,
            stepIndex,
            'executing_tool',
            result.success ? 'tool_succeeded' : 'tool_failed',
            result.success
              ? `Tool '${call.toolName}' completed.`
              : `Tool '${call.toolName}' failed: ${result.error || 'Unknown error'}`,
            result.durationMs
          )
        );
      }

      traces.push(
        this.emitTrace(
          traceId,
          task.id,
          task.plannedCalls.length + 1,
          'completed',
          'task_completed',
          `Completed ${toolResults.length} governed tool step(s).`
        )
      );

      return {
        taskId: task.id,
        agentId: this.id,
        finalState: 'completed',
        success: true,
        summary: `Completed task '${task.goal}' cleanly with ${toolResults.length} step(s).`,
        toolResults,
        traces,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected agent runner error';
      traces.push(
        this.emitTrace(traceId, task.id, toolResults.length + 1, 'failed', 'agent_exception', message)
      );
      return {
        taskId: task.id,
        agentId: this.id,
        finalState: 'failed',
        success: false,
        summary: message,
        toolResults,
        traces,
        error: message,
      };
    }
  }
}
