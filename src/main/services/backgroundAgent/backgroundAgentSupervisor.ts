import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { app } from 'electron';
import {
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

/**
 * Supervises the separate unprivileged Windows background agent process
 * and communicates exclusively over an authenticated Windows Named Pipe.
 */
class BackgroundAgentSupervisor {
  private config: BackgroundAgentConfig = { ...DEFAULT_BACKGROUND_AGENT_CONFIG };
  private loaded = false;
  private child: ChildProcess | null = null;
  private pipeName: string | null = null;
  private authToken: string | null = null;
  private startedAt: string | null = null;
  private lastError: string | undefined;
  private hostingProvider: ICloudHostingSessionProvider = new UnconfiguredCloudHostingProvider();

  private getConfigPath(): string {
    let dir = '';
    try {
      dir = app.getPath('userData');
    } catch {
      dir = path.join(process.env.APPDATA || os.tmpdir(), 'jarvis-desktop');
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, 'background-agent-config.json');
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
    if (this.child && !this.child.killed) {
      return true;
    }

    const workerScript = path.join(__dirname, 'agentWorker.js');
    if (!fs.existsSync(workerScript)) {
      this.lastError = 'Compiled background agent worker script not found; build required.';
      return false;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const pipeSuffix = `${process.pid}-${Date.now()}`;
    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\jarvis-bg-agent-${pipeSuffix}`
        : path.join(os.tmpdir(), `jarvis-bg-agent-${pipeSuffix}.sock`);

    let workspaceDir = os.tmpdir();
    try {
      workspaceDir = path.join(app.getPath('userData'), 'workspace');
      fs.mkdirSync(workspaceDir, { recursive: true });
    } catch {
      // fallback to os.tmpdir()
    }

    return await new Promise<boolean>((resolve) => {
      const child = spawn(process.execPath, [workerScript], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          JARVIS_AGENT_PIPE: pipeName,
          JARVIS_AGENT_TOKEN: token,
          JARVIS_AGENT_ROOTS: [workspaceDir, os.tmpdir()].join(path.delimiter),
        },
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
          this.pipeName = pipeName;
          this.authToken = token;
          this.startedAt = new Date().toISOString();
          this.lastError = undefined;
          resolve(true);
        } else {
          resolve(false);
        }
      });

      child.once('exit', () => {
        clearTimeout(timer);
        this.child = null;
        this.pipeName = null;
        this.authToken = null;
      });
    });
  }

  public async stopWorker(): Promise<void> {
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
    }
    this.child = null;
    this.pipeName = null;
    this.authToken = null;
  }

  public async getStatus(): Promise<BackgroundAgentStatusSnapshot> {
    const cloudSession: CloudSessionStatus = await this.hostingProvider.getSessionStatus();
    if (this.pipeName && this.authToken && this.child && !this.child.killed) {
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
            pid: d.pid ?? this.child.pid ?? null,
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
