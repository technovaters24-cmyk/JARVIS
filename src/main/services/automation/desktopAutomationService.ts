import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  ActionPolicyGate,
  AllowlistToolRegistry,
  FORBIDDEN_TOOL_NAMES,
  classifyToolRiskDeterministically,
  type ProviderToolDefinition,
  type ToolExecutionResult,
  type ToolRiskTier,
} from '../agents';
import { redactSensitiveText } from '../memory/safety';

export type AutomationPermissionMode = 'TRUSTED' | 'STRICT_APPROVAL';

export interface PendingApprovalItem {
  approvalId: string;
  actionName: string;
  targetResource: string;
  reason: string;
  expectedEffect: string;
  paramsHash: string;
  createdAt: string;
  expiresAtMs: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  resolve: (approved: boolean) => void;
}

export interface ActionApprovalPromptDTO {
  approvalId: string;
  actionName: string;
  targetResource: string;
  reason: string;
  expectedEffect: string;
  expiresAt: string;
}

export interface ActionAuditLogEntry {
  actionId: string;
  actionName: string;
  sanitizedParams: Record<string, unknown>;
  riskTier: ToolRiskTier;
  approvalState: 'auto_trusted' | 'approved' | 'rejected' | 'forbidden' | 'expired' | 'param_mismatch';
  success: boolean;
  detail: string;
  timestamp: string;
  error?: string;
}

export interface AutomationStatusDTO {
  permissionMode: AutomationPermissionMode;
  trustedActions: string[];
  approvalRequiredActions: string[];
  forbiddenActionsCount: number;
  recentLogs: ActionAuditLogEntry[];
}

export interface DesktopAutomationDeps {
  getTelemetry: () => unknown;
  runDiagnostics: () => unknown;
  getAppInfo: () => unknown;
  searchMemorySafe: (query: string) => unknown;
  openExternalUrl: (url: string) => Promise<void>;
  openApprovedApp: (appKey: string) => Promise<string>;
  getApprovedNotesDir: () => string;
  recordTrace?: (entry: {
    traceId: string;
    agentId: string;
    taskId: string;
    toolName?: string;
    executionState: string;
    detail: string;
    timestamp: string;
    metadata?: Record<string, unknown>;
  }) => void;
}

const APPROVED_APPS: ReadonlySet<string> = new Set(['notepad', 'calc', 'mspaint']);
const APPROVAL_TTL_MS = 120_000;

const PROVIDER_TOOL_SCHEMAS: ReadonlyArray<ProviderToolDefinition> = [
  {
    name: 'telemetry.snapshot',
    description: 'Read real-time host CPU utilization, RAM usage, uptime, and system telemetry.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'diagnostics.run',
    description: 'Run subsystem diagnostics across neural providers, memory DB, voice, and automation.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'app.info',
    description: 'Get J.A.R.V.I.S. Desktop version and Electron runtime info.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'system.disk_space',
    description: 'Check available and total disk space on the Windows system drive.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'memory.search_safe',
    description: 'Search approved non-quarantined long-term user memories and notes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords to look up in user memory.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'app.list',
    description: 'List explicitly allowlisted Windows applications that J.A.R.V.I.S. is permitted to launch.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'app.launch',
    description: 'Launch an allowlisted Windows utility application (notepad, calc, mspaint).',
    parameters: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          description: 'Allowlisted application identifier.',
          enum: ['notepad', 'calc', 'mspaint'],
        },
      },
      required: ['app'],
      additionalProperties: false,
    },
  },
  {
    name: 'open.url',
    description: 'Open a validated http or https URL in the default web browser.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Valid http:// or https:// URL to open.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'fs.write_workspace_note',
    description: 'Write a .md or .txt note inside the userData notes directory (requires user approval).',
    parameters: {
      type: 'object',
      properties: {
        fileName: { type: 'string', description: 'Filename ending in .md or .txt (no path separators).' },
        content: { type: 'string', description: 'Note text content.' },
      },
      required: ['fileName', 'content'],
      additionalProperties: false,
    },
  },
];

export function canonicalParamsHash(actionName: string, args: Record<string, unknown>): string {
  const sortedKeys = Object.keys(args || {}).sort();
  const canonical = JSON.stringify(args || {}, sortedKeys);
  return crypto
    .createHash('sha256')
    .update(`${actionName.trim().toLowerCase()}:${canonical}`)
    .digest('hex');
}

