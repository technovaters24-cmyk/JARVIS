import * as crypto from 'crypto';
import {
  type ClientRegisterPayload,
  type CloudClientConfig,
  type CloudConnectionState,
  type CloudConnectionStatusSnapshot,
  type CloudEnvelope,
  type CloudMessageType,
} from './types';
import { createCloudEnvelope, validateCloudEnvelope } from './validation';

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export function isSecureCloudEndpoint(rawUrl: string): { valid: boolean; wsUrl?: string; reason?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';

    if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'wss:';
      return { valid: true, wsUrl: `${wsProto}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}` };
    }
    if ((parsed.protocol === 'http:' || parsed.protocol === 'ws:') && isLoopback) {
      return { valid: true, wsUrl: `ws://${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}` };
    }
    return {
      valid: false,
      reason: `Insecure cloud protocol '${parsed.protocol}' rejected for non-loopback host '${host}'. Use https:// or wss://.`,
    };
  } catch {
    return { valid: false, reason: `Malformed cloud endpoint URL '${rawUrl}'.` };
  }
}

export function computeBackoffWithJitter(attempt: number, baseMs = 1000, maxMs = 30000): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const jitter = Math.floor(Math.random() * Math.min(500, exp * 0.25));
  return Math.min(maxMs, exp + jitter);
}

