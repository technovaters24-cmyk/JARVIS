import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { app, safeStorage } from 'electron';
import {
  computeBackoffWithJitter,
  UnconfiguredCloudHostingProvider,
  type CloudSessionStatus,
  type ICloudHostingSessionProvider,
} from '../cloudProtocol';
import { sendAuthenticatedPipeRequest } from './namedPipeServer';
import {
  DEFAULT_BACKGROUND_AGENT_CONFIG,
  type BackgroundAgentConfig,
  type BackgroundAgentStatusSnapshot,
} from './types';

interface PersistedAgentSession {
  pid: number;
  pipeName: string;
  tokenHex: string;
  encrypted: boolean;
  startedAt: string;
}

const MINIMAL_ENV_KEYS = [
  'SystemRoot',
  'SystemDrive',
  'COMSPEC',
  'TEMP',
  'TMP',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'COMPUTERNAME',
  'PATH',
] as const;

function buildMinimalWorkerEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of MINIMAL_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) {
      env[key] = val;
    }
  }
  return { ...env, ...extra };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Supervises the separate unprivileged Windows background agent process
 * and communicates exclusively over an authenticated Windows Named Pipe.
 */
export class BackgroundAgentSupervisor {
  private config: BackgroundAgentConfig = { ...DEFAULT_BACKGROUND_AGENT_CONFIG };
  private loaded = false;
  private child: ChildProcess | null = null;
  private activePid: number | null = null;
  private pipeName: string | null = null;
  private authToken: string | null = null;
  private startedAt: string | null = null;
  private lastError: string | undefined;
  private manualStop = false;
  private restartAttempt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private startInFlight: Promise<boolean> | null = null;
  private hostingProvider: ICloudHostingSessionProvider = new UnconfiguredCloudHostingProvider();

