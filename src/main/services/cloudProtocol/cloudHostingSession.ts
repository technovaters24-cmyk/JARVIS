/**
 * Provider-agnostic Cloud Compute Hosting Session Abstraction.
 * Intentionally uncoupled from Kaggle, Colab, Oracle Cloud, or any single vendor.
 */

export type CloudSessionLifecycleState =
  | 'STOPPED'
  | 'STARTING'
  | 'WAITING_FOR_READINESS'
  | 'RUNNING'
  | 'STOPPING'
  | 'CAPACITY_LIMITED'
  | 'TERMINATED_UNEXPECTEDLY'
  | 'ERROR';

export interface CloudSessionConnectionInfo {
  endpointUrl: string;
  wsUrl: string;
  modelName: string;
  authScheme: 'hmac_token' | 'bearer';
}

export interface CloudSessionStatus {
  providerLabel: string;
  state: CloudSessionLifecycleState;
  sessionId: string | null;
  startedAt: string | null;
  gpuAvailable: boolean;
  capacityWarning?: string;
  lastError?: string;
  connectionInfo?: CloudSessionConnectionInfo;
}

export interface ICloudHostingSessionProvider {
  readonly providerLabel: string;
  startSession(): Promise<CloudSessionStatus>;
  stopSession(graceful?: boolean): Promise<CloudSessionStatus>;
  restartSession(): Promise<CloudSessionStatus>;
  getSessionStatus(): Promise<CloudSessionStatus>;
  waitForReadiness(timeoutMs: number): Promise<CloudSessionConnectionInfo>;
}

/**
 * Unconfigured placeholder adapter until a user-configured cloud compute provider is plugged in.
 * Reports honest status without fabricating free unlimited hosting or GPU guarantees.
 */
export class UnconfiguredCloudHostingProvider implements ICloudHostingSessionProvider {
  public readonly providerLabel = 'Unconfigured Cloud Host';
  private state: CloudSessionLifecycleState = 'STOPPED';

  public async startSession(): Promise<CloudSessionStatus> {
    this.state = 'ERROR';
    return {
      providerLabel: this.providerLabel,
      state: this.state,
      sessionId: null,
      startedAt: null,
      gpuAvailable: false,
      capacityWarning: 'No cloud hosting backend is deployed or configured yet.',
      lastError: 'Configure a cloud endpoint URL and hosting adapter in Settings.',
    };
  }

  public async stopSession(): Promise<CloudSessionStatus> {
    this.state = 'STOPPED';
    return this.getSessionStatus();
  }

  public async restartSession(): Promise<CloudSessionStatus> {
    return this.startSession();
  }

  public async getSessionStatus(): Promise<CloudSessionStatus> {
    return {
      providerLabel: this.providerLabel,
      state: this.state,
      sessionId: null,
      startedAt: null,
      gpuAvailable: false,
      capacityWarning: 'On-demand free hosting availability and GPU allocation are not guaranteed.',
    };
  }

  public async waitForReadiness(): Promise<CloudSessionConnectionInfo> {
    throw new Error('No cloud hosting session provider is configured.');
  }
}
