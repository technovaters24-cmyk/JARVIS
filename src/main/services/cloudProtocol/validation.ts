import {
  CLOUD_PROTOCOL_VERSION,
  type CloudEnvelope,
  type CloudMessageType,
} from './types';

const ALLOWED_TYPES: ReadonlySet<string> = new Set<CloudMessageType>([
  'client.register',
  'auth.challenge',
  'auth.verify',
  'auth.ok',
  'heartbeat.ping',
  'heartbeat.pong',
  'chat.request',
  'chat.response',
  'task.create',
  'task.update',
  'tool.request',
  'tool.result',
  'approval.request',
  'approval.response',
  'task.cancel',
  'cloud.shutdown',
  'error',
]);

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'eval',
  'execScript',
]);

function hasForbiddenKeys(obj: unknown, depth = 0): boolean {
  if (depth > 8 || !obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    return obj.some((item) => hasForbiddenKeys(item, depth + 1));
  }
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys((obj as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

export interface CloudEnvelopeValidation {
  valid: boolean;
  envelope?: CloudEnvelope;
  error?: string;
}

/**
 * Validates every incoming/outgoing cloud protocol envelope before processing.
 * Rejects version mismatches, unknown types, missing correlation IDs, and prototype-pollution keys.
 */
export function validateCloudEnvelope(raw: unknown): CloudEnvelopeValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: 'Cloud message must be a JSON object.' };
  }

  if (hasForbiddenKeys(raw)) {
    return { valid: false, error: 'Cloud message contains forbidden property keys.' };
  }

  const msg = raw as Record<string, unknown>;
  if (msg.version !== CLOUD_PROTOCOL_VERSION) {
    return { valid: false, error: `Unsupported protocol version '${String(msg.version)}'.` };
  }

  if (typeof msg.messageId !== 'string' || !msg.messageId.trim() || msg.messageId.length > 128) {
    return { valid: false, error: 'Invalid or missing messageId.' };
  }

  if (typeof msg.correlationId !== 'string' || !msg.correlationId.trim() || msg.correlationId.length > 128) {
    return { valid: false, error: 'Invalid or missing correlationId.' };
  }

  if (typeof msg.sessionId !== 'string' || msg.sessionId.length > 128) {
    return { valid: false, error: 'Invalid sessionId.' };
  }

  if (typeof msg.timestamp !== 'string' || Number.isNaN(Date.parse(msg.timestamp))) {
    return { valid: false, error: 'Invalid ISO timestamp.' };
  }

  if (typeof msg.type !== 'string' || !ALLOWED_TYPES.has(msg.type)) {
    return { valid: false, error: `Unknown cloud message type '${String(msg.type)}'.` };
  }

  if (!msg.payload || typeof msg.payload !== 'object' || Array.isArray(msg.payload)) {
    return { valid: false, error: 'Cloud message payload must be an object.' };
  }

  const payload = msg.payload as Record<string, unknown>;
  if (msg.type === 'tool.request') {
    if (
      typeof payload.taskId !== 'string' ||
      typeof payload.stepId !== 'string' ||
      typeof payload.toolName !== 'string' ||
      !payload.toolName.trim() ||
      !payload.arguments ||
      typeof payload.arguments !== 'object' ||
      Array.isArray(payload.arguments)
    ) {
      return { valid: false, error: 'Malformed tool.request payload.' };
    }
  } else if (msg.type === 'task.create') {
    if (typeof payload.taskId !== 'string' || typeof payload.goal !== 'string' || !Array.isArray(payload.steps)) {
      return { valid: false, error: 'Malformed task.create payload.' };
    }
  } else if (msg.type === 'cloud.shutdown') {
    if (typeof payload.reason !== 'string' || typeof payload.gracePeriodMs !== 'number') {
      return { valid: false, error: 'Malformed cloud.shutdown payload.' };
    }
  }

  return { valid: true, envelope: msg as unknown as CloudEnvelope };
}

export function createCloudEnvelope<T>(
  type: CloudMessageType,
  sessionId: string,
  correlationId: string,
  payload: T
): CloudEnvelope<T> {
  return {
    version: CLOUD_PROTOCOL_VERSION,
    messageId: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    correlationId,
    sessionId,
    timestamp: new Date().toISOString(),
    type,
    payload,
  };
}
