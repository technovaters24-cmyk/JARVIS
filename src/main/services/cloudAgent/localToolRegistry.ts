import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import {
  AutonomyPolicyEngine,
  resolveAuthorizedPath,
  type AutonomyPermissionLevel,
  type PolicyEvaluationContext,
} from './autonomyPolicyEngine';
import {
  validateToolArguments,
  type ToolParameterSchema,
} from '../agents/toolSchema';
import { redactSensitiveText } from '../memory/safety';

export type ToolCategory = 'file' | 'app' | 'system' | 'terminal' | 'browser';

export interface RegisteredLocalTool {
  id: string;
  category: ToolCategory;
  description: string;
  permissionLevel: AutonomyPermissionLevel;
  idempotent: boolean;
  timeoutMs: number;
  inputSchema: ToolParameterSchema;
  outputDescription: string;
  execute: (args: Record<string, unknown>, ctx: LocalToolExecContext) => Promise<unknown>;
}

export interface LocalToolExecContext {
  authorizedRoots: string[];
  signal?: AbortSignal;
}

export interface LocalToolExecutionRecord {
  executionId: string;
  toolId: string;
  category: ToolCategory | 'unknown';
  permissionLevel: AutonomyPermissionLevel;
  success: boolean;
  output?: unknown;
  error?: string;
  errorCode?: string;
  durationMs: number;
  timestamp: string;
}

const APPROVED_APPS: ReadonlySet<string> = new Set(['notepad', 'calc', 'mspaint', 'explorer']);
const RESTRICTED_READONLY_COMMANDS: ReadonlySet<string> = new Set(['whoami', 'hostname']);
const MAX_READ_BYTES = 256 * 1024;

export interface LocalToolRegistryDeps {
  authorizedRoots: string[];
  openPath?: (targetPath: string) => Promise<void>;
  openUrl?: (url: string) => Promise<void>;
  launchApp?: (appId: string) => Promise<string>;
}

export class LocalToolRegistry {
  private readonly tools = new Map<string, RegisteredLocalTool>();
  private readonly policy = new AutonomyPolicyEngine();
  private readonly deps: LocalToolRegistryDeps;
  private readonly executionLog: LocalToolExecutionRecord[] = [];

  constructor(deps: LocalToolRegistryDeps) {
    this.deps = deps;
    this.registerDefaults();
  }

  public getAuthorizedRoots(): string[] {
    return [...this.deps.authorizedRoots];
  }

  public register(tool: RegisteredLocalTool): void {
    const id = tool.id.trim().toLowerCase();
    this.tools.set(id, { ...tool, id });
  }

  public listTools(): Array<Omit<RegisteredLocalTool, 'execute'>> {
    return Array.from(this.tools.values()).map(({ execute: _e, ...meta }) => meta);
  }

  public getPolicyAuditLog(limit = 50) {
    return this.policy.getAuditLog(limit);
  }

  public getExecutionLogs(limit = 50): LocalToolExecutionRecord[] {
    return this.executionLog.slice(-limit).reverse();
  }

  private appendLog(rec: LocalToolExecutionRecord): void {
    this.executionLog.push({
      ...rec,
      error: rec.error ? redactSensitiveText(rec.error) : undefined,
    });
    if (this.executionLog.length > 200) {
      this.executionLog.shift();
    }
  }

