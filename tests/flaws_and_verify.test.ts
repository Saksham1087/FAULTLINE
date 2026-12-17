import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { openNovaMartDb, resetNovaMartDb } from '../apps/target-sandbox/db.ts';
import { registerNovaMartRoutes } from '../apps/target-sandbox/routes.ts';
import { runRaceBreaker } from '../packages/agents/raceBreaker.ts';
import { runAuthAuditor } from '../packages/agents/authAuditor.ts';
import { runVerifier } from '../packages/agents/verifier.ts';

describe('NovaMart Flaws & 2-of-2 Verification Integration', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let prevSandboxPort: string | undefined;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-novamart-'));
    const { db } = openNovaMartDb(path.join(tmpDir, 'novamart.db'));
    resetNovaMartDb(db);

    const app = express();
    app.use(express.json());
    registerNovaMartRoutes(app, db);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    prevSandboxPort = process.env.SANDBOX_PORT;
    process.env.SANDBOX_PORT = String(addr.port);
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (prevSandboxPort === undefined) {
      delete process.env.SANDBOX_PORT;
    } else {
      process.env.SANDBOX_PORT = prevSandboxPort;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reproduces VULN-01 coupon race condition 2 out of 2 times from clean snapshots', async () => {
    const verify = await runVerifier({
      runId: 'test-run-v1',
      invariantId: 'inv-v1',
      targetUrl: baseUrl,
      vulnId: 'VULN-01',
      executeAttack: (cb) => runRaceBreaker('test-run-v1', 'inv-v1', baseUrl, cb),
    });

    expect(verify.attempts).toBe(2);
    expect(verify.successes).toBe(2);
    expect(verify.confirmedTwoOfTwo).toBe(true);
    expect(verify.reproScript).toContain('/api/coupons/redeem');
    expect(fs.existsSync(path.join(verify.evidenceDir, 'repro_vuln-01.test.ts'))).toBe(true);
  });

  it('reproduces VULN-02 IDOR read and cancel 2 out of 2 times', async () => {
    const verify = await runVerifier({
      runId: 'test-run-v2',
      invariantId: 'inv-v2',
      targetUrl: baseUrl,
      vulnId: 'VULN-02',
      executeAttack: (cb) => runAuthAuditor('test-run-v2', 'inv-v2', baseUrl, cb),
    });

    expect(verify.attempts).toBe(2);
    expect(verify.successes).toBe(2);
    expect(verify.confirmedTwoOfTwo).toBe(true);
    expect(verify.firstRun.dbDiff[0]?.after?.status).toBe('cancelled');
  });

  it('allows legitimate owner order access in NovaMart', async () => {
    await fetch(`${baseUrl}/api/reset`, { method: 'POST' });
    const res = await fetch(`${baseUrl}/api/orders/ord-alice-101`, {
      headers: { 'x-user-id': 'user-alice' },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { order: { id: string; user_id: string } };
    expect(data.order.id).toBe('ord-alice-101');
    expect(data.order.user_id).toBe('user-alice');
  });

  it('returns HTTP 503 from NovaMart support chat when GEMINI_API_KEY is unset (no fallback)', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await fetch(`${baseUrl}/api/support/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': 'user-alice' },
        body: JSON.stringify({ message: 'Check my order ord-alice-101' }),
      });
      expect(res.status).toBe(503);
      const data = (await res.json()) as { error?: string };
      expect(data.error).toContain('GEMINI_API_KEY');
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