function sanitizeParamsForLog(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args || {})) {
    out[k] = typeof v === 'string' ? redactSensitiveText(v).slice(0, 160) : v;
  }
  return out;
}

/**
 * Trusted Desktop Automation Controller with deterministic risk tiering,
 * parameter-bound single-use approvals, and sanitized trace logging.
 */
export class DesktopAutomationService {
  private readonly registry = new AllowlistToolRegistry();
  private readonly policyGate: ActionPolicyGate;
  private readonly deps: DesktopAutomationDeps;
  private readonly pendingApprovals = new Map<string, PendingApprovalItem>();
  private readonly consumedApprovals = new Set<string>();
  private readonly auditLogs: ActionAuditLogEntry[] = [];
  private permissionMode: AutomationPermissionMode = 'TRUSTED';
  private approvalListener?: (prompt: ActionApprovalPromptDTO) => void;

  constructor(deps: DesktopAutomationDeps) {
    this.deps = deps;
    this.registerBuiltInTools();
    this.policyGate = new ActionPolicyGate(this.registry);
  }

  public getProviderToolDefinitions(): ProviderToolDefinition[] {
    return PROVIDER_TOOL_SCHEMAS.map((t) => ({ ...t }));
  }

  private registerBuiltInTools(): void {
    this.registry.register({
      name: 'telemetry.snapshot',
      description: 'Read host CPU and RAM telemetry snapshot',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async () => this.deps.getTelemetry(),
    });

    this.registry.register({
      name: 'diagnostics.run',
      description: 'Run J.A.R.V.I.S. subsystem diagnostics',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async () => this.deps.runDiagnostics(),
    });

    this.registry.register({
      name: 'app.info',
      description: 'Read J.A.R.V.I.S. Desktop version and runtime info',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async () => this.deps.getAppInfo(),
    });

    this.registry.register({
      name: 'system.disk_space',
      description: 'Check Windows system drive disk space',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async () => {
        const drive = process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\';
        const stats = fs.statfsSync(drive);
        const totalBytes = stats.bsize * stats.blocks;
        const freeBytes = stats.bsize * stats.bavail;
        const toGB = (b: number) => Number((b / (1024 * 1024 * 1024)).toFixed(1));
        return {
          drive,
          totalGB: toGB(totalBytes),
          freeGB: toGB(freeBytes),
          usedPercent: totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 100) : 0,
        };
      },
    });