  public async executeTool(
    toolId: string,
    args: Record<string, unknown>,
    approvalToken?: PolicyEvaluationContext['approvalToken'],
    taskId?: string
  ): Promise<LocalToolExecutionRecord> {
    const start = performance.now();
    const executionId = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const normalized = toolId.trim().toLowerCase();
    const timestamp = new Date().toISOString();

    const tool = this.tools.get(normalized);
    if (!tool) {
      const rec: LocalToolExecutionRecord = {
        executionId,
        toolId: normalized,
        category: 'unknown',
        permissionLevel: 'PROHIBITED',
        success: false,
        errorCode: 'ERR_UNKNOWN_TOOL',
        error: `Tool '${normalized}' is not registered.`,
        durationMs: Math.round(performance.now() - start),
        timestamp,
      };
      this.appendLog(rec);
      return rec;
    }

    const schemaCheck = validateToolArguments(tool.inputSchema, args);
    if (!schemaCheck.valid || !schemaCheck.sanitized) {
      const rec: LocalToolExecutionRecord = {
        executionId,
        toolId: normalized,
        category: tool.category,
        permissionLevel: tool.permissionLevel,
        success: false,
        errorCode: 'ERR_INVALID_ARGUMENTS',
        error: schemaCheck.error || 'Tool input validation failed.',
        durationMs: Math.round(performance.now() - start),
        timestamp,
      };
      this.appendLog(rec);
      return rec;
    }

    const policyDecision = this.policy.evaluate(normalized, tool.permissionLevel, schemaCheck.sanitized, {
      authorizedRoots: this.deps.authorizedRoots,
      taskId,
      approvalToken,
    });

    if (!policyDecision.allowed) {
      const rec: LocalToolExecutionRecord = {
        executionId,
        toolId: normalized,
        category: tool.category,
        permissionLevel: policyDecision.level,
        success: false,
        errorCode: policyDecision.errorCode || 'ERR_POLICY_DENIED',
        error: policyDecision.reason,
        durationMs: Math.round(performance.now() - start),
        timestamp,
      };
      this.appendLog(rec);
      return rec;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), tool.timeoutMs);

