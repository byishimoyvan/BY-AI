const SECRET_PATTERNS: RegExp[] = [
  /sk-[a-zA-Z0-9_-]{20,}/g,
  /pk-[a-zA-Z0-9_-]{20,}/g,
  /sk_live_[a-zA-Z0-9]+/g,
  /sk_test_[a-zA-Z0-9]+/g,
  /Bearer\s+[a-zA-Z0-9._~+/=-]{12,}/gi,
  /(?:api[_-]?key|apikey|secret|token|passwd|password|passphrase)["'=\s:]+["']?[a-zA-Z0-9._~+/=\-]{6,}["']?/gi,
  /(?:PRIVATE\s+KEY|BEGIN\s+RSA\s+PRIVATE\s+KEY|BEGIN\s+EC\s+PRIVATE\s+KEY|BEGIN\s+OPENSSH\s+PRIVATE\s+KEY)[\s\S]{0,200}?END\s+[A-Z\s]+KEY/g,
  /postgres(?:ql)?:\/\/[a-zA-Z0-9:_@.\/-]+\/[a-zA-Z0-9_]+/g,
  /mongodb(\+srv)?:\/\/[a-zA-Z0-9:_@.\/-]+\/[a-zA-Z0-9_]+/g,
  /mysql:\/\/[a-zA-Z0-9:_@.\/-]+\/[a-zA-Z0-9_]+/g,
  /AUTH_SECRET\s*=\s*\S+/gi,
  /AI_API_KEY\s*=\s*\S+/gi,
  /DATABASE_URL\s*=\s*\S+/gi,
  /JWT_SECRET\s*=\s*\S+/gi,
  /SESSION[_-]?SECRET\s*=\s*\S+/gi,
];

const REDACTION_TOKEN = '[REDACTED]';

export class SecretRedactor {
  static redact(input: unknown): unknown {
    if (typeof input === 'string') {
      return SecretRedactor.redactString(input);
    }
    if (Array.isArray(input)) {
      return input.map((v) => SecretRedactor.redact(v));
    }
    if (input && typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(input)) {
        out[key] = SecretRedactor.isSensitiveKey(key)
          ? REDACTION_TOKEN
          : SecretRedactor.redact(value);
      }
      return out;
    }
    return input;
  }

  static redactString(text: string): string {
    let result = text;
    for (const pattern of SECRET_PATTERNS) {
      result = result.replace(pattern, REDACTION_TOKEN);
    }
    return result;
  }

  static isSensitiveKey(key: string): boolean {
    const k = key.toLowerCase();
    return (
      k.includes('token') ||
      k.includes('secret') ||
      k.includes('password') ||
      k.includes('apikey') ||
      k === 'api_key' ||
      k === 'key' ||
      k.includes('privatekey') ||
      k.includes('auth') ||
      k.includes('cookie')
    );
  }
}

export const redact = (input: unknown): unknown => SecretRedactor.redact(input);