import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type AutonomyPermissionLevel =
  | 'AUTOMATIC'
  | 'CONDITIONAL'
  | 'APPROVAL_REQUIRED'
  | 'PROHIBITED';

export interface ApprovalAuditEntry {
  approvalId: string;
  toolId: string;
  paramsHash: string;
  taskId?: string;
  decision: 'APPROVED' | 'DENIED' | 'REPLAY_BLOCKED' | 'EXPIRED' | 'PARAM_MISMATCH' | 'TASK_MISMATCH';
  timestamp: string;
}

export interface PolicyEvaluationContext {
  authorizedRoots: string[];
  taskId?: string;
  approvalToken?: {
    approvalId: string;
    taskId?: string;
    paramsHash: string;
    expiresAtMs: number;
    approved: boolean;
  };
}

export interface PolicyDecision {
  allowed: boolean;
  level: AutonomyPermissionLevel;
  requiresApproval: boolean;
  reason: string;
  errorCode?: string;
}

const PROHIBITED_TOOLS: ReadonlySet<string> = new Set([
  'shell.exec_unrestricted',
  'powershell.arbitrary',
  'cmd.arbitrary',
  'registry.write',
  'security.modify',
  'system.privilege_escalation',
  'system.shutdown',
  'system.restart',
  'credentials.read',
  'fs.bulk_delete',
]);

const SENSITIVE_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:^|[\\/])\.env(?:\.|$)/i,
  /credentials\.enc$/i,
  /\.(?:pem|key|pfx|p12)$/i,
  /id_rsa/i,
  /^[a-z]:\\windows(?:\\|$)/i,
  /^[a-z]:\\program files/i,
];

export function canonicalToolArgsHash(toolId: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args || {}).sort();
  return crypto
    .createHash('sha256')
    .update(`${toolId.trim().toLowerCase()}:${JSON.stringify(args || {}, keys)}`)
    .digest('hex');
}

function resolveRealWithExistingAncestor(target: string): string {
  const resolved = path.resolve(target);
  const parts: string[] = [];
  let cur = resolved;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(realBase, ...parts);
}

function normalizeForPlatform(p: string): string {
  const norm = path.normalize(p);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

const WINDOWS_RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function resolveAuthorizedPath(
  targetPath: string,
  authorizedRoots: string[]
): { valid: boolean; resolved?: string; reason?: string } {
  const raw = targetPath.trim();
  if (!raw || raw.includes('\0')) {
    return { valid: false, reason: 'Invalid empty or null-byte path.' };
  }

  // Reject Windows device paths (\\.\, \\?\) and UNC network shares (\\server\share)
  if (/^\\\\/.test(raw)) {
    return { valid: false, reason: 'Device paths and UNC network paths are prohibited.' };
  }

  // Block NTFS alternate data streams (except drive letter colon at index 1)
  const colonIdx = raw.indexOf(':', 2);
  if (colonIdx !== -1) {
    return { valid: false, reason: 'Alternate data stream colon syntax is prohibited.' };
  }

  const segments = raw.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (WINDOWS_RESERVED_NAMES.test(seg)) {
      return { valid: false, reason: `Reserved Windows device name '${seg}' is prohibited.` };
    }
  }

  for (const pat of SENSITIVE_PATH_PATTERNS) {
    if (pat.test(raw)) {
      return { valid: false, reason: `Access to sensitive path '${raw}' is prohibited.` };
    }
  }

  const normalized = resolveRealWithExistingAncestor(raw);
  for (const pat of SENSITIVE_PATH_PATTERNS) {
    if (pat.test(normalized)) {
      return { valid: false, reason: `Access to sensitive system path '${normalized}' is prohibited.` };
    }
  }

  const cmpTarget = normalizeForPlatform(normalized);
  for (const root of authorizedRoots) {
    const resolvedRoot = resolveRealWithExistingAncestor(root);
    const cmpRoot = normalizeForPlatform(resolvedRoot);
    if (cmpTarget === cmpRoot || cmpTarget.startsWith(cmpRoot + path.sep)) {
      return { valid: true, resolved: normalized };
    }
  }

  return {
    valid: false,
    reason: `Path '${normalized}' is outside explicitly authorized workspace directories.`,
  };
}

/**
 * Local Windows Autonomy & Permission Policy Engine.
 * Cloud AI cannot override local decisions; Windows client is final authority.
 */
export class AutonomyPolicyEngine {
  private readonly consumedApprovalIds = new Set<string>();
  private readonly auditLog: ApprovalAuditEntry[] = [];

  public getAuditLog(limit = 50): ApprovalAuditEntry[] {
    return this.auditLog.slice(-limit).reverse();
  }

  private recordAudit(entry: ApprovalAuditEntry): void {
    this.auditLog.push(entry);
    if (this.auditLog.length > 200) this.auditLog.shift();
  }

  public classifyTool(toolId: string, declaredLevel: AutonomyPermissionLevel): AutonomyPermissionLevel {
    const id = toolId.trim().toLowerCase();
    if (PROHIBITED_TOOLS.has(id)) return 'PROHIBITED';
    return declaredLevel;
  }