    try {
      const output = await Promise.race([
        tool.execute(schemaCheck.sanitized, {
          authorizedRoots: this.deps.authorizedRoots,
          signal: controller.signal,
        }),
        new Promise<never>((_res, rej) => {
          controller.signal.addEventListener('abort', () => rej(new Error(`Tool timed out after ${tool.timeoutMs}ms`)), {
            once: true,
          });
        }),
      ]);

      const rec: LocalToolExecutionRecord = {
        executionId,
        toolId: normalized,
        category: tool.category,
        permissionLevel: policyDecision.level,
        success: true,
        output,
        durationMs: Math.round(performance.now() - start),
        timestamp,
      };
      this.appendLog(rec);
      return rec;
    } catch (err: any) {
      const rec: LocalToolExecutionRecord = {
        executionId,
        toolId: normalized,
        category: tool.category,
        permissionLevel: policyDecision.level,
        success: false,
        errorCode: 'ERR_EXECUTION_FAILED',
        error: err?.message || 'Tool execution error.',
        durationMs: Math.round(performance.now() - start),
        timestamp,
      };
      this.appendLog(rec);
      return rec;
    } finally {
      clearTimeout(timer);
    }
  }

  private registerDefaults(): void {
    // A. File Operations
    this.register({
      id: 'file.list',
      category: 'file',
      description: 'List files and subdirectories inside an authorized folder.',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Authorized directory path.' } },
        required: ['path'],
        additionalProperties: false,
      },
      outputDescription: 'Array of entry names and types.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        return fs.readdirSync(check.resolved, { withFileTypes: true }).slice(0, 100).map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory(),
        }));
      },
    });

    this.register({
      id: 'file.search',
      category: 'file',
      description: 'Search filenames matching a substring within an authorized folder (bounded depth).',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 8000,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Authorized root directory.' },
          query: { type: 'string', description: 'Case-insensitive filename substring.' },
        },
        required: ['path', 'query'],
        additionalProperties: false,
      },
      outputDescription: 'Matching file paths.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        const q = String(args.query).toLowerCase();
        const matches: string[] = [];
        const walk = (dir: string, depth: number) => {
          if (depth > 3 || matches.length >= 50) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.name.toLowerCase().includes(q)) matches.push(full);
            if (entry.isDirectory()) walk(full, depth + 1);
            if (matches.length >= 50) break;
          }
        };
        walk(check.resolved, 0);
        return matches;
      },
    });

    this.register({
      id: 'file.read',
      category: 'file',
      description: 'Read UTF-8 contents of a file inside an authorized folder (<= 256 KB).',
      permissionLevel: 'CONDITIONAL',
      idempotent: true,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Authorized file path.' } },
        required: ['path'],
        additionalProperties: false,
      },
      outputDescription: 'File text content.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        const stat = fs.statSync(check.resolved);
        if (stat.size > MAX_READ_BYTES) {
          throw new Error(`File exceeds ${MAX_READ_BYTES} byte read limit.`);
        }
        return { path: check.resolved, content: fs.readFileSync(check.resolved, 'utf-8') };
      },
    });

    this.register({
      id: 'file.create',
      category: 'file',
      description: 'Create a new file inside an authorized folder.',
      permissionLevel: 'CONDITIONAL',
      idempotent: false,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Authorized target file path.' },
          content: { type: 'string', description: 'Initial UTF-8 content.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      outputDescription: 'Created path and byte count.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        if (fs.existsSync(check.resolved)) throw new Error('Target file already exists.');
        fs.mkdirSync(path.dirname(check.resolved), { recursive: true });
        const content = String(args.content);
        fs.writeFileSync(check.resolved, content, 'utf-8');
        return { created: check.resolved, bytes: Buffer.byteLength(content, 'utf-8') };
      },
    });

    this.register({
      id: 'file.create_directory',
      category: 'file',
      description: 'Create a directory inside an authorized folder.',
      permissionLevel: 'CONDITIONAL',
      idempotent: true,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Authorized directory path.' } },
        required: ['path'],
        additionalProperties: false,
      },
      outputDescription: 'Created directory path.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        fs.mkdirSync(check.resolved, { recursive: true });
        return { directory: check.resolved };
      },
    });

    this.register({
      id: 'file.edit',
      category: 'file',
      description: 'Update an existing file inside an authorized folder (requires user approval).',
      permissionLevel: 'APPROVAL_REQUIRED',
      idempotent: false,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Authorized file path.' },
          content: { type: 'string', description: 'Updated UTF-8 file content.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      outputDescription: 'Updated path and byte count.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        if (!fs.existsSync(check.resolved)) throw new Error('Target file does not exist.');
        const content = String(args.content);
        fs.writeFileSync(check.resolved, content, 'utf-8');
        return { updated: check.resolved, bytes: Buffer.byteLength(content, 'utf-8') };
      },
    });

    this.register({
      id: 'file.rename',
      category: 'file',
      description: 'Rename or move a file strictly within authorized folders (requires user approval).',
      permissionLevel: 'APPROVAL_REQUIRED',
      idempotent: false,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string', description: 'Authorized source file path.' },
          destinationPath: { type: 'string', description: 'Authorized destination path.' },
        },
        required: ['sourcePath', 'destinationPath'],
        additionalProperties: false,
      },
      outputDescription: 'Source and destination paths.',
      execute: async (args, ctx) => {
        const src = resolveAuthorizedPath(String(args.sourcePath), ctx.authorizedRoots);
        const dst = resolveAuthorizedPath(String(args.destinationPath), ctx.authorizedRoots);
        if (!src.valid || !src.resolved) throw new Error(src.reason);
        if (!dst.valid || !dst.resolved) throw new Error(dst.reason);
        fs.renameSync(src.resolved, dst.resolved);
        return { from: src.resolved, to: dst.resolved };
      },
    });

    this.register({
      id: 'file.delete',
      category: 'file',
      description: 'Permanently delete a file inside an authorized folder (requires user approval).',
      permissionLevel: 'APPROVAL_REQUIRED',
      idempotent: false,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Authorized file path to delete.' } },
        required: ['path'],
        additionalProperties: false,
      },
      outputDescription: 'Deleted file path.',
      execute: async (args, ctx) => {
        const check = resolveAuthorizedPath(String(args.path), ctx.authorizedRoots);
        if (!check.valid || !check.resolved) throw new Error(check.reason);
        fs.unlinkSync(check.resolved);
        return { deleted: check.resolved };
      },
    });

    // B. Application Operations
    this.register({
      id: 'app.discover',
      category: 'app',
      description: 'List approved Windows applications allowed to launch.',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 3000,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      outputDescription: 'Approved application list.',
      execute: async () => ({ approvedApps: Array.from(APPROVED_APPS) }),
    });

    this.register({
      id: 'app.launch',
      category: 'app',
      description: 'Launch an approved Windows application.',
      permissionLevel: 'CONDITIONAL',
      idempotent: false,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          app: {
            type: 'string',
            description: 'Approved app identifier.',
            enum: ['notepad', 'calc', 'mspaint', 'explorer'],
          },
        },
        required: ['app'],
        additionalProperties: false,
      },
      outputDescription: 'Launched app confirmation.',
      execute: async (args) => {
        const appId = String(args.app).toLowerCase();
        if (!APPROVED_APPS.has(appId)) throw new Error(`App '${appId}' not allowlisted.`);
        if (this.deps.launchApp) {
          return { launched: appId, detail: await this.deps.launchApp(appId) };
        }
        execFile(`${appId}.exe`, [], { windowsHide: false });
        return { launched: appId };
      },
    });

    // C. System Operations
    this.register({
      id: 'system.telemetry',
      category: 'system',
      description: 'Read CPU cores, memory utilization, and OS uptime.',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 3000,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      outputDescription: 'Host CPU, memory, and OS metrics.',
      execute: async () => {
        const totalMB = Math.round(os.totalmem() / (1024 * 1024));
        const freeMB = Math.round(os.freemem() / (1024 * 1024));
        return {
          platform: os.platform(),
          arch: os.arch(),
          cpus: os.cpus().length,
          totalMB,
          freeMB,
          uptimeSeconds: Math.floor(os.uptime()),
        };
      },
    });

    this.register({
      id: 'system.storage',
      category: 'system',
      description: 'Read Windows system drive total and free storage.',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 3000,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      outputDescription: 'Disk space summary.',
      execute: async () => {
        const drive = process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\';
        const stats = fs.statfsSync(drive);
        const totalGB = Number(((stats.bsize * stats.blocks) / (1024 ** 3)).toFixed(1));
        const freeGB = Number(((stats.bsize * stats.bavail) / (1024 ** 3)).toFixed(1));
        return { drive, totalGB, freeGB };
      },
    });

    this.register({
      id: 'system.network',
      category: 'system',
      description: 'Read local network interface summary.',
      permissionLevel: 'AUTOMATIC',
      idempotent: true,
      timeoutMs: 3000,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      outputDescription: 'Active non-internal IPv4/IPv6 interface names.',
      execute: async () => {
        const ifaces = os.networkInterfaces();
        const active: Array<{ name: string; family: string }> = [];
        for (const [name, addrs] of Object.entries(ifaces)) {
          for (const addr of addrs || []) {
            if (!addr.internal) active.push({ name, family: addr.family });
          }
        }
        return { connected: active.length > 0, interfaces: active };
      },
    });

    // D. Restricted Terminal Interface (Explicitly prohibits arbitrary commands)
    this.register({
      id: 'terminal.restricted',
      category: 'terminal',
      description: 'Run strictly allowlisted read-only system identity command (whoami, hostname). Arbitrary commands prohibited.',
      permissionLevel: 'APPROVAL_REQUIRED',
      idempotent: true,
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Allowlisted read-only command.', enum: ['whoami', 'hostname'] },
        },
        required: ['command'],
        additionalProperties: false,
      },
      outputDescription: 'Trimmed stdout output.',
      execute: async (args) => {
        const cmd = String(args.command).trim().toLowerCase();
        if (!RESTRICTED_READONLY_COMMANDS.has(cmd)) {
          throw new Error(`Command '${cmd}' is prohibited.`);
        }
        return await new Promise((resolve, reject) => {
          execFile(cmd, [], { timeout: 3000 }, (err, stdout) => {
            if (err) reject(err);
            else resolve({ command: cmd, stdout: stdout.trim() });
          });
        });
      },
    });

    // E. Browser Extension Interface
    this.register({
      id: 'browser.open_url',
      category: 'browser',
      description: 'Open validated http/https URL in browser.',
      permissionLevel: 'CONDITIONAL',
      idempotent: true,
      timeoutMs: 4000,
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Valid http:// or https:// URL.' } },
        required: ['url'],
        additionalProperties: false,
      },
      outputDescription: 'Opened URL confirmation.',
      execute: async (args) => {
        const parsed = new URL(String(args.url).trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error(`Unsupported URL protocol '${parsed.protocol}'.`);
        }
        if (this.deps.openUrl) await this.deps.openUrl(parsed.toString());
        return { opened: parsed.toString() };
      },
    });
  }
}
