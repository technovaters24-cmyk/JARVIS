import { LoopGuard } from './loopGuard';
import {
  validateToolArguments,
  type ProviderToolDefinition,
  type ToolCompletionResult,
  type ToolTurnMessage,
} from './toolSchema';
import { redactSensitiveText } from '../memory/safety';
import type { ToolExecutionResult } from './types';

export type OrchestratorStage =
  | 'thinking'
  | 'selecting_tool'
  | 'waiting_for_approval'
  | 'executing_tool'
  | 'receiving_tool_result'
  | 'generating_final_response'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface OrchestratorProgressEvent {
  stage: OrchestratorStage;
  round: number;
  toolName?: string;
  detail: string;
  providerName?: string;
  modelUsed?: string;
}

export interface OrchestratorToolStep {
  round: number;
  toolName: string;
  allowed: boolean;
  success: boolean;
  durationMs: number;
  error?: string;
}

export interface OrchestrationResult {
  success: boolean;
  cancelled?: boolean;
  content: string;
  provider: string;
  providerName: string;
  modelUsed: string;
  failoverOccurred: boolean;
  latencyMs: number;
  roundsUsed: number;
  toolSteps: OrchestratorToolStep[];
  subsystems: string[];
}

export type ToolAwareModelCaller = (
  messages: ToolTurnMessage[],
  tools: ProviderToolDefinition[],
  options: { signal?: AbortSignal; timeoutMs?: number }
) => Promise<
  ToolCompletionResult & {
    provider: string;
    providerName: string;
    modelUsed: string;
    failoverOccurred: boolean;
  }
>;

export type ToolActionExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  meta: { reason: string }
) => Promise<ToolExecutionResult>;

export interface AgentOrchestratorOptions {
  callModel: ToolAwareModelCaller;
  tools: ProviderToolDefinition[];
  executeTool: ToolActionExecutor;
  recordTrace?: (entry: {
    traceId: string;
    agentId: string;
    taskId: string;
    toolName?: string;
    executionState: string;
    detail: string;
    timestamp: string;
  }) => void;
  maxRounds?: number;
  timeoutMs?: number;
}

const HARD_MAX_ROUNDS = 6;

/**
 * Bounded, cancellable multi-round AI tool-calling orchestrator.
 * Normalizes provider tool calls, validates schemas strictly, enforces LoopGuard + ActionPolicyGate,
 * feeds structured results back to the model, and logs sanitized traces.
 */
export class AgentOrchestrator {
  private readonly callModel: ToolAwareModelCaller;
  private readonly tools: ProviderToolDefinition[];
  private readonly toolMap = new Map<string, ProviderToolDefinition>();
  private readonly executeTool: ToolActionExecutor;
  private readonly recordTrace?: AgentOrchestratorOptions['recordTrace'];
  private readonly maxRounds: number;
  private readonly timeoutMs: number;

  constructor(options: AgentOrchestratorOptions) {
    this.callModel = options.callModel;
    this.tools = options.tools;
    for (const t of options.tools) {
      this.toolMap.set(t.name.toLowerCase(), t);
    }
    this.executeTool = options.executeTool;
    this.recordTrace = options.recordTrace;
    this.maxRounds = Math.min(HARD_MAX_ROUNDS, Math.max(1, options.maxRounds ?? 4));
    this.timeoutMs = options.timeoutMs ?? 45000;
  }

