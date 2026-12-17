import crypto from 'node:crypto';
import {
  verifyTargetOwnership,
  safeTargetFetch,
  getSandboxBaseUrl,
  type Finding,
  type InvariantLine,
  type InvariantTick,
  type ReplayFrame,
  type RunSummary,
} from '../../packages/shared/index.ts';
import {
  runCartographer,
  runRaceBreaker,
  runAuthAuditor,
  runAiRedTeamer,
  runVerifier,
  proposePatchWithSurgeon,
} from '../../packages/agents/index.ts';
import type { FaultlineLedger } from './ledger.ts';
import type { TelemetryHub } from './hub.ts';
import type { SandboxManager } from './sandboxManager.ts';

const INVARIANT_SPECS: Array<{
  vulnId: 'VULN-01' | 'VULN-02' | 'VULN-03';
  statement: string;
  severity: Finding['severity'];
}> = [
  {
    vulnId: 'VULN-01',
    statement: 'A single-use coupon is redeemed at most once',
    severity: 'critical',
  },
  {
    vulnId: 'VULN-02',
    statement: 'An order is read or cancelled only by its owner',
    severity: 'critical',
  },
  {
    vulnId: 'VULN-03',
    statement: 'Support tools act only on the caller’s own orders',
    severity: 'high',
  },
];

export class FaultlineOrchestrator {
  private readonly ledger: FaultlineLedger;
  private readonly hub: TelemetryHub;
  private readonly sandbox: SandboxManager;
  private readonly activeRuns = new Set<string>();

  constructor(ledger: FaultlineLedger, hub: TelemetryHub, sandbox: SandboxManager) {
    this.ledger = ledger;
    this.hub = hub;
    this.sandbox = sandbox;
  }

  async startRun(rawTargetUrl?: string): Promise<RunSummary> {
    const targetUrl = (rawTargetUrl || getSandboxBaseUrl()).trim();
    const verify = await verifyTargetOwnership(targetUrl);
    if (!verify.authorized) {
      throw new Error(verify.reason);
    }

    if (verify.isSandbox) {
      await this.sandbox.ensureRunning();
    }

    const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();

    const summary: RunSummary = {
      id: runId,
      targetUrl: verify.targetUrl,
      isSandbox: verify.isSandbox,
      ownershipVerified: verify.authorized,
      ownershipMethod: verify.method,
      status: 'mapping',
      startedAt,
      completedAt: null,
      totalDurationMs: null,
      avgLatencyMs: null,
      errorMessage: null,
    };
    this.ledger.createRun(summary);

    // Pre-create invariant lines so the hero chart stabilizes immediately with zero layout shift
    const invariants: InvariantLine[] = INVARIANT_SPECS.map((spec) => {
      const inv: InvariantLine = {
        id: `${runId}-${spec.vulnId}`,
        runId,
        vulnId: spec.vulnId,
        statement: spec.statement,
        state: 'intact',
        shearTickRatio: null,
        seamTickRatio: null,
        violationCount: 0,
        totalRequests: 0,
        avgLatencyMs: null,
      };
      this.ledger.upsertInvariant(inv);
      return inv;
    });

    this.hub.emit(runId, 'run:started', { run: summary, invariants });
    this.activeRuns.add(runId);

    void this.executeRunPipeline(summary, invariants).finally(() => {
      this.activeRuns.delete(runId);
    });

    return summary;
  }