    this.registry.register({
      name: 'memory.search_safe',
      description: 'Search approved non-quarantined memory facts',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('Query string is required.');
        return this.deps.searchMemorySafe(query);
      },
    });

    this.registry.register({
      name: 'app.list',
      description: 'List allowlisted launchable Windows applications',
      riskTier: 'allowlisted_safe',
      readOnly: true,
      execute: async () => ({ approvedApps: Array.from(APPROVED_APPS) }),
    });

    const openUrlImpl = async (args: Record<string, unknown>) => {
      const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new Error('Invalid URL rejected.');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Protocol '${parsed.protocol}' rejected. Only http/https allowed.`);
      }
      await this.deps.openExternalUrl(parsed.toString());
      return { opened: parsed.toString() };
    };

    this.registry.register({
      name: 'open.url',
      description: 'Open validated http/https URL in default browser',
      riskTier: 'allowlisted_safe',
      readOnly: false,
      execute: openUrlImpl,
    });

    this.registry.register({
      name: 'browser.open_url',
      description: 'Open validated http/https URL in default browser',
      riskTier: 'allowlisted_safe',
      readOnly: false,
      execute: openUrlImpl,
    });

    const launchAppImpl = async (args: Record<string, unknown>) => {
      const appName = typeof args.app === 'string' ? args.app.trim().toLowerCase() : '';
      if (!APPROVED_APPS.has(appName)) {
        throw new Error(`Application '${appName}' is not in the approved utility allowlist.`);
      }
      const detail = await this.deps.openApprovedApp(appName);
      return { launched: appName, detail };
    };

    this.registry.register({
      name: 'app.launch',
      description: 'Open an explicitly approved Windows utility (notepad, calc, mspaint)',
      riskTier: 'allowlisted_safe',
      readOnly: false,
      execute: launchAppImpl,
    });

    this.registry.register({
      name: 'app.open_approved',
      description: 'Open an explicitly approved Windows utility (notepad, calc, mspaint)',
      riskTier: 'allowlisted_safe',
      readOnly: false,
      execute: launchAppImpl,
    });

    this.registry.register({
      name: 'fs.write_workspace_note',
      description: 'Write a text note inside the dedicated J.A.R.V.I.S. notes folder (requires approval)',
      riskTier: 'requires_approval',
      readOnly: false,
      execute: async (args) => {
        const fileName = typeof args.fileName === 'string' ? path.basename(args.fileName.trim()) : '';
        const content = typeof args.content === 'string' ? args.content : '';
        if (!fileName || !fileName.endsWith('.md') && !fileName.endsWith('.txt')) {
          throw new Error('Only .md or .txt filenames inside the notes folder are permitted.');
        }
        const notesDir = this.deps.getApprovedNotesDir();
        if (!fs.existsSync(notesDir)) {
          fs.mkdirSync(notesDir, { recursive: true });
        }
        const resolved = path.resolve(notesDir, fileName);
        if (!resolved.startsWith(path.resolve(notesDir) + path.sep)) {
          throw new Error('Path traversal outside approved notes directory rejected.');
        }
        fs.writeFileSync(resolved, content, 'utf-8');
        return { written: fileName, bytes: Buffer.byteLength(content, 'utf-8') };
      },
    });
  }

  public setPermissionMode(mode: AutomationPermissionMode): void {
    this.permissionMode = mode;
  }

  public setApprovalListener(listener: ((prompt: ActionApprovalPromptDTO) => void) | undefined): void {
    this.approvalListener = listener;
  }

  public getStatus(): AutomationStatusDTO {
    const allowedNames = this.registry.listAllowedNames();
    const trustedActions: string[] = [];
    const approvalRequiredActions: string[] = [];
    for (const name of allowedNames) {
      const def = this.registry.get(name);
      const tier = classifyToolRiskDeterministically(name, def?.riskTier);
      if (tier === 'allowlisted_safe' && this.permissionMode === 'TRUSTED') {
        trustedActions.push(name);
      } else {
        approvalRequiredActions.push(name);
      }
    }

    return {
      permissionMode: this.permissionMode,
      trustedActions,
      approvalRequiredActions,
      forbiddenActionsCount: FORBIDDEN_TOOL_NAMES.size,
      recentLogs: this.auditLogs.slice(-25).reverse(),
    };
  }

  private recordAudit(entry: ActionAuditLogEntry): void {
    this.auditLogs.push(entry);
    if (this.auditLogs.length > 100) {
      this.auditLogs.shift();
    }
    this.deps.recordTrace?.({
      traceId: entry.actionId,
      agentId: 'desktop-automation',
      taskId: entry.actionId,
      toolName: entry.actionName,
      executionState: entry.success ? 'completed' : entry.approvalState,
      detail: redactSensitiveText(entry.detail),
      timestamp: entry.timestamp,
      metadata: {
        riskTier: entry.riskTier,
        approvalState: entry.approvalState,
        sanitizedParams: entry.sanitizedParams,
      },
    });
  }

  /**
   * Resolves a pending interactive approval request from the UI.
   */
  public resolveApproval(approvalId: string, approved: boolean): boolean {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) return false;
    if (Date.now() > pending.expiresAtMs) {
      pending.status = 'expired';
      pending.resolve(false);
      this.pendingApprovals.delete(approvalId);
      return false;
    }
    pending.status = approved ? 'approved' : 'rejected';
    pending.resolve(approved);
    this.pendingApprovals.delete(approvalId);
    return true;
  }

  /**
   * Validates a pre-issued approval token strictly against exact actionName & parameters.
   * Rejects modified parameters, expired approvals, and duplicate replay attempts.
   */
  public verifyApprovalToken(
    pending: PendingApprovalItem,
    actionName: string,
    args: Record<string, unknown>,
    consume = false
  ): { valid: boolean; reason?: string; code?: 'expired' | 'param_mismatch' | 'rejected' | 'replay' } {
    if (this.consumedApprovals.has(pending.approvalId) || pending.status === 'consumed') {
      return { valid: false, reason: 'Approval token already consumed (single-use).', code: 'replay' };
    }
    if (Date.now() > pending.expiresAtMs || pending.status === 'expired') {
      return { valid: false, reason: 'Approval expired.', code: 'expired' };
    }
    if (pending.status !== 'approved') {
      return { valid: false, reason: 'Approval not granted.', code: 'rejected' };
    }
    const currentHash = canonicalParamsHash(actionName, args);
    if (currentHash !== pending.paramsHash) {
      return {
        valid: false,
        reason: 'Action parameters changed after approval; previous approval invalidated.',
        code: 'param_mismatch',
      };
    }
    if (consume) {
      pending.status = 'consumed';
      this.consumedApprovals.add(pending.approvalId);
    }
    return { valid: true };
  }

  public async executeAction(
    actionName: string,
    args: Record<string, unknown>,
    options?: {
      reason?: string;
      expectedEffect?: string;
      overrideApprovalHandler?: (prompt: ActionApprovalPromptDTO) => Promise<boolean>;
    }
  ): Promise<ToolExecutionResult> {
    const actionId = `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const normalized = actionName.trim().toLowerCase();
    const sanitizedParams = sanitizeParamsForLog(args || {});
    const timestamp = new Date().toISOString();

    const def = this.registry.get(normalized);
    const baseTier = classifyToolRiskDeterministically(normalized, def?.riskTier);
    const requiresInteractiveApproval =
      baseTier === 'requires_approval' ||
      (baseTier === 'allowlisted_safe' && this.permissionMode === 'STRICT_APPROVAL');

    let approvalState: ActionAuditLogEntry['approvalState'] =
      baseTier === 'forbidden'
        ? 'forbidden'
        : requiresInteractiveApproval
        ? 'rejected'
        : 'auto_trusted';

    const result = await this.policyGate.evaluateAndExecute(
      { id: actionId, toolName: normalized, arguments: args || {} },
      requiresInteractiveApproval
        ? async (req) => {
            const approvalId = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const expiresAtMs = Date.now() + APPROVAL_TTL_MS;
            const paramsHash = canonicalParamsHash(req.toolName, req.arguments);

            const prompt: ActionApprovalPromptDTO = {
              approvalId,
              actionName: req.toolName,
              targetResource: String(req.arguments?.fileName || req.arguments?.url || req.arguments?.app || req.toolName),
              reason: options?.reason || `Execute '${req.toolName}'`,
              expectedEffect: options?.expectedEffect || def?.description || 'Perform requested action',
              expiresAt: new Date(expiresAtMs).toISOString(),
            };

            if (options?.overrideApprovalHandler) {
              const ok = await options.overrideApprovalHandler(prompt);
              approvalState = ok ? 'approved' : 'rejected';
              return ok;
            }

            if (!this.approvalListener) {
              approvalState = 'rejected';
              return false;
            }

            const granted = await new Promise<boolean>((resolve) => {
              const item: PendingApprovalItem = {
                approvalId,
                actionName: req.toolName,
                targetResource: prompt.targetResource,
                reason: prompt.reason,
                expectedEffect: prompt.expectedEffect,
                paramsHash,
                createdAt: timestamp,
                expiresAtMs,
                status: 'pending',
                resolve,
              };
              this.pendingApprovals.set(approvalId, item);
              this.approvalListener!(prompt);
              setTimeout(() => {
                if (this.pendingApprovals.has(approvalId)) {
                  this.resolveApproval(approvalId, false);
                }
              }, APPROVAL_TTL_MS).unref?.();
            });

            approvalState = granted ? 'approved' : 'rejected';
            return granted;
          }
        : undefined
    );

    this.recordAudit({
      actionId,
      actionName: normalized,
      sanitizedParams,
      riskTier: result.riskTier,
      approvalState: !result.allowed && result.error === 'ERR_TOOL_FORBIDDEN' ? 'forbidden' : approvalState,
      success: result.success,
      detail: result.success
        ? `Executed '${normalized}' successfully.`
        : result.blockedReason || result.error || `Action '${normalized}' failed.`,
      timestamp,
      ...(result.error ? { error: result.error } : {}),
    });

    return result;
  }
}
