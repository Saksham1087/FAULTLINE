import crypto from 'node:crypto';
import type { RemoteAttackKey } from '../../packages/shared/index.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSecret(): string {
  return process.env.FAULTLINE_REMOTE_SECRET && process.env.FAULTLINE_REMOTE_SECRET.length >= 16
    ? process.env.FAULTLINE_REMOTE_SECRET
    : EPHEMERAL_SECRET;
}

export interface RemoteTokenPayload {
  runId: string;
  exp: number;
  jti: string;
}

export function signRemoteToken(runId: string, ttlSeconds = 1800): { token: string; expiresAt: string } {
  const payload: RemoteTokenPayload = {
    runId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    jti: crypto.randomUUID().slice(0, 12),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyRemoteToken(token: string, expectedRunId: string): { valid: boolean; reason?: string; payload?: RemoteTokenPayload } {
  if (!token || !token.includes('.')) {
    return { valid: false, reason: 'Missing or malformed remote token.' };
  }
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) {
    return { valid: false, reason: 'Malformed token signature.' };
  }
  const expectedSig = crypto.createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid token signature.' };
  }
  let payload: RemoteTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as RemoteTokenPayload;
  } catch {
    return { valid: false, reason: 'Corrupt token payload.' };
  }
  if (payload.runId !== expectedRunId) {
    return { valid: false, reason: 'Token does not match this run ID.' };
  }
  if (Math.floor(Date.now() / 1000) > payload.exp) {
    return { valid: false, reason: 'Remote token has expired.' };
  }
  return { valid: true, payload };
}

const tapCooldowns = new Map<string, number>();
const COOLDOWN_MS = 3000;

export function checkRemoteTapRateLimit(tokenJti: string, _attack: RemoteAttackKey): { allowed: boolean; retryAfterMs: number } {
  const now = Date.now();
  const lastTap = tapCooldowns.get(tokenJti) ?? 0;
  const elapsed = now - lastTap;
  if (elapsed < COOLDOWN_MS) {
    return { allowed: false, retryAfterMs: COOLDOWN_MS - elapsed };
  }
  tapCooldowns.set(tokenJti, now);
  return { allowed: true, retryAfterMs: 0 };
}