  private emitTrace(
    taskId: string,
    stage: OrchestratorStage,
    detail: string,
    toolName?: string
  ): void {
    this.recordTrace?.({
      traceId: `orch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: 'agent-orchestrator',
      taskId,
      toolName,
      executionState: stage,
      detail: redactSensitiveText(detail),
      timestamp: new Date().toISOString(),
    });
  }

  public async run(
    initialMessages: ToolTurnMessage[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (ev: OrchestratorProgressEvent) => void;
    }
  ): Promise<OrchestrationResult> {
    const startTime = performance.now();
    const taskId = `task-${Date.now()}`;
    const messages: ToolTurnMessage[] = [...initialMessages];
    const loopGuard = new LoopGuard({ maxSteps: this.maxRounds * 3, maxIdenticalCalls: 3 });
    const toolSteps: OrchestratorToolStep[] = [];

    const controller = new AbortController();
    const overallTimer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
      if (options.signal.aborted) {
        clearTimeout(overallTimer);
        return {
          success: false,
          cancelled: true,
          content: 'Orchestration cancelled by operator.',
          provider: 'none',
          providerName: 'Orchestrator',
          modelUsed: 'none',
          failoverOccurred: false,
          latencyMs: 0,
          roundsUsed: 0,
          toolSteps: [],
          subsystems: ['ORCHESTRATION_CANCELLED'],
        };
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let lastProvider = 'none';
    let lastProviderName = 'Neural Core';
    let lastModelUsed = 'none';
    let anyFailover = false;

    try {
      for (let round = 1; round <= this.maxRounds; round++) {
        if (controller.signal.aborted) {
          this.emitTrace(taskId, 'cancelled', 'Orchestration aborted before model round.');
          options?.onProgress?.({ stage: 'cancelled', round, detail: 'Cancelled by operator.' });
          return {
            success: false,
            cancelled: true,
            content: 'Directive cancelled by operator, Sir.',
            provider: lastProvider,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
            failoverOccurred: anyFailover,
            latencyMs: Math.round(performance.now() - startTime),
            roundsUsed: round - 1,
            toolSteps,
            subsystems: ['ORCHESTRATION_CANCELLED'],
          };
        }

        options?.onProgress?.({
          stage: round === 1 ? 'thinking' : 'generating_final_response',
          round,
          detail: round === 1 ? 'Analyzing directive and tool requirements...' : 'Synthesizing response from tool results...',
        });

        const modelResult = await this.callModel(messages, this.tools, {
          signal: controller.signal,
          timeoutMs: Math.min(20000, this.timeoutMs),
        });

        lastProvider = modelResult.provider;
        lastProviderName = modelResult.providerName;
        lastModelUsed = modelResult.modelUsed;
        if (modelResult.failoverOccurred) anyFailover = true;

        if (controller.signal.aborted && options?.signal?.aborted) {
          return {
            success: false,
            cancelled: true,
            content: 'Directive cancelled by operator, Sir.',
            provider: lastProvider,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
            failoverOccurred: anyFailover,
            latencyMs: Math.round(performance.now() - startTime),
            roundsUsed: round,
            toolSteps,
            subsystems: ['ORCHESTRATION_CANCELLED'],
          };
        }

        if (!modelResult.success) {
          this.emitTrace(taskId, 'failed', modelResult.content);
          options?.onProgress?.({
            stage: 'failed',
            round,
            detail: modelResult.content,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
          });
          return {
            success: false,
            content: modelResult.content,
            provider: lastProvider,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
            failoverOccurred: anyFailover,
            latencyMs: Math.round(performance.now() - startTime),
            roundsUsed: round,
            toolSteps,
            subsystems: modelResult.subsystems || ['ORCHESTRATION_ERROR'],
          };
        }

        // Model produced final answer with no tool calls
        if (!modelResult.toolCalls || modelResult.toolCalls.length === 0) {
          this.emitTrace(taskId, 'completed', `Completed in ${round} round(s).`);
          options?.onProgress?.({
            stage: 'completed',
            round,
            detail: 'Response ready.',
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
          });
          return {
            success: true,
            content:
              modelResult.content ||
              'Directive acknowledged, Sir. Tool execution completed with no additional commentary.',
            provider: lastProvider,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
            failoverOccurred: anyFailover,
            latencyMs: Math.round(performance.now() - startTime),
            roundsUsed: round,
            toolSteps,
            subsystems: [
              ...(modelResult.subsystems || ['COGNITIVE_CORE']),
              ...(toolSteps.length > 0 ? ['AUTONOMOUS_TOOL_ORCHESTRATOR'] : []),
            ],
          };
        }

        // Record assistant's tool-call request in turn history
        messages.push({
          role: 'assistant',
          content: modelResult.content,
          toolCalls: modelResult.toolCalls,
        });

        for (const tc of modelResult.toolCalls) {
          if (controller.signal.aborted) break;

          const normalizedName = tc.name.trim().toLowerCase();
          options?.onProgress?.({
            stage: 'selecting_tool',
            round,
            toolName: normalizedName,
            detail: `Validating tool '${normalizedName}'...`,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
          });

          // 1. LoopGuard check
          const guard = loopGuard.checkAndRecord({
            id: tc.id,
            toolName: normalizedName,
            arguments: tc.arguments,
          });
          if (guard.blocked) {
            const reason = guard.reason || 'Blocked by LoopGuard.';
            this.emitTrace(taskId, 'failed', reason, normalizedName);
            toolSteps.push({
              round,
              toolName: normalizedName,
              allowed: false,
              success: false,
              durationMs: 0,
              error: reason,
            });
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: normalizedName,
              content: JSON.stringify({ error: 'ERR_LOOP_GUARD', message: reason }),
            });
            continue;
          }

          // 2. Schema lookup & strict argument validation
          const schemaDef = this.toolMap.get(normalizedName);
          if (!schemaDef) {
            const msg = `Tool '${normalizedName}' is unknown or not allowlisted.`;
            this.emitTrace(taskId, 'failed', msg, normalizedName);
            toolSteps.push({
              round,
              toolName: normalizedName,
              allowed: false,
              success: false,
              durationMs: 0,
              error: 'ERR_UNKNOWN_TOOL',
            });
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: normalizedName,
              content: JSON.stringify({ error: 'ERR_UNKNOWN_TOOL', message: msg }),
            });
            continue;
          }

          const schemaCheck = validateToolArguments(schemaDef.parameters, tc.arguments);
          if (!schemaCheck.valid || !schemaCheck.sanitized) {
            const msg = schemaCheck.error || 'Invalid tool arguments.';
            this.emitTrace(taskId, 'failed', msg, normalizedName);
            toolSteps.push({
              round,
              toolName: normalizedName,
              allowed: false,
              success: false,
              durationMs: 0,
              error: msg,
            });
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: normalizedName,
              content: JSON.stringify({ error: 'ERR_INVALID_ARGUMENTS', message: msg }),
            });
            continue;
          }

          // 3. Policy Gate & Execution
          options?.onProgress?.({
            stage: 'executing_tool',
            round,
            toolName: normalizedName,
            detail: `Executing '${normalizedName}'...`,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
          });

          const execRes = await this.executeTool(normalizedName, schemaCheck.sanitized, {
            reason: `Requested by ${lastProviderName} during round ${round}`,
          });

          toolSteps.push({
            round,
            toolName: normalizedName,
            allowed: execRes.allowed,
            success: execRes.success,
            durationMs: execRes.durationMs,
            error: execRes.error || execRes.blockedReason,
          });

          options?.onProgress?.({
            stage: 'receiving_tool_result',
            round,
            toolName: normalizedName,
            detail: execRes.success
              ? `Received output from '${normalizedName}'.`
              : `Tool '${normalizedName}' blocked/failed: ${execRes.blockedReason || execRes.error}`,
            providerName: lastProviderName,
            modelUsed: lastModelUsed,
          });

          const toolPayload = execRes.success
            ? { success: true, output: execRes.output }
            : {
                success: false,
                error: execRes.error || 'ERR_TOOL_FAILED',
                reason: execRes.blockedReason || execRes.error || 'Execution denied or failed.',
              };

          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: normalizedName,
            content: redactSensitiveText(JSON.stringify(toolPayload)).slice(0, 8192),
          });
        }
      }

      // Bounded round limit reached -> perform one tool-free summary call
      options?.onProgress?.({
        stage: 'generating_final_response',
        round: this.maxRounds,
        detail: 'Maximum tool rounds reached; summarizing gathered results...',
      });
      const finalSummary = await this.callModel(messages, [], {
        signal: controller.signal,
        timeoutMs: 15000,
      });

      return {
        success: finalSummary.success,
        content:
          finalSummary.content ||
          `Completed ${toolSteps.length} tool step(s) within the ${this.maxRounds}-round orchestration limit, Sir.`,
        provider: finalSummary.provider,
        providerName: finalSummary.providerName,
        modelUsed: finalSummary.modelUsed,
        failoverOccurred: anyFailover || finalSummary.failoverOccurred,
        latencyMs: Math.round(performance.now() - startTime),
        roundsUsed: this.maxRounds,
        toolSteps,
        subsystems: ['AUTONOMOUS_TOOL_ORCHESTRATOR', 'MAX_ROUNDS_REACHED'],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Orchestrator execution failure';
      this.emitTrace(taskId, 'failed', msg);
      return {
        success: false,
        content: options?.signal?.aborted ? 'Directive cancelled by operator, Sir.' : msg,
        cancelled: Boolean(options?.signal?.aborted),
        provider: lastProvider,
        providerName: lastProviderName,
        modelUsed: lastModelUsed,
        failoverOccurred: anyFailover,
        latencyMs: Math.round(performance.now() - startTime),
        roundsUsed: toolSteps.length,
        toolSteps,
        subsystems: ['ORCHESTRATION_EXCEPTION'],
      };
    } finally {
      clearTimeout(overallTimer);
      options?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
