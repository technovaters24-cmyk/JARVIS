import type { WakeWordStatus } from './types';

export interface IWakeWordEngine {
  readonly engineName: string;
  readonly phrase: string;
  getStatus(): WakeWordStatus;
  start(): Promise<{ started: boolean; reason?: string }>;
  stop(): Promise<void>;
}

/**
 * Honest local wake-word adapter for "Hey J.A.R.V.I.S." when no native keyword spotter
 * (openWakeWord / Picovoice Porcupine) is installed in the current environment.
 */
export class HonestLocalWakeWordAdapter implements IWakeWordEngine {
  public readonly engineName = 'none (push-to-talk fallback)';
  public readonly phrase = 'Hey J.A.R.V.I.S.';
  private active = false;

  public getStatus(): WakeWordStatus {
    return {
      supported: false,
      engine: this.engineName,
      phrase: this.phrase,
      active: this.active,
      reason:
        'Local wake-word engine (openWakeWord / Porcupine) is not installed on host; push-to-talk is active without streaming background mic audio.',
    };
  }

  public async start(): Promise<{ started: boolean; reason?: string }> {
    this.active = false;
    return {
      started: false,
      reason: this.getStatus().reason,
    };
  }

  public async stop(): Promise<void> {
    this.active = false;
  }
}
