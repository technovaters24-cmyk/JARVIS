import * as crypto from 'crypto';
import type { ToolCallRequest } from './types';

export interface LoopGuardOptions {
  maxSteps?: number;
  maxIdenticalCalls?: number;
  maxPingPongCycles?: number;
}

export interface LoopGuardVerdict {
  allowed: boolean;
  blocked: boolean;
  warned: boolean;
  reason?: string;
}

/**
 * Deterministic safeguard inspired by OpenJarvis LoopGuard:
 * prevents infinite tool loops, duplicate argument repetition, and A-B-A-B ping-pong cycles.
 */
export class LoopGuard {
  private readonly maxSteps: number;
  private readonly maxIdenticalCalls: number;
  private readonly maxPingPongCycles: number;

  private stepCount = 0;
  private readonly callCounts = new Map<string, number>();
  private readonly recentSignatures: string[] = [];

  constructor(options?: LoopGuardOptions) {
    this.maxSteps = options?.maxSteps ?? 10;
    this.maxIdenticalCalls = options?.maxIdenticalCalls ?? 3;
    this.maxPingPongCycles = options?.maxPingPongCycles ?? 2;
  }

  public reset(): void {
    this.stepCount = 0;
    this.callCounts.clear();
    this.recentSignatures.length = 0;
  }

  private hashCall(request: ToolCallRequest): string {
    const normalizedArgs = JSON.stringify(request.arguments ?? {}, Object.keys(request.arguments ?? {}).sort());
    return crypto
      .createHash('sha256')
      .update(`${request.toolName}:${normalizedArgs}`)
      .digest('hex')
      .slice(0, 16);
  }

  public checkAndRecord(request: ToolCallRequest): LoopGuardVerdict {
    this.stepCount += 1;
    if (this.stepCount > this.maxSteps) {
      return {
        allowed: false,
        blocked: true,
        warned: true,
        reason: `Step limit exceeded (${this.maxSteps} max steps).`,
      };
    }

    const sig = this.hashCall(request);
    const nextCount = (this.callCounts.get(sig) ?? 0) + 1;
    this.callCounts.set(sig, nextCount);

    if (nextCount > this.maxIdenticalCalls) {
      return {
        allowed: false,
        blocked: true,
        warned: true,
        reason: `Identical tool call '${request.toolName}' repeated more than ${this.maxIdenticalCalls} times.`,
      };
    }

    this.recentSignatures.push(sig);
    if (this.recentSignatures.length > 6) {
      this.recentSignatures.shift();
    }

    // Period-2 ping-pong detection: A-B-A-B
    if (this.recentSignatures.length >= 4) {
      const len = this.recentSignatures.length;
      const a1 = this.recentSignatures[len - 4];
      const b1 = this.recentSignatures[len - 3];
      const a2 = this.recentSignatures[len - 2];
      const b2 = this.recentSignatures[len - 1];
      if (a1 === a2 && b1 === b2 && a1 !== b1 && this.maxPingPongCycles <= 2) {
        return {
          allowed: false,
          blocked: true,
          warned: true,
          reason: `Ping-pong tool cycle detected around '${request.toolName}'.`,
        };
      }
    }

    return {
      allowed: true,
      blocked: false,
      warned: nextCount === this.maxIdenticalCalls,
    };
  }
}