  public evaluate(
    toolId: string,
    declaredLevel: AutonomyPermissionLevel,
    args: Record<string, unknown>,
    ctx: PolicyEvaluationContext
  ): PolicyDecision {
    const level = this.classifyTool(toolId, declaredLevel);
    if (level === 'PROHIBITED') {
      return {
        allowed: false,
        level: 'PROHIBITED',
        requiresApproval: false,
        reason: `Tool '${toolId}' is unconditionally prohibited by local Windows policy.`,
        errorCode: 'ERR_POLICY_PROHIBITED',
      };
    }

    // Enforce authorized root boundary for any path parameter in CONDITIONAL or APPROVAL_REQUIRED ops
    const pathArg =
      typeof args.path === 'string'
        ? args.path
        : typeof args.targetPath === 'string'
        ? args.targetPath
        : typeof args.sourcePath === 'string'
        ? args.sourcePath
        : undefined;

    if (pathArg !== undefined) {
      const check = resolveAuthorizedPath(pathArg, ctx.authorizedRoots);
      if (!check.valid) {
        return {
          allowed: false,
          level,
          requiresApproval: false,
          reason: check.reason || 'Path access denied.',
          errorCode: 'ERR_PATH_UNAUTHORIZED',
        };
      }
    }

    if (typeof args.destinationPath === 'string') {
      const destCheck = resolveAuthorizedPath(args.destinationPath, ctx.authorizedRoots);
      if (!destCheck.valid) {
        return {
          allowed: false,
          level,
          requiresApproval: false,
          reason: destCheck.reason || 'Destination path access denied.',
          errorCode: 'ERR_PATH_UNAUTHORIZED',
        };
      }
    }

    if (level === 'AUTOMATIC' || level === 'CONDITIONAL') {
      return {
        allowed: true,
        level,
        requiresApproval: false,
        reason: level === 'AUTOMATIC' ? 'Safe reversible automatic action.' : 'Validated conditional context passed.',
      };
    }

    // APPROVAL_REQUIRED: enforce single-use exact-parameter-bound approval token
    const tok = ctx.approvalToken;
    if (!tok) {
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: `Tool '${toolId}' requires explicit local user approval.`,
        errorCode: 'ERR_APPROVAL_REQUIRED',
      };
    }

    if (this.consumedApprovalIds.has(tok.approvalId)) {
      this.recordAudit({
        approvalId: tok.approvalId,
        toolId,
        paramsHash: tok.paramsHash,
        taskId: ctx.taskId,
        decision: 'REPLAY_BLOCKED',
        timestamp: new Date().toISOString(),
      });
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: 'Approval token already consumed (single-use enforced).',
        errorCode: 'ERR_APPROVAL_REPLAY',
      };
    }

    if (ctx.taskId && tok.taskId && tok.taskId !== ctx.taskId) {
      this.recordAudit({
        approvalId: tok.approvalId,
        toolId,
        paramsHash: tok.paramsHash,
        taskId: ctx.taskId,
        decision: 'TASK_MISMATCH',
        timestamp: new Date().toISOString(),
      });
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: `Approval bound to task '${tok.taskId}', rejected for '${ctx.taskId}'.`,
        errorCode: 'ERR_APPROVAL_TASK_MISMATCH',
      };
    }

    if (Date.now() > tok.expiresAtMs) {
      this.recordAudit({
        approvalId: tok.approvalId,
        toolId,
        paramsHash: tok.paramsHash,
        taskId: ctx.taskId,
        decision: 'EXPIRED',
        timestamp: new Date().toISOString(),
      });
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: 'Approval token expired.',
        errorCode: 'ERR_APPROVAL_EXPIRED',
      };
    }

    if (!tok.approved) {
      this.recordAudit({
        approvalId: tok.approvalId,
        toolId,
        paramsHash: tok.paramsHash,
        taskId: ctx.taskId,
        decision: 'DENIED',
        timestamp: new Date().toISOString(),
      });
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: 'User rejected the operation.',
        errorCode: 'ERR_APPROVAL_REJECTED',
      };
    }

    const expectedHash = canonicalToolArgsHash(toolId, args);
    if (tok.paramsHash !== expectedHash) {
      this.recordAudit({
        approvalId: tok.approvalId,
        toolId,
        paramsHash: tok.paramsHash,
        taskId: ctx.taskId,
        decision: 'PARAM_MISMATCH',
        timestamp: new Date().toISOString(),
      });
      return {
        allowed: false,
        level: 'APPROVAL_REQUIRED',
        requiresApproval: true,
        reason: 'Operation parameters changed after approval; approval invalidated.',
        errorCode: 'ERR_APPROVAL_PARAM_MISMATCH',
      };
    }

    this.consumedApprovalIds.add(tok.approvalId);
    this.recordAudit({
      approvalId: tok.approvalId,
      toolId,
      paramsHash: tok.paramsHash,
      taskId: ctx.taskId,
      decision: 'APPROVED',
      timestamp: new Date().toISOString(),
    });
    return {
      allowed: true,
      level: 'APPROVAL_REQUIRED',
      requiresApproval: false,
      reason: 'Valid single-use parameter-bound approval verified.',
    };
  }
}