  private getDataDir(): string {
    let dir = '';
    try {
      dir = app.getPath('userData');
    } catch {
      dir = path.join(process.env.APPDATA || os.tmpdir(), 'jarvis-desktop');
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  private getConfigPath(): string {
    return path.join(this.getDataDir(), 'background-agent-config.json');
  }

  private getSessionFilePath(): string {
    return path.join(this.getDataDir(), 'background-agent-session.json');
  }

  private persistSessionDescriptor(pid: number, pipeName: string, token: string, startedAt: string): void {
    try {
      let encrypted = false;
      let tokenHex = token;
      try {
        if (safeStorage?.isEncryptionAvailable?.()) {
          tokenHex = safeStorage.encryptString(token).toString('base64');
          encrypted = true;
        }
      } catch {
        // Fallback when Electron safeStorage is unavailable in non-GUI tests
      }
      const record: PersistedAgentSession = { pid, pipeName, tokenHex, encrypted, startedAt };
      fs.writeFileSync(this.getSessionFilePath(), JSON.stringify(record), { encoding: 'utf-8', mode: 0o600 });
    } catch {
      // non-fatal
    }
  }

  private clearSessionDescriptor(): void {
    try {
      const p = this.getSessionFilePath();
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }

  public async tryReconnectExistingWorker(): Promise<boolean> {
    if (this.pipeName && this.authToken && this.activePid && isPidAlive(this.activePid)) {
      return true;
    }
    try {
      const p = this.getSessionFilePath();
      if (!fs.existsSync(p)) return false;
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8')) as PersistedAgentSession;
      if (!raw?.pid || !raw?.pipeName || !raw?.tokenHex || !isPidAlive(raw.pid)) {
        this.clearSessionDescriptor();
        return false;
      }
      let token = raw.tokenHex;
      if (raw.encrypted) {
        if (!safeStorage?.isEncryptionAvailable?.()) return false;
        token = safeStorage.decryptString(Buffer.from(raw.tokenHex, 'base64'));
      }
      const probe = await sendAuthenticatedPipeRequest(raw.pipeName, token, 'agent.status', {}, 2000);
      if (!probe.success) {
        this.clearSessionDescriptor();
        return false;
      }
      this.activePid = raw.pid;
      this.pipeName = raw.pipeName;
      this.authToken = token;
      this.startedAt = raw.startedAt;
      this.lastError = undefined;
      return true;
    } catch {
      this.clearSessionDescriptor();
      return false;
    }
  }

  public getConfig(): BackgroundAgentConfig {
    if (!this.loaded) {
      try {
        const p = this.getConfigPath();
        if (fs.existsSync(p)) {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
          this.config = { ...DEFAULT_BACKGROUND_AGENT_CONFIG, ...parsed };
        }
      } catch {
        // use defaults
      }
      this.loaded = true;
    }
    return { ...this.config };
  }

  public updateConfig(partial: Partial<BackgroundAgentConfig>): BackgroundAgentConfig {
    const next: BackgroundAgentConfig = {
      ...this.getConfig(),
      ...partial,
    };
    this.config = next;
    try {
      fs.writeFileSync(this.getConfigPath(), JSON.stringify(next, null, 2), 'utf-8');
    } catch (err: any) {
      this.lastError = err?.message;
    }
    return { ...next };
  }

  public async startWorker(): Promise<boolean> {
    if (this.startInFlight) {
      return await this.startInFlight;
    }
    this.startInFlight = this.startWorkerInternal().finally(() => {
      this.startInFlight = null;
    });
    return await this.startInFlight;
  }

  private async startWorkerInternal(): Promise<boolean> {
    this.manualStop = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    // Prevent duplicate workers: reconnect if an authorized worker is already alive
    if (await this.tryReconnectExistingWorker()) {
      return true;
    }

    const workerScript = path.join(__dirname, 'agentWorker.js');
    if (!fs.existsSync(workerScript)) {
      this.lastError = 'Compiled background agent worker script not found; build required.';
      return false;
    }

    const cfg = this.getConfig();
    // Always generate a fresh high-entropy per-session token (rotated on every start/restart)
    const token = crypto.randomBytes(32).toString('hex');
    const pipeSuffix = `${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\jarvis-bg-agent-${pipeSuffix}`
        : path.join(os.tmpdir(), `jarvis-bg-agent-${pipeSuffix}.sock`);

    const workspaceDir = path.join(this.getDataDir(), 'workspace');
    if (!fs.existsSync(workspaceDir)) {
      fs.mkdirSync(workspaceDir, { recursive: true });
    }

    const workerEnv = buildMinimalWorkerEnv({
      ELECTRON_RUN_AS_NODE: '1',
      JARVIS_AGENT_PIPE: pipeName,
      JARVIS_AGENT_TOKEN: token,
      JARVIS_AGENT_ROOTS: workspaceDir,
      ...(cfg.cloudEndpointUrl ? { JARVIS_CLOUD_ENDPOINT: cfg.cloudEndpointUrl } : {}),
      JARVIS_CLOUD_AUTOCONNECT: cfg.autoConnectCloud ? '1' : '0',
    });

    const isServiceMode = cfg.lifecycleMode === 'service';

    return await new Promise<boolean>((resolve) => {
      const child = spawn(process.execPath, [workerScript], {
        env: workerEnv,
        detached: isServiceMode,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      });

      const timer = setTimeout(() => {
        resolve(false);
      }, 4000);

      child.once('message', (msg: any) => {
        clearTimeout(timer);
        if (msg?.ready) {
          this.child = child;
          this.activePid = child.pid ?? null;
          this.pipeName = pipeName;
          this.authToken = token;
          this.startedAt = new Date().toISOString();
          this.restartAttempt = 0;
          this.lastError = undefined;
          if (this.activePid) {
            this.persistSessionDescriptor(this.activePid, pipeName, token, this.startedAt);
          }
          if (isServiceMode) {
            child.disconnect?.();
            child.unref();
          }
          resolve(true);
        } else {
          resolve(false);
        }
      });

      child.once('exit', (code) => {
        clearTimeout(timer);
        this.child = null;
        this.activePid = null;
        this.pipeName = null;
        this.authToken = null;
        this.clearSessionDescriptor();

        if (!this.manualStop && this.getConfig().autoRestartWorker && code !== 0) {
          const delayMs = computeBackoffWithJitter(
            this.restartAttempt,
            this.getConfig().reconnectBaseDelayMs || 1000,
            30000
          );
          this.restartAttempt += 1;
          this.lastError = `Background agent exited unexpectedly (code ${code ?? 'unknown'}); restarting in ${delayMs}ms.`;
          this.restartTimer = setTimeout(() => {
            void this.startWorker();
          }, delayMs);
          this.restartTimer.unref?.();
        }
      });
    });
  }

  public async onDesktopAppClosing(): Promise<void> {
    // Service mode preserves the independent worker across UI closure; UI mode stops it cleanly
    if (this.getConfig().lifecycleMode === 'ui') {
      await this.stopWorker();
    }
  }

  public async stopWorker(): Promise<void> {
    this.manualStop = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.pipeName && this.authToken) {
      try {
        await sendAuthenticatedPipeRequest(this.pipeName, this.authToken, 'shutdown.graceful', {
          gracePeriodMs: 2000,
        });
      } catch {
        // ignore pipe errors on teardown
      }
    }
    if (this.child && !this.child.killed) {
      this.child.kill();
    } else if (this.activePid && isPidAlive(this.activePid)) {
      try {
        process.kill(this.activePid);
      } catch {
        // already exited
      }
    }
    this.child = null;
    this.activePid = null;
    this.pipeName = null;
    this.authToken = null;
    this.clearSessionDescriptor();
  }

  public async cancelTask(taskId: string, reason = 'Cancelled by user'): Promise<boolean> {
    if (!this.pipeName || !this.authToken) return false;
    const resp = await sendAuthenticatedPipeRequest(this.pipeName, this.authToken, 'task.cancel', {
      taskId,
      reason,
    });
    return Boolean(resp.success && resp.data);
  }

  public async getStatus(): Promise<BackgroundAgentStatusSnapshot> {
    const cloudSession: CloudSessionStatus = await this.hostingProvider.getSessionStatus();
    if (!this.pipeName || !this.authToken) {
      await this.tryReconnectExistingWorker();
    }
    if (this.pipeName && this.authToken && this.activePid && isPidAlive(this.activePid)) {
      try {
        const resp = await sendAuthenticatedPipeRequest(
          this.pipeName,
          this.authToken,
          'agent.status',
          {},
          2500
        );
        if (resp.success && resp.data && typeof resp.data === 'object') {
          const d = resp.data as Record<string, any>;
          return {
            running: true,
            pid: d.pid ?? this.activePid,
            pipeName: this.pipeName,
            startedAt: d.startedAt ?? this.startedAt,
            config: this.getConfig(),
            cloudConnection: d.cloudConnection,
            cloudSession,
            tasks: d.tasks || [],
            recentToolLogs: d.recentToolLogs || [],
          };
        }
      } catch (err: any) {
        this.lastError = err?.message;
      }
    }

    return {
      running: false,
      pid: null,
      pipeName: this.pipeName,
      startedAt: this.startedAt,
      config: this.getConfig(),
      cloudConnection: {
        state: 'DISCONNECTED',
        transportConnected: false,
        authenticated: false,
        endpointUrl: this.getConfig().cloudEndpointUrl || null,
        sessionId: null,
        lastHeartbeatAt: null,
        reconnectAttempt: 0,
        lastError: null,
      },
      cloudSession,
      tasks: [],
      recentToolLogs: [],
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  public async controlCloudSession(action: 'start' | 'stop' | 'restart'): Promise<CloudSessionStatus> {
    if (action === 'start') return await this.hostingProvider.startSession();
    if (action === 'stop') return await this.hostingProvider.stopSession(true);
    return await this.hostingProvider.restartSession();
  }
}

export const backgroundAgentSupervisor = new BackgroundAgentSupervisor();
