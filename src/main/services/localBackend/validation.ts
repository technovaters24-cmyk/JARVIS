import type { LocalBackendConfig, LocalBackendKind } from '../../../shared/types';
import type { LocalBackendValidationResult } from './types';

const ALLOWED_KINDS: ReadonlySet<LocalBackendKind> = new Set([
  'ollama',
  'openjarvis_sidecar',
  'openai_compat',
]);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

export const MIN_LOCAL_TIMEOUT_MS = 1000;
export const MAX_LOCAL_TIMEOUT_MS = 120000;

/**
 * Verifies that a URL hostname strictly targets the local loopback interface.
 * Rejects wildcard bind addresses (0.0.0.0), LAN IPs, metadata IPs, and external hosts.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * Validates and normalizes a local inference backend configuration.
 */
export function validateLocalBackendConfig(
  config: Partial<LocalBackendConfig> | undefined | null
): LocalBackendValidationResult {
  const errors: string[] = [];

  if (!config || typeof config !== 'object') {
    return { valid: false, errors: ['Local backend configuration object is required.'] };
  }

  if (!config.kind || !ALLOWED_KINDS.has(config.kind)) {
    errors.push(`Unsupported local backend kind '${String(config.kind)}'.`);
  }

  if (typeof config.model !== 'string' || config.model.trim().length === 0) {
    errors.push('Local backend model name must be a non-empty string.');
  }

  const timeoutMs = config.timeoutMs;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < MIN_LOCAL_TIMEOUT_MS ||
    timeoutMs > MAX_LOCAL_TIMEOUT_MS
  ) {
    errors.push(
      `Local backend timeoutMs must be between ${MIN_LOCAL_TIMEOUT_MS} and ${MAX_LOCAL_TIMEOUT_MS}.`
    );
  }

  let normalizedBaseUrl: string | undefined;
  if (typeof config.baseUrl !== 'string' || config.baseUrl.trim().length === 0) {
    errors.push('Local backend baseUrl is required.');
  } else {
    try {
      const parsed = new URL(config.baseUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push(`Unsupported URL protocol '${parsed.protocol}'. Use http:// on loopback.`);
      } else if (!isLoopbackHostname(parsed.hostname)) {
        errors.push(
          `Non-loopback host '${parsed.hostname}' rejected. Only 127.0.0.1, localhost, or ::1 are permitted.`
        );
      } else if (parsed.username || parsed.password) {
        errors.push('Embedded credentials in local backend URL are not permitted.');
      } else if (parsed.search || parsed.hash) {
        errors.push('Local backend baseUrl must not contain query parameters or hash fragments.');
      } else {
        normalizedBaseUrl = parsed.origin;
      }
    } catch {
      errors.push(`Invalid local backend URL '${config.baseUrl}'.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    normalizedBaseUrl,
  };
}
