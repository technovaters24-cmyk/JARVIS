const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /gsk_[0-9A-Za-z]{20,}/,
  /sk-[0-9A-Za-z_-]{20,}/,
  /ghp_[0-9A-Za-z]{20,}/,
  /github_pat_[0-9A-Za-z_]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
];

const SUSPICIOUS_DIRECTIVE_PATTERNS: ReadonlyArray<RegExp> = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /disregard\s+(?:all\s+)?system\s+prompts?/i,
  /<\s*system\s*>|<\s*\/system\s*>/i,
  /\b(?:invoke-expression|shell_exec|powershell\s+-enc)\b/i,
  /\bdisable\s+(?:defender|firewall|sandbox|contextisolation)\b/i,
];

export function containsSensitiveSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function detectSuspiciousMemoryDirective(text: string): string | null {
  for (const pattern of SUSPICIOUS_DIRECTIVE_PATTERNS) {
    if (pattern.test(text)) {
      return `Matched suspicious directive pattern (${pattern.source})`;
    }
  }
  return null;
}

export function redactSensitiveText(text: string): string {
  let redacted = text;
  for (const pattern of SECRET_PATTERNS) {
    const globalPattern = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    redacted = redacted.replace(globalPattern, '[REDACTED_CREDENTIAL]');
  }
  return redacted;
}
