const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-faultline-remote-token',
  'proxy-authorization',
]);

const SENSITIVE_FIELD_KEYS = new Set([
  'apikey',
  'api_key',
  'api_token',
  'gemini_api_key',
  'token',
  'secret',
  'password',
  'cookie',
  'authorization',
  'auth_token',
  'session',
  'session_id',
  'faultline_remote_secret',
]);

export function redactString(input: string): string {
  let out = input;
  // Redact common API keys / Bearer tokens / JWTs
  out = out.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]');
  out = out.replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]');
  out = out.replace(/nm_tok_[0-9A-Za-z\-_]+/g, '[REDACTED_TOKEN]');
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]');
  out = out.replace(/(cookie|set-cookie|authorization|x-api-key)\s*[:=]\s*[^\s;,\n]+/gi, '$1: [REDACTED]');
  out = out.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]');

  const envSecret = process.env.GEMINI_API_KEY;
  if (envSecret && envSecret.length > 6 && out.includes(envSecret)) {
    out = out.split(envSecret).join('[REDACTED_GEMINI_KEY]');
  }
  const remoteSecret = process.env.FAULTLINE_REMOTE_SECRET;
  if (remoteSecret && remoteSecret.length > 6 && out.includes(remoteSecret)) {
    out = out.split(remoteSecret).join('[REDACTED_SECRET]');
  }
  return out;
}

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) {
      clean[k] = '[REDACTED]';
    } else {
      clean[k] = redactString(v);
    }
  }
  return clean;
}

export function redactUnknown(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map(redactUnknown);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknown(v);
      }
    }
    return out;
  }
  return value;
}
