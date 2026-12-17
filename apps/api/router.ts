import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  getSandboxBaseUrl,
  verifyTargetOwnership,
  RemoteAttackKeySchema,
} from '../../packages/shared/index.ts';
import type { FaultlineLedger } from './ledger.ts';
import type { TelemetryHub } from './hub.ts';
import type { SandboxManager } from './sandboxManager.ts';
import type { FaultlineOrchestrator } from './orchestrator.ts';
import { signRemoteToken, verifyRemoteToken, checkRemoteTapRateLimit } from './remoteTokens.ts';

const StartRunBodySchema = z.object({
  targetUrl: z.string().optional(),
});

const AuditQueryBodySchema = z.object({
  database: z.enum(['ledger', 'sandbox']).default('ledger'),
  sql: z.string().min(1).max(2000),
});

export function createApiRouter(deps: {
  ledger: FaultlineLedger;
  hub: TelemetryHub;
  sandbox: SandboxManager;
  orchestrator: FaultlineOrchestrator;
}): Express {
  const router = express();
  router.use(express.json({ limit: '1mb' }));

  router.get('/api/health', async (_req: Request, res: Response) => {
    const sandboxHealthy = await deps.sandbox.isHealthy();
    res.json({
      ok: true,
      service: 'faultline-api',
      sandboxUrl: getSandboxBaseUrl(),
      sandboxHealthy,
      activeWorktree: deps.sandbox.getActiveWorktreePath(),
    });
  });

  router.post('/api/targets/verify', async (req: Request, res: Response) => {
    const targetUrl = String(req.body?.targetUrl || getSandboxBaseUrl()).trim();
    const expectedToken = req.body?.token ? String(req.body.token) : undefined;
    const result = await verifyTargetOwnership(targetUrl, expectedToken);
    res.json(result);
  });

  router.get('/api/runs', (_req: Request, res: Response) => {
    const runs = deps.ledger.listRuns(20);
    res.json({ runs });
  });

  router.post('/api/runs', async (req: Request, res: Response) => {
    try {
      const parsed = StartRunBodySchema.parse(req.body || {});
      const run = await deps.orchestrator.startRun(parsed.targetUrl);
      res.status(201).json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start run';
      res.status(400).json({ error: msg });
    }
  });

  router.get('/api/runs/:id', (req: Request, res: Response) => {
    const detail = deps.ledger.getRunDetail(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json(detail);
  });

  router.get('/api/runs/:id/stream', (req: Request, res: Response) => {
    const afterSeqHeader = req.header('last-event-id');
    const afterSeqQuery = req.query.afterSeq;
    const afterSeq = Number(afterSeqQuery ?? afterSeqHeader ?? 0) || 0;
    deps.hub.subscribeSse(req.params.id, afterSeq, res);
  });

  router.post('/api/runs/:id/findings/:findingId/propose-fix', async (req: Request, res: Response) => {
    try {
      const finding = await deps.orchestrator.proposeFix(req.params.id, req.params.findingId);
      res.json({ finding });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Patch generation failed';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/api/runs/:id/findings/:findingId/approve-fix', async (req: Request, res: Response) => {
    try {
      const finding = await deps.orchestrator.approveAndReattack(req.params.id, req.params.findingId);
      res.json({ finding });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Patch application failed';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/api/runs/:id/findings/:findingId/reverify', async (req: Request, res: Response) => {
    try {
      const finding = await deps.orchestrator.reverifyFinding(req.params.id, req.params.findingId);
      res.json({ finding });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Re-verification failed';
      res.status(400).json({ error: msg });
    }
  });

  // Audit Drawer: read-only SELECT only, 100-row limit, secrets redacted
  router.post('/api/audit/query', (req: Request, res: Response) => {
    try {
      const parsed = AuditQueryBodySchema.parse(req.body || {});
      const dbPath = parsed.database === 'sandbox' ? deps.sandbox.getDbPath() : deps.ledger.dbPath;
      const result = deps.ledger.executeAuditSelect(dbPath, parsed.sql);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Query rejected';
      res.status(400).json({ error: msg });
    }
  });

  // Demo reset button: restarts unpatched NovaMart from repo root & resets seeded DB
  router.post('/api/demo/reset', async (_req: Request, res: Response) => {
    try {
      await deps.sandbox.resetToUnpatchedClean();
      res.json({ ok: true, activeWorktree: null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sandbox reset failed';
      res.status(500).json({ error: msg });
    }
  });

  // Phone Remote token creation & execution
  router.post('/api/runs/:id/remote-token', (req: Request, res: Response) => {
    const detail = deps.ledger.getRunDetail(req.params.id);
    if (!detail) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    const { token, expiresAt } = signRemoteToken(req.params.id, 1800);
    const origin = process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
      ? process.env.APP_URL.replace(/\/$/, '')
      : `${req.protocol}://${req.get('host')}`;
    const remoteUrl = `${origin}/remote/${req.params.id}?token=${encodeURIComponent(token)}`;
    res.json({ token, expiresAt, remoteUrl });
  });

  router.get('/api/remote/:runId/verify', (req: Request, res: Response) => {
    const token = String(req.query.token || '');
    const check = verifyRemoteToken(token, req.params.runId);
    if (!check.valid) {
      res.status(401).json({ valid: false, reason: check.reason });
      return;
    }
    const detail = deps.ledger.getRunDetail(req.params.runId);
    if (!detail) {
      res.status(404).json({ valid: false, reason: 'Run not found.' });
      return;
    }
    res.json({
      valid: true,
      runId: req.params.runId,
      expiresAt: new Date(check.payload!.exp * 1000).toISOString(),
      targetUrl: detail.run.targetUrl,
    });
  });

  router.post('/api/remote/:runId/attack', async (req: Request, res: Response) => {
    const token = String(req.body?.token || req.header('x-faultline-remote-token') || '');
    const check = verifyRemoteToken(token, req.params.runId);
    if (!check.valid || !check.payload) {
      res.status(401).json({ error: check.reason || 'Unauthorized remote token.' });
      return;
    }
    const parsedAttack = RemoteAttackKeySchema.safeParse(req.body?.vulnId);
    if (!parsedAttack.success) {
      res.status(400).json({ error: 'Only fixed sandbox attacks VULN-01, VULN-02, or VULN-03 are permitted.' });
      return;
    }
    const rate = checkRemoteTapRateLimit(check.payload.jti, parsedAttack.data);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Cooldown active. Wait ${Math.ceil(rate.retryAfterMs / 1000)}s before next tap.`,
        retryAfterMs: rate.retryAfterMs,
      });
      return;
    }

    try {
      const outcome = await deps.orchestrator.triggerRemoteAttack(req.params.runId, parsedAttack.data);
      res.json(outcome);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Remote attack failed';
      res.status(500).json({ error: msg });
    }
  });

  return router;
}