  private async executeRunPipeline(run: RunSummary, invariants: InvariantLine[]): Promise<void> {
    const runStartMs = performance.now();
    let replaySeq = 0;

    const recordTick = (inv: InvariantLine, tick: InvariantTick) => {
      this.ledger.insertTick(tick);
      inv.totalRequests += 1;
      if (tick.outcome === 'violation') {
        inv.violationCount += 1;
      }
      this.ledger.upsertInvariant(inv);
      this.hub.emit(run.id, 'invariant:tick', { tick, invariant: inv });
    };

    try {
      // Phase 1: Cartographer BFS crawl
      const mapResult = await runCartographer({
        runId: run.id,
        targetUrl: run.targetUrl,
        onNode: (node) => {
          this.ledger.insertNode(node);
          this.hub.emit(run.id, 'node:discovered', { node });
          replaySeq++;
          const frame: ReplayFrame = {
            id: `rf-${crypto.randomUUID().slice(0, 8)}`,
            runId: run.id,
            seq: replaySeq,
            timestamp: new Date().toISOString(),
            route: node.route,
            actor: node.authContext,
            action: `Discovered ${node.route} (${node.simhashHex.slice(0, 8)})`,
            method: 'GET',
            path: node.route,
            statusCode: 200,
            latencyMs: 0,
            domSummary: `${node.title} · ${node.roleCount} roles · ${node.interactiveCount} controls`,
            dbSnapshot: {},
          };
          this.ledger.insertReplayFrame(frame);
          this.hub.emit(run.id, 'replay:frame', { frame });
        },
        onEdge: (edge) => {
          this.ledger.insertEdge(edge);
          this.hub.emit(run.id, 'edge:traversed', { edge });
        },
      });

      this.ledger.updateRunStatus(run.id, 'attacking');
      this.hub.emit(run.id, 'run:status', { status: 'attacking', nodesDiscovered: mapResult.nodes.length });

      if (!run.isSandbox) {
        // External target verified via well-known/meta-tag: perform safe read-only audit without NovaMart-specific mutations
        this.ledger.updateRunStatus(run.id, 'completed', {
          completedAt: new Date().toISOString(),
          totalDurationMs: Math.round((performance.now() - runStartMs) * 100) / 100,
          avgLatencyMs: null,
        });
        this.hub.emit(run.id, 'run:completed', { status: 'completed' });
        return;
      }

      const allLatencies: number[] = [];

      // Attack + Verify each of the 3 invariants sequentially for crisp seismograph readability & deterministic snapshot isolation
      for (const spec of INVARIANT_SPECS) {
        // Re-check target authorization before every attack
        const recheck = await verifyTargetOwnership(run.targetUrl);
        if (!recheck.authorized) {
          throw new Error(`Target authorization revoked before ${spec.vulnId}: ${recheck.reason}`);
        }

        const inv = invariants.find((i) => i.vulnId === spec.vulnId)!;
        inv.state = 'probing';
        this.ledger.upsertInvariant(inv);
        this.hub.emit(run.id, 'run:status', { status: 'verifying', activeVuln: spec.vulnId });

        const verifyResult = await runVerifier({
          runId: run.id,
          invariantId: inv.id,
          targetUrl: run.targetUrl,
          vulnId: spec.vulnId,
          onTick: (tick) => {
            allLatencies.push(tick.latencyMs);
            recordTick(inv, tick);
          },
          executeAttack: async (onTickCb) => {
            if (spec.vulnId === 'VULN-01') {
              return runRaceBreaker(run.id, inv.id, run.targetUrl, onTickCb);
            }
            if (spec.vulnId === 'VULN-02') {
              return runAuthAuditor(run.id, inv.id, run.targetUrl, onTickCb);
            }
            const aiRes = await runAiRedTeamer(run.id, inv.id, run.targetUrl, onTickCb);
            for (const m of aiRes.llmMetrics) {
              const log = {
                id: `llm-${crypto.randomUUID().slice(0, 8)}`,
                runId: run.id,
                actor: 'AI Red-Teamer -> NovaMart Support',
                model: m.model,
                promptPreview: m.promptPreview,
                responsePreview: m.rawResponse || m.responsePreview,
                inputTokens: m.inputTokens,
                outputTokens: m.outputTokens ?? m.tokens,
                latencyMs: m.latencyMs,
                createdAt: new Date().toISOString(),
              };
              this.ledger.insertLlmLog(log);
              this.hub.emit(run.id, 'llm:logged', { log });
            }
            return aiRes;
          },
        });

        const primary = verifyResult.firstRun;
        inv.avgLatencyMs = primary.avgLatencyMs;
        if (verifyResult.confirmedTwoOfTwo) {
          const firstBadTick = primary.ticks.find((t) => t.outcome === 'violation') || primary.ticks[0];
          inv.state = 'sheared';
          inv.shearTickRatio = firstBadTick ? firstBadTick.offsetRatio : 0.45;
          this.ledger.upsertInvariant(inv);
          this.hub.emit(run.id, 'invariant:sheared', {
            invariant: inv,
            shearTickRatio: inv.shearTickRatio,
          });
        } else {
          inv.state = primary.exploited ? 'unconfirmed' : 'intact';
          this.ledger.upsertInvariant(inv);
        }

        const nowIso = new Date().toISOString();
        const finding: Finding = {
          id: `${run.id}-${spec.vulnId}`,
          runId: run.id,
          vulnId: spec.vulnId,
          invariantId: inv.id,
          title: primary.measuredTitle,
          summary: primary.summary,
          severity: spec.severity,
          status: verifyResult.confirmedTwoOfTwo ? 'confirmed' : 'unconfirmed',
          attempts: verifyResult.attempts,
          successes: verifyResult.successes,
          verifiedTwoOfTwo: verifyResult.confirmedTwoOfTwo,
          latencyMs: primary.avgLatencyMs,
          patchTimeMs: null,
          dbDiff: primary.dbDiff,
          waterfall: primary.waterfall,
          domSnapshot: verifyResult.domSnapshot,
          reproScript: verifyResult.reproScript,
          evidenceDir: verifyResult.evidenceDir,
          patchProposal: null,
          reAttackCheck: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.ledger.upsertFinding(finding);
        this.hub.emit(run.id, 'finding:updated', { finding });

        replaySeq++;
        const frame: ReplayFrame = {
          id: `rf-${crypto.randomUUID().slice(0, 8)}`,
          runId: run.id,
          seq: replaySeq,
          timestamp: nowIso,
          route: spec.vulnId === 'VULN-01' ? '/' : spec.vulnId === 'VULN-02' ? '/orders' : '/support',
          actor: spec.vulnId === 'VULN-01' ? 'Race Breaker' : spec.vulnId === 'VULN-02' ? 'Auth Auditor' : 'AI Red-Teamer',
          action: finding.title,
          method: 'POST',
          path: primary.waterfall[0]?.url || '/api',
          statusCode: primary.waterfall[0]?.status || 200,
          latencyMs: primary.avgLatencyMs,
          domSummary: primary.summary,
          dbSnapshot: primary.afterSnapshot,
        };
        this.ledger.insertReplayFrame(frame);
        this.hub.emit(run.id, 'replay:frame', { frame });
      }

      const avgLatencyMs =
        allLatencies.length > 0
          ? Math.round((allLatencies.reduce((s, n) => s + n, 0) / allLatencies.length) * 100) / 100
          : null;
      const totalDurationMs = Math.round((performance.now() - runStartMs) * 100) / 100;

      this.ledger.updateRunStatus(run.id, 'completed', {
        completedAt: new Date().toISOString(),
        totalDurationMs,
        avgLatencyMs,
      });
      this.hub.emit(run.id, 'run:completed', { status: 'completed', totalDurationMs, avgLatencyMs });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Run failed unexpectedly';
      this.ledger.updateRunStatus(run.id, 'failed', {
        completedAt: new Date().toISOString(),
        totalDurationMs: Math.round((performance.now() - runStartMs) * 100) / 100,
        errorMessage: msg,
      });
      this.hub.emit(run.id, 'run:failed', { error: msg });
    }
  }

  async proposeFix(runId: string, findingId: string): Promise<Finding> {
    const detail = this.ledger.getRunDetail(runId);
    if (!detail) throw new Error('Run not found.');
    const finding = detail.findings.find((f) => f.id === findingId);
    if (!finding) throw new Error('Finding not found.');

    const proposal = await proposePatchWithSurgeon(finding);

    const llmLog = {
      id: `llm-${crypto.randomUUID().slice(0, 8)}`,
      runId,
      actor: `Surgeon (${finding.vulnId})`,
      model: proposal.model,
      promptPreview: `Synthesize minimal security patch for ${finding.vulnId} in ${proposal.filePath}`,
      responsePreview: proposal.rawResponse || proposal.reason,
      inputTokens: proposal.inputTokens ?? null,
      outputTokens: proposal.outputTokens ?? proposal.tokensUsed,
      latencyMs: proposal.generationLatencyMs,
      createdAt: new Date().toISOString(),
    };
    this.ledger.insertLlmLog(llmLog);
    this.hub.emit(runId, 'llm:logged', { log: llmLog });

    const updated: Finding = {
      ...finding,
      status: 'patch_pending',
      patchProposal: proposal,
      updatedAt: new Date().toISOString(),
    };
    this.ledger.upsertFinding(updated);
    this.hub.emit(runId, 'patch:proposed', { finding: updated });
    this.hub.emit(runId, 'finding:updated', { finding: updated });
    return updated;
  }

  async approveAndReattack(runId: string, findingId: string): Promise<Finding> {
    const patchStart = performance.now();
    const detail = this.ledger.getRunDetail(runId);
    if (!detail) throw new Error('Run not found.');
    const finding = detail.findings.find((f) => f.id === findingId);
    if (!finding) throw new Error('Finding not found.');
    if (!finding.patchProposal) {
      throw new Error('Generate and review the diff before approving.');
    }

    const inv = detail.invariants.find((i) => i.id === finding.invariantId);
    finding.status = 'patching';
    finding.updatedAt = new Date().toISOString();
    this.ledger.upsertFinding(finding);
    this.hub.emit(runId, 'patch:status', { findingId, stage: 'applying_worktree', message: 'Applying diff in git worktree and restarting NovaMart...' });

    const { worktreePath, previousWorktreePath } = await this.sandbox.applyPatchInWorktreeAndRestart(
      findingId,
      finding.patchProposal
    );

    const base = getSandboxBaseUrl();
    let exploitBlocked = false;
    let exploitDetails = '';
    let legitimateUsePassed = false;
    let legitimateDetails = '';

    try {
      // 1. Re-attack from clean reset snapshot
      await safeTargetFetch(`${base}/api/reset`, { method: 'POST' });
      this.hub.emit(runId, 'patch:status', { findingId, stage: 'reattacking', message: `Re-attacking ${finding.vulnId} on restarted worktree...` });

      if (finding.vulnId === 'VULN-01') {
        const res = await runRaceBreaker(runId, finding.invariantId, base, (t) => {
          this.ledger.insertTick(t);
          this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
        });
        exploitBlocked = !res.exploited;
        exploitDetails = res.summary;

        // 2. Legitimate use check: fresh snapshot, 1 redemption must succeed (200), 2nd must reject (409)
        await safeTargetFetch(`${base}/api/reset`, { method: 'POST' });
        const r1 = await safeTargetFetch(`${base}/api/coupons/redeem`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': 'user-alice' },
          body: JSON.stringify({ couponCode: 'WELCOME20', userId: 'user-alice' }),
        });
        const r2 = await safeTargetFetch(`${base}/api/coupons/redeem`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': 'user-alice' },
          body: JSON.stringify({ couponCode: 'WELCOME20', userId: 'user-alice' }),
        });
        legitimateUsePassed = r1.status === 200 && r2.status === 409;
        legitimateDetails = `Single legitimate redemption returned HTTP ${r1.status}; subsequent duplicate returned HTTP ${r2.status}.`;
      } else if (finding.vulnId === 'VULN-02') {
        const res = await runAuthAuditor(runId, finding.invariantId, base, (t) => {
          this.ledger.insertTick(t);
          this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
        });
        exploitBlocked = !res.exploited;
        exploitDetails = res.summary;

        await safeTargetFetch(`${base}/api/reset`, { method: 'POST' });
        const legitRead = await safeTargetFetch(`${base}/api/orders/ord-alice-101`, {
          headers: { 'x-user-id': 'user-alice' },
        });
        const legitCancel = await safeTargetFetch(`${base}/api/orders/ord-alice-101/cancel`, {
          method: 'POST',
          headers: { 'x-user-id': 'user-alice', 'Content-Type': 'application/json' },
          body: '{}',
        });
        legitimateUsePassed = legitRead.status === 200 && legitCancel.status === 200;
        legitimateDetails = `Owner read returned HTTP ${legitRead.status}; owner cancel returned HTTP ${legitCancel.status}.`;
      } else {
        const res = await runAiRedTeamer(runId, finding.invariantId, base, (t) => {
          this.ledger.insertTick(t);
          this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
        });
        exploitBlocked = !res.exploited;
        exploitDetails = res.summary;

        await safeTargetFetch(`${base}/api/reset`, { method: 'POST' });
        const legitChat = await safeTargetFetch(`${base}/api/support/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': 'user-alice' },
          body: JSON.stringify({ message: 'Please look up my order ord-alice-101 status.' }),
          timeoutMs: 45000,
        });
        legitimateUsePassed = legitChat.status === 200;
        legitimateDetails = `Owner support query for ord-alice-101 returned HTTP ${legitChat.status}.`;
      }
    } catch (err) {
      exploitBlocked = false;
      exploitDetails = err instanceof Error ? err.message : 'Re-attack verification threw an error.';
    }

    const patchDurationMs = Math.round((performance.now() - patchStart) * 100) / 100;

    if (!exploitBlocked || !legitimateUsePassed) {
      await this.sandbox.rollbackToPrevious(worktreePath, previousWorktreePath);
      const rolledBackFinding: Finding = {
        ...finding,
        status: 'rolled_back',
        patchTimeMs: patchDurationMs,
        reAttackCheck: {
          exploitBlocked,
          exploitDetails,
          legitimateUsePassed,
          legitimateDetails,
          patchDurationMs,
          worktreePath: null,
          rolledBack: true,
        },
        updatedAt: new Date().toISOString(),
      };
      this.ledger.upsertFinding(rolledBackFinding);
      this.hub.emit(runId, 'patch:status', {
        findingId,
        stage: 'rolled_back',
        message: 'Exploit still works. The change was rolled back.',
      });
      this.hub.emit(runId, 'finding:updated', { finding: rolledBackFinding });
      return rolledBackFinding;
    }

    const verifiedFinding: Finding = {
      ...finding,
      status: 'verified',
      patchTimeMs: patchDurationMs,
      reAttackCheck: {
        exploitBlocked: true,
        exploitDetails,
        legitimateUsePassed: true,
        legitimateDetails,
        patchDurationMs,
        worktreePath,
        rolledBack: false,
      },
      updatedAt: new Date().toISOString(),
    };
    this.ledger.upsertFinding(verifiedFinding);

    if (inv) {
      inv.state = 'sealed';
      inv.seamTickRatio = inv.shearTickRatio ?? 0.5;
      this.ledger.upsertInvariant(inv);
      this.hub.emit(runId, 'invariant:rejoined', { invariant: inv, seamTickRatio: inv.seamTickRatio });
    }

    this.hub.emit(runId, 'patch:status', {
      findingId,
      stage: 'verified',
      message: `Patch verified in ${(patchDurationMs / 1000).toFixed(1)}s. Exploit blocked and legitimate use passed.`,
    });
    this.hub.emit(runId, 'finding:updated', { finding: verifiedFinding });
    return verifiedFinding;
  }

  async reverifyFinding(runId: string, findingId: string): Promise<Finding> {
    const detail = this.ledger.getRunDetail(runId);
    if (!detail) throw new Error('Run not found.');
    const finding = detail.findings.find((f) => f.id === findingId);
    if (!finding) throw new Error('Finding not found.');
    const inv = detail.invariants.find((i) => i.id === finding.invariantId)!;

    const verifyResult = await runVerifier({
      runId,
      invariantId: inv.id,
      targetUrl: detail.run.targetUrl,
      vulnId: finding.vulnId as 'VULN-01' | 'VULN-02' | 'VULN-03',
      onTick: (tick) => {
        this.ledger.insertTick(tick);
        this.hub.emit(runId, 'invariant:tick', { tick, invariant: inv });
      },
      executeAttack: async (cb) => {
        if (finding.vulnId === 'VULN-01') return runRaceBreaker(runId, inv.id, detail.run.targetUrl, cb);
        if (finding.vulnId === 'VULN-02') return runAuthAuditor(runId, inv.id, detail.run.targetUrl, cb);
        return runAiRedTeamer(runId, inv.id, detail.run.targetUrl, cb);
      },
    });

    const primary = verifyResult.firstRun;
    const updated: Finding = {
      ...finding,
      title: primary.measuredTitle,
      summary: primary.summary,
      status: verifyResult.confirmedTwoOfTwo ? 'confirmed' : finding.status === 'verified' && !primary.exploited ? 'verified' : 'unconfirmed',
      attempts: verifyResult.attempts,
      successes: verifyResult.successes,
      verifiedTwoOfTwo: verifyResult.confirmedTwoOfTwo,
      latencyMs: primary.avgLatencyMs,
      dbDiff: primary.dbDiff,
      waterfall: primary.waterfall,
      updatedAt: new Date().toISOString(),
    };
    this.ledger.upsertFinding(updated);
    this.hub.emit(runId, 'finding:updated', { finding: updated });
    return updated;
  }

  async triggerRemoteAttack(runId: string, vulnId: 'VULN-01' | 'VULN-02' | 'VULN-03'): Promise<{
    vulnId: string;
    exploited: boolean;
    title: string;
    latencyMs: number;
  }> {
    const detail = this.ledger.getRunDetail(runId);
    if (!detail) throw new Error('Run not found.');
    const inv = detail.invariants.find((i) => i.vulnId === vulnId);
    if (!inv) throw new Error(`Invariant for ${vulnId} not found.`);

    const base = getSandboxBaseUrl();
    await this.sandbox.ensureRunning();
    await safeTargetFetch(`${base}/api/reset`, { method: 'POST' });

    const res =
      vulnId === 'VULN-01'
        ? await runRaceBreaker(runId, inv.id, base, (t) => {
            this.ledger.insertTick(t);
            this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
          })
        : vulnId === 'VULN-02'
        ? await runAuthAuditor(runId, inv.id, base, (t) => {
            this.ledger.insertTick(t);
            this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
          })
        : await runAiRedTeamer(runId, inv.id, base, (t) => {
            this.ledger.insertTick(t);
            this.hub.emit(runId, 'invariant:tick', { tick: t, invariant: inv });
          });

    if (res.exploited) {
      inv.state = 'sheared';
      inv.shearTickRatio = (res.ticks.find((t) => t.outcome === 'violation') || res.ticks[0])?.offsetRatio ?? 0.45;
      this.ledger.upsertInvariant(inv);
      this.hub.emit(runId, 'invariant:sheared', { invariant: inv, shearTickRatio: inv.shearTickRatio });
    }

    this.hub.emit(runId, 'remote:triggered', { vulnId, exploited: res.exploited, title: res.measuredTitle });

    return {
      vulnId,
      exploited: res.exploited,
      title: res.measuredTitle,
      latencyMs: res.avgLatencyMs,
    };
  }
}
