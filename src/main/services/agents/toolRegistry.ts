import type {
  ApprovalHandler,
  IActionPolicyGate,
  IToolRegistry,
  ToolCallRequest,
  ToolDefinition,
  ToolExecutionResult,
  ToolRiskTier,
} from './types';

/**
 * Unconditionally blocked tool identifiers or categories.
 * Enforced in Electron main process regardless of model output or user config.
 */
export const FORBIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'shell_exec',
  'shell.exec',
  'powershell.run',
  'cmd.run',
  'fs.delete',
  'fs.write_arbitrary',
  'file_write',
  'apply_patch',
  'code_interpreter',
  'python.exec',
  'repl',
  'rlm',
  'system.install_software',
  'system.change_security_settings',
  'system.shutdown',
  'system.restart',
  'credentials.read',
]);

/**
 * Tools that require explicit interactive user confirmation even when allowlisted.
 */
export const APPROVAL_REQUIRED_TOOL_PREFIXES: ReadonlyArray<string> = [
  'fs.write_',
  'fs.delete_',
  'system.',
  'process.',
  'app.launch_',
];

/**
 * Deterministically classifies risk tier in Electron main code (never trusting LLM-chosen tiers).
 */
export function classifyToolRiskDeterministically(
  toolName: string,
  registeredTier?: ToolRiskTier
): ToolRiskTier {
  const normalized = toolName.trim().toLowerCase();
  if (FORBIDDEN_TOOL_NAMES.has(normalized)) {
    return 'forbidden';
  }
  if (APPROVAL_REQUIRED_TOOL_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return registeredTier === 'forbidden' ? 'forbidden' : 'requires_approval';
  }
  return registeredTier ?? 'requires_approval';
}

export class AllowlistToolRegistry implements IToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  public register(tool: ToolDefinition): void {
    const normalized = tool.name.trim().toLowerCase();
    if (FORBIDDEN_TOOL_NAMES.has(normalized)) {
      throw new Error(`Refusing to register forbidden tool '${tool.name}'.`);
    }
    const effectiveTier = classifyToolRiskDeterministically(normalized, tool.riskTier);
    this.tools.set(normalized, {
      ...tool,
      name: normalized,
      riskTier: effectiveTier,
    });
  }

  public get(name: string): ToolDefinition | undefined {
    return this.tools.get(name.trim().toLowerCase());
  }

  public listAllowedNames(): string[] {
    return Array.from(this.tools.keys()).sort();
  }
}

/**
 * Fail-closed action policy gate separating AI reasoning from OS / tool execution.
 */
export class ActionPolicyGate implements IActionPolicyGate {
  private readonly registry: IToolRegistry;

  constructor(registry: IToolRegistry) {
    this.registry = registry;
  }

  public async evaluateAndExecute(
    request: ToolCallRequest,
    approvalHandler?: ApprovalHandler
  ): Promise<ToolExecutionResult> {
    const startTime = performance.now();
    const normalizedName = request.toolName.trim().toLowerCase();

    // 1. Check unconditional deny-list first
    if (FORBIDDEN_TOOL_NAMES.has(normalizedName)) {
      return {
        toolCallId: request.id,
        toolName: normalizedName,
        allowed: false,
        success: false,
        riskTier: 'forbidden',
        blockedReason: `Tool '${normalizedName}' is unconditionally forbidden by J.A.R.V.I.S. security policy.`,
        error: 'ERR_TOOL_FORBIDDEN',
        durationMs: Math.round(performance.now() - startTime),
      };
    }

    // 2. Enforce explicit allowlist
    const tool = this.registry.get(normalizedName);
    if (!tool) {
      return {
        toolCallId: request.id,
        toolName: normalizedName,
        allowed: false,
        success: false,
        riskTier: 'forbidden',
        blockedReason: `Tool '${normalizedName}' is not in the explicit allowlist.`,
        error: 'ERR_TOOL_NOT_ALLOWLISTED',
        durationMs: Math.round(performance.now() - startTime),
      };
    }

    // 3. Enforce deterministic risk tier & approval gate
    const effectiveTier = classifyToolRiskDeterministically(normalizedName, tool.riskTier);
    if (effectiveTier === 'forbidden') {
      return {
        toolCallId: request.id,
        toolName: normalizedName,
        allowed: false,
        success: false,
        riskTier: 'forbidden',
        blockedReason: `Tool '${normalizedName}' classified as forbidden.`,
        error: 'ERR_TOOL_FORBIDDEN',
        durationMs: Math.round(performance.now() - startTime),
      };
    }

    if (effectiveTier === 'requires_approval') {
      if (!approvalHandler) {
        return {
          toolCallId: request.id,
          toolName: normalizedName,
          allowed: false,
          success: false,
          riskTier: 'requires_approval',
          blockedReason: `Sensitive tool '${normalizedName}' requires explicit user approval.`,
          error: 'ERR_APPROVAL_REQUIRED',
          durationMs: Math.round(performance.now() - startTime),
        };
      }

      const approved = await approvalHandler(
        request,
        `Tool '${normalizedName}' requires explicit user approval before execution.`
      ).catch(() => false);

      if (approved !== true) {
        return {
          toolCallId: request.id,
          toolName: normalizedName,
          allowed: false,
          success: false,
          riskTier: 'requires_approval',
          blockedReason: `User declined or did not explicitly approve '${normalizedName}'.`,
          error: 'ERR_APPROVAL_DENIED',
          durationMs: Math.round(performance.now() - startTime),
        };
      }
    }

    // 4. Execute validated tool cleanly
    try {
      const output = await tool.execute(request.arguments ?? {});
      return {
        toolCallId: request.id,
        toolName: normalizedName,
        allowed: true,
        success: true,
        riskTier: effectiveTier,
        output,
        durationMs: Math.round(performance.now() - startTime),
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Tool execution error';
      return {
        toolCallId: request.id,
        toolName: normalizedName,
        allowed: true,
        success: false,
        riskTier: effectiveTier,
        error: message,
        durationMs: Math.round(performance.now() - startTime),
      };
    }
  }
}
