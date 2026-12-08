export type JsonSchemaPrimitive = 'string' | 'number' | 'boolean';

export interface ToolPropertySchema {
  type: JsonSchemaPrimitive;
  description: string;
  enum?: readonly string[];
  maxLength?: number;
}

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolPropertySchema>;
  required?: readonly string[];
  additionalProperties: false;
}

export interface ProviderToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ToolTurnMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: NormalizedToolCall[] }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string };

export interface ToolCompletionResult {
  success: boolean;
  content: string;
  toolCalls: NormalizedToolCall[];
  statusCode?: number;
  isQuotaError?: boolean;
  isTemporaryServerError?: boolean;
  isAuthError?: boolean;
  rawError?: string;
  subsystems?: string[];
}

export interface ValidationOutcome {
  valid: boolean;
  sanitized?: Record<string, unknown>;
  error?: string;
}

const DEFAULT_MAX_STRING_LEN = 2048;

/**
 * Strictly validates model-proposed tool arguments against a closed JSON schema.
 * Rejects unknown keys (additionalProperties: false), missing required fields, and type mismatches.
 */
export function validateToolArguments(
  schema: ToolParameterSchema,
  rawArgs: unknown
): ValidationOutcome {
  if (rawArgs === undefined || rawArgs === null) {
    if (!schema.required || schema.required.length === 0) {
      return { valid: true, sanitized: {} };
    }
    return {
      valid: false,
      error: `Missing required tool argument(s): ${schema.required.join(', ')}.`,
    };
  }

  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { valid: false, error: 'Tool arguments must be a JSON object.' };
  }

  const input = rawArgs as Record<string, unknown>;
  const allowedKeys = new Set(Object.keys(schema.properties));

  if (schema.additionalProperties === false) {
    for (const key of Object.keys(input)) {
      if (!allowedKeys.has(key)) {
        return { valid: false, error: `Unexpected tool argument '${key}'.` };
      }
    }
  }

  for (const reqKey of schema.required ?? []) {
    if (input[reqKey] === undefined || input[reqKey] === null) {
      return { valid: false, error: `Missing required tool argument '${reqKey}'.` };
    }
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    const val = input[key];
    if (val === undefined) continue;

    if (prop.type === 'string') {
      if (typeof val !== 'string') {
        return { valid: false, error: `Argument '${key}' must be a string.` };
      }
      const maxLen = prop.maxLength ?? DEFAULT_MAX_STRING_LEN;
      if (val.length > maxLen) {
        return { valid: false, error: `Argument '${key}' exceeds ${maxLen} characters.` };
      }
      if (prop.enum && !prop.enum.includes(val)) {
        return {
          valid: false,
          error: `Argument '${key}' must be one of: ${prop.enum.join(', ')}.`,
        };
      }
      sanitized[key] = val;
    } else if (prop.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { valid: false, error: `Argument '${key}' must be a finite number.` };
      }
      sanitized[key] = val;
    } else if (prop.type === 'boolean') {
      if (typeof val !== 'boolean') {
        return { valid: false, error: `Argument '${key}' must be a boolean.` };
      }
      sanitized[key] = val;
    }
  }

  return { valid: true, sanitized };
}