export class CloudConnectionManager {
  private readonly wsFactory: WebSocketFactory;
  private config: CloudClientConfig | null = null;
  private ws: WebSocketLike | null = null;
  private state: CloudConnectionState = 'DISCONNECTED';
  private sessionId: string | null = null;
  private lastHeartbeatAt: string | null = null;
  private lastError: string | null = null;
  private reconnectAttempt = 0;
  private heartbeatSeq = 0;
  private manualDisconnect = false;
  private shutdownRequested = false;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly messageHandlers = new Set<(env: CloudEnvelope) => void>();
  private readonly statusHandlers = new Set<(snap: CloudConnectionStatusSnapshot) => void>();
  private readonly pendingCorrelations = new Map<
    string,
    { resolve: (env: CloudEnvelope) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private readonly seenAuthNonces = new Set<string>();
  private authenticatedSessionId: string | null = null;
  private pendingAuthSettle:
    | { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
    | null = null;

  constructor(options?: { wsFactory?: WebSocketFactory }) {
    this.wsFactory =
      options?.wsFactory ??
      ((url: string) => {
        const WS = (globalThis as any).WebSocket;
        if (!WS) throw new Error('WebSocket implementation unavailable in this runtime.');
        return new WS(url) as WebSocketLike;
      });
  }

  public getStatus(): CloudConnectionStatusSnapshot {
    const transportConnected = Boolean(this.ws && this.ws.readyState === 1);
    const authenticated = this.state === 'CONNECTED' && Boolean(this.authenticatedSessionId);
    return {
      state: this.state,
      transportConnected,
      authenticated,
      endpointUrl: this.config?.endpointUrl ?? null,
      sessionId: this.sessionId,
      lastHeartbeatAt: this.lastHeartbeatAt,
      reconnectAttempt: this.reconnectAttempt,
      lastError: this.lastError,
    };
  }

  public isAuthenticated(): boolean {
    return this.state === 'CONNECTED' && Boolean(this.authenticatedSessionId);
  }

  public onMessage(handler: (env: CloudEnvelope) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  public onStatusChange(handler: (snap: CloudConnectionStatusSnapshot) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private setState(next: CloudConnectionState, error?: string | null): void {
    this.state = next;
    if (error !== undefined) {
      this.lastError = error;
    }
    const snap = this.getStatus();
    for (const h of this.statusHandlers) {
      h(snap);
    }
  }

  public async connect(config: CloudClientConfig): Promise<void> {
    const check = isSecureCloudEndpoint(config.endpointUrl);
    if (!check.valid || !check.wsUrl) {
      this.setState('ERROR', check.reason || 'Invalid cloud endpoint');
      throw new Error(check.reason || 'Invalid cloud endpoint');
    }

    this.clearTimers();
    this.manualDisconnect = false;
    this.shutdownRequested = false;
    this.authenticatedSessionId = null;
    this.seenAuthNonces.clear();
    this.config = { ...config };
    this.sessionId = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.setState('CONNECTING', null);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeoutMs = config.connectTimeoutMs ?? 10000;
      const authTimeoutMs = config.authTimeoutMs ?? timeoutMs;
      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.pendingAuthSettle = null;
          this.setState('ERROR', `Connection/authentication timed out after ${timeoutMs}ms`);
          try {
            this.ws?.close(4008, 'Auth timeout');
          } catch {
            // ignore
          }
          reject(new Error(`Cloud connection/authentication timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      const socket = this.wsFactory(check.wsUrl!);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempt = 0;
        if (!config.authToken || !config.authToken.trim()) {
          clearTimeout(connectTimer);
          settled = true;
          const errMsg = 'Cloud authentication failed: missing client token.';
          this.setState('ERROR', errMsg);
          try {
            socket.close(4001, 'Missing token');
          } catch {
            // ignore
          }
          reject(new Error(errMsg));
          return;
        }

        this.setState('AUTHENTICATING', null);

        const regPayload: ClientRegisterPayload = {
          clientId: config.clientId,
          deviceName: process.env.COMPUTERNAME || 'WINDOWS-CLIENT',
          platform: 'win32',
          agentVersion: '0.7.0',
          capabilities: ['file_ops', 'app_launch', 'system_telemetry', 'approval_gate'],
        };
        this.sendRaw(createCloudEnvelope('client.register', this.sessionId || 'pending', `reg-${Date.now()}`, regPayload));

        const authTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.pendingAuthSettle = null;
            const errMsg = `Cloud authentication timed out after ${authTimeoutMs}ms`;
            this.setState('ERROR', errMsg);
            try {
              socket.close(4008, 'Authentication timeout');
            } catch {
              // ignore
            }
            reject(new Error(errMsg));
          }
        }, authTimeoutMs);

        this.pendingAuthSettle = {
          resolve: () => {
            if (!settled) {
              clearTimeout(connectTimer);
              clearTimeout(authTimer);
              settled = true;
              this.pendingAuthSettle = null;
              this.setState('CONNECTED', null);
              this.startHeartbeat();
              resolve();
            }
          },
          reject: (err: Error) => {
            if (!settled) {
              clearTimeout(connectTimer);
              clearTimeout(authTimer);
              settled = true;
              this.pendingAuthSettle = null;
              this.setState('ERROR', err.message);
              reject(err);
            }
          },
          timer: authTimer,
        };
      };

      socket.onmessage = (ev) => {
        this.handleIncomingRaw(ev.data);
      };

      socket.onerror = () => {
        this.lastError = 'Cloud WebSocket transport error.';
        if (!settled) {
          clearTimeout(connectTimer);
          settled = true;
          this.setState('ERROR', this.lastError);
          reject(new Error(this.lastError));
        }
      };

      socket.onclose = (ev) => {
        clearTimeout(connectTimer);
        this.stopHeartbeat();
        if (this.manualDisconnect || this.shutdownRequested) {
          this.setState('DISCONNECTED', null);
          return;
        }
        const reason = ev?.reason || `Connection closed (code ${ev?.code ?? 1006})`;
        this.scheduleReconnect(reason);
        if (!settled) {
          settled = true;
          reject(new Error(reason));
        }
      };
    });
  }

  private handleIncomingRaw(rawData: unknown): void {
    let parsed: unknown;
    try {
      parsed = typeof rawData === 'string' ? JSON.parse(rawData) : JSON.parse(String(rawData));
    } catch {
      this.lastError = 'Received malformed JSON from cloud brain.';
      return;
    }

    const validation = validateCloudEnvelope(parsed);
    if (!validation.valid || !validation.envelope) {
      this.lastError = validation.error || 'Rejected invalid cloud envelope.';
      return;
    }

    const env = validation.envelope;
    if (env.type === 'auth.challenge') {
      if (this.state !== 'AUTHENTICATING') {
        this.lastError = 'Rejected unexpected auth.challenge outside AUTHENTICATING state.';
        return;
      }
      const payload = env.payload as { nonce?: unknown; expiresAt?: unknown };
      const nonce = typeof payload.nonce === 'string' ? payload.nonce.trim() : '';
      const expiresAt = typeof payload.expiresAt === 'string' ? Date.parse(payload.expiresAt) : NaN;
      if (!nonce || nonce.length < 8) {
        const errMsg = 'Invalid auth challenge nonce.';
        this.pendingAuthSettle?.reject(new Error(errMsg));
        this.failAndClose(errMsg);
        return;
      }
      if (!Number.isNaN(expiresAt) && Date.now() > expiresAt) {
        const errMsg = 'Auth challenge expired.';
        this.pendingAuthSettle?.reject(new Error(errMsg));
        this.failAndClose(errMsg);
        return;
      }
      if (this.seenAuthNonces.has(nonce)) {
        const errMsg = 'Rejected duplicate or replayed auth challenge nonce.';
        this.pendingAuthSettle?.reject(new Error(errMsg));
        this.failAndClose(errMsg);
        return;
      }
      this.seenAuthNonces.add(nonce);

      const secret = this.config?.authToken || '';
      if (!secret) {
        const errMsg = 'Cloud authentication failed: missing client token.';
        this.pendingAuthSettle?.reject(new Error(errMsg));
        this.failAndClose(errMsg);
        return;
      }
      const tokenDigest = crypto.createHmac('sha256', secret).update(nonce).digest('hex');
      this.sendRaw(
        createCloudEnvelope('auth.verify', env.sessionId || this.sessionId || '', env.correlationId, {
          clientId: this.config?.clientId || 'unknown',
          tokenDigest,
          nonce,
        })
      );
      return;
    }

    if (env.type === 'auth.ok') {
      if (this.state === 'AUTHENTICATING') {
        if (env.sessionId && this.sessionId && env.sessionId !== this.sessionId) {
          const errMsg = `Rejected auth.ok for unexpected session '${env.sessionId}'.`;
          this.pendingAuthSettle?.reject(new Error(errMsg));
          this.failAndClose(errMsg);
          return;
        }
        this.authenticatedSessionId = this.sessionId || env.sessionId || 'authenticated';
        this.pendingAuthSettle?.resolve();
      }
      return;
    }

    if (env.type === 'cloud.shutdown') {
      this.shutdownRequested = true;
      this.setState('SHUTTING_DOWN', (env.payload as { reason?: string }).reason || 'Cloud shutdown requested.');
    }

    if (env.type === 'error') {
      const errMsg = String((env.payload as { message?: string }).message || 'Cloud protocol error');
      this.lastError = errMsg;
      if (this.state === 'AUTHENTICATING') {
        this.pendingAuthSettle?.reject(new Error(errMsg));
        this.failAndClose(errMsg);
        return;
      }
    }

    if (env.type !== 'error' && env.type !== 'cloud.shutdown') {
      if (!this.isAuthenticated()) {
        this.lastError = `Rejected '${env.type}' before authentication completed.`;
        return;
      }
      if (this.authenticatedSessionId && env.sessionId && env.sessionId !== this.authenticatedSessionId) {
        this.lastError = `Rejected '${env.type}' from unexpected session '${env.sessionId}'.`;
        return;
      }
    }

    if (env.type === 'heartbeat.pong') {
      this.lastHeartbeatAt = new Date().toISOString();
      return;
    }

    const pending = this.pendingCorrelations.get(env.correlationId);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingCorrelations.delete(env.correlationId);
      pending.resolve(env);
    }

    for (const handler of this.messageHandlers) {
      handler(env);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const intervalMs = this.config?.heartbeatIntervalMs ?? 15000;
    this.heartbeatTimer = setInterval(() => {
      if (this.state === 'CONNECTED' && this.ws?.readyState === 1) {
        this.heartbeatSeq += 1;
        this.sendRaw(
          createCloudEnvelope('heartbeat.ping', this.sessionId || '', `hb-${this.heartbeatSeq}`, {
            seq: this.heartbeatSeq,
            activeTaskCount: 0,
          })
        );
      }
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(reason: string): void {
    if (!this.config || this.manualDisconnect || this.shutdownRequested) return;
    const delayMs = computeBackoffWithJitter(
      this.reconnectAttempt,
      this.config.reconnectBaseDelayMs ?? 1000,
      this.config.reconnectMaxDelayMs ?? 30000
    );
    this.reconnectAttempt += 1;
    this.setState('RECONNECTING', reason);
    this.reconnectTimer = setTimeout(() => {
      if (this.config && !this.manualDisconnect && !this.shutdownRequested) {
        this.connect(this.config).catch(() => {});
      }
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const [corrId, entry] of this.pendingCorrelations.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Cloud connection closed.'));
      this.pendingCorrelations.delete(corrId);
    }
  }

  public sendRaw(envelope: CloudEnvelope<unknown>): boolean {
    if (!this.ws || this.ws.readyState !== 1) {
      return false;
    }
    this.ws.send(JSON.stringify(envelope));
    return true;
  }

  public async sendRequest<TReq, TResp = Record<string, unknown>>(
    type: CloudMessageType,
    payload: TReq,
    timeoutMs = 15000
  ): Promise<CloudEnvelope<TResp>> {
    if (!this.isAuthenticated()) {
      throw new Error(`Cannot send '${type}': cloud session is not authenticated.`);
    }
    const correlationId = `corr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const env = createCloudEnvelope(type, this.sessionId || '', correlationId, payload);
    if (!this.sendRaw(env)) {
      throw new Error(`Cannot send '${type}': cloud WebSocket not connected.`);
    }
    return await new Promise<CloudEnvelope<TResp>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCorrelations.delete(correlationId);
        reject(new Error(`Cloud request '${type}' timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.pendingCorrelations.set(correlationId, {
        resolve: resolve as (e: CloudEnvelope) => void,
        reject,
        timer,
      });
    });
  }

  private failAndClose(reason: string): void {
    this.authenticatedSessionId = null;
    this.seenAuthNonces.clear();
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(4003, 'Authentication failed');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setState('ERROR', reason);
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.authenticatedSessionId = null;
    this.seenAuthNonces.clear();
    if (this.pendingAuthSettle) {
      clearTimeout(this.pendingAuthSettle.timer);
      this.pendingAuthSettle = null;
    }
    if (this.config?.authToken) {
      this.config.authToken = undefined;
    }
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch {
        // ignore close failure
      }
      this.ws = null;
    }
    this.setState('DISCONNECTED', null);
  }
}
