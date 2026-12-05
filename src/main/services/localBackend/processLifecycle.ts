import type { LocalBackendConfig } from '../../../shared/types';
import { validateLocalBackendConfig } from './validation';

export type LocalProcessState = 'unmanaged' | 'stopped' | 'starting' | 'running' | 'error';

export interface ProcessLifecycleSnapshot {
  state: LocalProcessState;
  pythonCompatibilityNote: string;
  bindAddress: string;
  port: number | null;
  lastError?: string;
}

export interface SidecarLaunchSpec {
  command: string;
  args: string[];
  bindHost: '127.0.0.1';
  port: number;
  requiresIsolatedPython: boolean;
  supportedPythonRange: string;
}

/**
 * Defines the restricted process-supervision contract for an optional local OpenJarvis sidecar.
 * Does NOT spawn child processes automatically at Electron startup so system Python (3.14+/3.15+)
 * and laptop RAM remain untouched unless explicitly opted in.
 */
export class LocalBackendProcessManager {
  private state: LocalProcessState = 'unmanaged';
  private lastError: string | undefined;

  public getSnapshot(config: LocalBackendConfig): ProcessLifecycleSnapshot {
    let port: number | null = null;
    try {
      const parsed = new URL(config.baseUrl);
      port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    } catch {
      port = null;
    }

    return {
      state: this.state,
      pythonCompatibilityNote:
        'OpenJarvis requires Python 3.11-3.13 in an isolated venv; system Python >=3.14 must not be downgraded.',
      bindAddress: '127.0.0.1',
      port,
      lastError: this.lastError,
    };
  }

  /**
   * Builds strictly validated, loopback-only launch arguments for an OpenJarvis sidecar.
   * Rejects non-loopback configs or invalid executables cleanly.
   */
  public buildSafeSidecarLaunchSpec(
    pythonExecutable: string,
    config: LocalBackendConfig
  ): SidecarLaunchSpec {
    const validation = validateLocalBackendConfig(config);
    if (!validation.valid || !validation.normalizedBaseUrl) {
      this.state = 'error';
      this.lastError = validation.errors.join('; ');
      throw new Error(`Refusing sidecar launch with invalid config: ${this.lastError}`);
    }

    const cleanExe = pythonExecutable.trim();
    if (!cleanExe || cleanExe.includes('&&') || cleanExe.includes(';') || cleanExe.includes('|')) {
      throw new Error('Invalid Python executable path.');
    }

    const parsed = new URL(validation.normalizedBaseUrl);
    const port = parsed.port ? Number(parsed.port) : 8000;

    return {
      command: cleanExe,
      args: [
        '-m',
        'openjarvis.cli',
        'serve',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      bindHost: '127.0.0.1',
      port,
      requiresIsolatedPython: true,
      supportedPythonRange: '>=3.11,<3.14',
    };
  }

  public markStopped(): void {
    this.state = 'stopped';
    this.lastError = undefined;
  }
}
