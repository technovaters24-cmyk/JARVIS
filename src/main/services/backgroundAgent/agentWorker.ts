import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { CloudConnectionManager } from '../cloudProtocol/cloudConnectionManager';
import { CloudMessageDispatcher } from '../cloudAgent/cloudMessageDispatcher';
import { LocalToolRegistry } from '../cloudAgent/localToolRegistry';
import { TaskExecutionEngine, type CloudTaskRecord, type CloudTaskStepSpec } from '../cloudAgent/taskExecutionEngine';
import { AuthenticatedNamedPipeServer } from './namedPipeServer';
import type { PipeRpcRequest } from './types';

export interface BackgroundAgentRuntimeOptions {
  pipeName: string;
  authToken: string;
  authorizedRoots: string[];
  cloudEndpointUrl?: string;
  cloudClientId?: string;
  cloudAuthToken?: string;
  autoConnectCloud?: boolean;
}

export class BackgroundAgentRuntime {
  public readonly startedAt = new Date().toISOString();
  public readonly registry: LocalToolRegistry;
  public readonly taskEngine: TaskExecutionEngine;
  public readonly cloudConnection: CloudConnectionManager;
  public readonly dispatcher: CloudMessageDispatcher;
  private readonly pipeServer: AuthenticatedNamedPipeServer;
  private readonly runningTasks = new Map<string, Promise<CloudTaskRecord>>();
  private readonly initialCloudConfig?: {
    endpointUrl: string;
    clientId: string;
    authToken?: string;
    autoConnect: boolean;
  };

  constructor(options: BackgroundAgentRuntimeOptions) {
    this.registry = new LocalToolRegistry({
      authorizedRoots: options.authorizedRoots,
      openUrl: async (validatedUrl: string) => {
        if (process.platform === 'win32') {
          await new Promise<void>((resolve, reject) => {
            execFile('rundll32.exe', ['url.dll,FileProtocolHandler', validatedUrl], { timeout: 3000 }, (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
        }
      },
    });
    this.taskEngine = new TaskExecutionEngine(this.registry);
    this.cloudConnection = new CloudConnectionManager();
    this.dispatcher = new CloudMessageDispatcher({
      cloudConnection: this.cloudConnection,
      registry: this.registry,
      taskEngine: this.taskEngine,
      runningTasks: this.runningTasks,
    });

    if (options.cloudEndpointUrl) {
      this.initialCloudConfig = {
        endpointUrl: options.cloudEndpointUrl,
        clientId: options.cloudClientId || `win-agent-${process.pid}`,
        authToken: options.cloudAuthToken,
        autoConnect: Boolean(options.autoConnectCloud),
      };
    }

    this.cloudConnection.onMessage((env) => {
      void this.dispatcher.dispatch(env);
    });

    this.pipeServer = new AuthenticatedNamedPipeServer({
      pipeName: options.pipeName,
      authToken: options.authToken,
      onRequest: (req) => this.handleRpc(req),
    });
  }

  public async start(): Promise<void> {
    await this.pipeServer.start();
    if (this.initialCloudConfig?.autoConnect && this.initialCloudConfig.endpointUrl) {
      void this.cloudConnection
        .connect({
          endpointUrl: this.initialCloudConfig.endpointUrl,
          clientId: this.initialCloudConfig.clientId,
          authToken: this.initialCloudConfig.authToken,
        })
        .catch(() => {
          // Reconnect/error status exposed via getStatus()
        });
    }
  }

  public async stop(): Promise<void> {
    await this.taskEngine.handleCloudShutdown(this.runningTasks, 2000);
    this.cloudConnection.disconnect();
    await this.pipeServer.stop();
  }

  private async handleRpc(req: PipeRpcRequest): Promise<unknown> {
    const params = req.params || {};
    switch (req.method) {
      case 'agent.status':
        return {
          pid: process.pid,
          startedAt: this.startedAt,
          cloudConnection: this.cloudConnection.getStatus(),
          tasks: this.taskEngine.listTasks(),
          recentToolLogs: this.registry.getExecutionLogs(25),
        };

      case 'tools.list':
        return this.registry.listTools();

      case 'tools.execute': {
        const toolId = String(params.toolId || '');
        const args = (params.arguments as Record<string, unknown>) || {};
        return await this.registry.executeTool(toolId, args);
      }

      case 'task.run': {
        const taskId = String(params.taskId || `task-${Date.now()}`);
        const goal = String(params.goal || 'Background task');
        const steps = Array.isArray(params.steps) ? (params.steps as CloudTaskStepSpec[]) : [];
        this.taskEngine.createTask(taskId, goal, steps);
        const promise = this.taskEngine.executeTask(taskId);
        this.runningTasks.set(taskId, promise);
        try {
          return await promise;
        } finally {
          this.runningTasks.delete(taskId);
        }
      }

      case 'task.resume': {
        const taskId = String(params.taskId || '');
        const approval = {
          approvalId: String(params.approvalId || ''),
          approved: Boolean(params.approved),
          paramsHash: String(params.paramsHash || ''),
        };
        const promise = this.taskEngine.resumeTask(taskId, approval);
        this.runningTasks.set(taskId, promise);
        try {
          return await promise;
        } finally {
          this.runningTasks.delete(taskId);
        }
      }

      case 'task.cancel':
        return this.taskEngine.cancelTask(String(params.taskId || ''), String(params.reason || 'Cancelled'));

      case 'task.list':
        return this.taskEngine.listTasks();

      case 'cloud.connect': {
        const endpointUrl = String(params.endpointUrl || '');
        const clientId = String(params.clientId || `win-agent-${process.pid}`);
        const authToken = typeof params.authToken === 'string' ? params.authToken : undefined;
        await this.cloudConnection.connect({ endpointUrl, clientId, authToken });
        return this.cloudConnection.getStatus();
      }

      case 'cloud.disconnect':
        this.cloudConnection.disconnect();
        return this.cloudConnection.getStatus();

      case 'shutdown.graceful':
        return await this.taskEngine.handleCloudShutdown(
          this.runningTasks,
          Number(params.gracePeriodMs ?? 3000)
        );

      default:
        throw new Error(`Unsupported background agent RPC method '${String(req.method)}'.`);
    }
  }
}

// Standalone worker entrypoint when spawned as a separate OS process
if (require.main === module) {
  const pipeName = process.env.JARVIS_AGENT_PIPE;
  const authToken = process.env.JARVIS_AGENT_TOKEN;
  const rootsRaw = process.env.JARVIS_AGENT_ROOTS;
  const authorizedRoots = rootsRaw
    ? rootsRaw.split(path.delimiter).filter(Boolean)
    : [os.tmpdir()];

  if (!pipeName || !authToken) {
    process.exit(1);
  }

  const runtime = new BackgroundAgentRuntime({
    pipeName,
    authToken,
    authorizedRoots,
    cloudEndpointUrl: process.env.JARVIS_CLOUD_ENDPOINT || undefined,
    autoConnectCloud: process.env.JARVIS_CLOUD_AUTOCONNECT === '1',
  });
  // Clear token from process.env after reading it into memory
  delete process.env.JARVIS_AGENT_TOKEN;
  runtime
    .start()
    .then(() => {
      process.send?.({ ready: true, pid: process.pid, pipeName });
    })
    .catch(() => process.exit(1));

  const shutdown = () => {
    runtime.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
