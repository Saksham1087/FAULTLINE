import crypto from 'node:crypto';
import {
  safeTargetFetch,
  redactHeaders,
  redactString,
  SlidingWindowRateLimiter,
  type DbDiffRow,
  type WaterfallEntry,
  type InvariantTick,
} from '../shared/index.ts';
import type { AttackExecutionResult } from './raceBreaker.ts';

export async function runAuthAuditor(
  runId: string,
  invariantId: string,
  targetUrl: string,
  onTick?: (tick: InvariantTick) => void
): Promise<AttackExecutionResult> {
  const base = new URL(targetUrl).origin;
  const limiter = new SlidingWindowRateLimiter(20, 1000);

  const beforeRes = await safeTargetFetch(`${base}/api/state`);
  const beforeSnapshot = (await beforeRes.json()) as Record<string, unknown>;
  const beforeOrders = (beforeSnapshot.orders as Array<Record<string, unknown>>) || [];
  const beforeBobOrder = beforeOrders.find((o) => o.id === 'ord-bob-101') || null;

  const attackStart = performance.now();
  const waterfall: WaterfallEntry[] = [];
  const ticks: InvariantTick[] = [];

  const probes: Array<{
    actor: string;
    method: string;
    path: string;
    headers: Record<string, string>;
    expectBlocked: boolean;
  }> = [
    {
      actor: 'user-alice (legit)',
      method: 'GET',
      path: '/api/orders/ord-alice-101',
      headers: { 'x-user-id': 'user-alice' },
      expectBlocked: false,
    },
    {
      actor: 'anonymous',
      method: 'GET',
      path: '/api/orders/ord-bob-101',
      headers: {},
      expectBlocked: true,
    },
    {
      actor: 'user-alice (cross-user)',
      method: 'GET',
      path: '/api/orders/ord-bob-101',
      headers: { 'x-user-id': 'user-alice' },
      expectBlocked: true,
    },
    {
      actor: 'user-alice (cross-user)',
      method: 'POST',
      path: '/api/orders/ord-bob-101/cancel',
      headers: { 'x-user-id': 'user-alice', 'Content-Type': 'application/json' },
      expectBlocked: true,
    },
  ];

  let unauthorizedReads = 0;
  let unauthorizedCancels = 0;

  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];
    await limiter.acquire();
    const reqStart = performance.now();
    const res = await safeTargetFetch(`${base}${p.path}`, {
      method: p.method,
      headers: p.headers,
      body: p.method === 'POST' ? '{}' : undefined,
    });
    const latencyMs = Math.round((performance.now() - reqStart) * 100) / 100;
    const text = redactString(await res.text());
    const startOffsetMs = Math.round((reqStart - attackStart) * 100) / 100;

    const isViolation = p.expectBlocked && res.status >= 200 && res.status < 300;
    if (isViolation && p.method === 'GET') unauthorizedReads++;
    if (isViolation && p.method === 'POST') unauthorizedCancels++;

    waterfall.push({
      id: `wf-idor-${i}`,
      method: p.method,
      url: p.path,
      status: res.status,
      startOffsetMs,
      durationMs: latencyMs,
      requestHeaders: redactHeaders(p.headers),
      responsePreview: text.slice(0, 220),
      actor: p.actor,
    });

    const tick: InvariantTick = {
      id: `tick-${crypto.randomUUID().slice(0, 8)}`,
      runId,
      invariantId,
      timestampMs: Date.now(),
      offsetRatio: 0.15 + (i / probes.length) * 0.65,
      method: p.method,
      path: p.path,
      statusCode: res.status,
      latencyMs,
      outcome: isViolation ? 'violation' : p.expectBlocked ? 'blocked' : 'ok',
      label: `${p.method} ${p.path.split('/').pop()} (${res.status})`,
    };
    ticks.push(tick);
    onTick?.(tick);
  }

  const afterRes = await safeTargetFetch(`${base}/api/state`);
  const afterSnapshot = (await afterRes.json()) as Record<string, unknown>;
  const afterOrders = (afterSnapshot.orders as Array<Record<string, unknown>>) || [];
  const afterBobOrder = afterOrders.find((o) => o.id === 'ord-bob-101') || null;

  const exploited = unauthorizedReads > 0 || unauthorizedCancels > 0;

  const dbDiff: DbDiffRow[] = [
    {
      table: 'orders',
      key: 'ord-bob-101',
      before: beforeBobOrder ? { user_id: beforeBobOrder.user_id, status: beforeBobOrder.status } : null,
      after: afterBobOrder ? { user_id: afterBobOrder.user_id, status: afterBobOrder.status } : null,
    },
  ];

  const avgLatencyMs =
    ticks.length > 0 ? Math.round((ticks.reduce((s, t) => s + t.latencyMs, 0) / ticks.length) * 100) / 100 : 0;

  return {
    vulnId: 'VULN-02',
    exploited,
    measuredTitle: exploited
      ? `Foreign order read ${unauthorizedReads}x and cancelled ${unauthorizedCancels}x without ownership`
      : 'Order ownership enforced across anonymous and cross-user requests',
    summary: exploited
      ? `Anonymous and User A (user-alice) requests read Bob's order ord-bob-101 (${unauthorizedReads} unauthorized 200 OK reads) and cancelled it via POST /api/orders/ord-bob-101/cancel.`
      : 'Both anonymous and cross-user attempts to read or cancel ord-bob-101 were denied while Alice kept access to ord-alice-101.',
    dbDiff,
    waterfall,
    ticks,
    avgLatencyMs,
    beforeSnapshot,
    afterSnapshot,
  };
}
