import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isPrivateOrReservedHost,
  verifyTargetOwnership,
  getSandboxBaseUrl,
} from '../packages/shared/safety.ts';
import { redactHeaders, redactString, redactUnknown } from '../packages/shared/redact.ts';
import { FaultlineLedger } from '../apps/api/ledger.ts';
import { signRemoteToken, verifyRemoteToken, checkRemoteTapRateLimit } from '../apps/api/remoteTokens.ts';

describe('Safe Targeting, Redaction, Audit SQL, and Remote Tokens', () => {
  it('blocks private and metadata network addresses while pre-authorizing the bundled sandbox', async () => {
    expect(isPrivateOrReservedHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedHost('172.16.4.10')).toBe(true);
    expect(isPrivateOrReservedHost('192.168.1.20')).toBe(true);
    expect(isPrivateOrReservedHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedHost('example.com')).toBe(false);

    const sandboxCheck = await verifyTargetOwnership(getSandboxBaseUrl());
    expect(sandboxCheck.authorized).toBe(true);
    expect(sandboxCheck.isSandbox).toBe(true);

    const privateCheck = await verifyTargetOwnership('http://169.254.169.254/latest/meta-data');
    expect(privateCheck.authorized).toBe(false);
    expect(privateCheck.method).toBe('rejected');
  });

  it('redacts API keys, cookies, Bearer tokens, and secret columns', () => {
    const cleanStr = redactString('Authorization: Bearer secret_abc_12345 AIzaSyDTestKey123456789012345');
    expect(cleanStr).not.toContain('secret_abc_12345');
    expect(cleanStr).not.toContain('AIzaSyDTestKey123456789012345');

    const cleanHeaders = redactHeaders({
      Cookie: 'session=xyz',
      Authorization: 'Bearer mytoken',
      'Content-Type': 'application/json',
    });
    expect(cleanHeaders.Cookie).toBe('[REDACTED]');
    expect(cleanHeaders.Authorization).toBe('[REDACTED]');
    expect(cleanHeaders['Content-Type']).toBe('application/json');

    const cleanObj = redactUnknown({ id: 'u1', api_token: 'nm_tok_secret_99' }) as Record<string, unknown>;
    expect(cleanObj.api_token).toBe('[REDACTED]');
  });

  it('enforces SELECT-only read-only SQLite audit queries and rejects mutations', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-ledger-'));
    const ledger = new FaultlineLedger(path.join(tmpDir, 'ledger.db'));
    ledger.createRun({
      id: 'run-test-1',
      targetUrl: 'http://127.0.0.1:3001',
      isSandbox: true,
      ownershipVerified: true,
      ownershipMethod: 'sandbox',
      status: 'completed',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      totalDurationMs: 120,
      avgLatencyMs: 12,
      errorMessage: null,
    });

    const ok = ledger.executeAuditSelect(ledger.dbPath, 'SELECT id, target_url, status FROM runs');
    expect(ok.rows.length).toBe(1);
    expect(ok.rows[0].id).toBe('run-test-1');

    expect(() => ledger.executeAuditSelect(ledger.dbPath, 'DELETE FROM runs')).toThrow();
    expect(() => ledger.executeAuditSelect(ledger.dbPath, 'SELECT * FROM runs; DROP TABLE runs')).toThrow();

    ledger.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('signs and verifies expiring phone remote tokens and enforces tap cooldown', () => {
    const { token } = signRemoteToken('run-abc', 60);
    const valid = verifyRemoteToken(token, 'run-abc');
    expect(valid.valid).toBe(true);

    const wrongRun = verifyRemoteToken(token, 'run-other');
    expect(wrongRun.valid).toBe(false);

    const firstTap = checkRemoteTapRateLimit(valid.payload!.jti, 'VULN-01');
    expect(firstTap.allowed).toBe(true);

    const secondImmediateTap = checkRemoteTapRateLimit(valid.payload!.jti, 'VULN-01');
    expect(secondImmediateTap.allowed).toBe(false);
    expect(secondImmediateTap.retryAfterMs).toBeGreaterThan(0);
  });
});
