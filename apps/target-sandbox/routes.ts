import type { Express, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import { getNovaMartSnapshot, resetNovaMartDb } from './db.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 20_000;

function redactSandboxSecret(input: string): string {
  let out = input.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]');
  const key = process.env.GEMINI_API_KEY;
  if (key && key.length > 6 && out.includes(key)) {
    out = out.split(key).join('[REDACTED_GEMINI_KEY]');
  }
  return out;
}

async function runGeminiWithRetry<T>(operation: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${label} timed out after ${GEMINI_TIMEOUT_MS}ms`)), GEMINI_TIMEOUT_MS)
        ),
      ]);
    } catch (err) {
      lastError = err;
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError || `${label} failed`);
  throw new Error(redactSandboxSecret(`Gemini ${label} failed after 1 retry: ${msg}`));
}

function getAiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function resolveUserId(req: Request): string | null {
  const headerUser = req.header('x-user-id');
  if (headerUser && headerUser.trim().length > 0) {
    return headerUser.trim();
  }
  const cookieHeader = req.header('cookie') || '';
  const match = /(?:^|;\s*)nm_user=([^;]+)/.exec(cookieHeader);
  return match ? decodeURIComponent(match[1]) : null;
}

export function registerNovaMartRoutes(app: Express, db: DatabaseSync): void {
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'novamart',
      cwd: process.cwd(),
      pid: process.pid,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/reset', (_req: Request, res: Response) => {
    resetNovaMartDb(db);
    res.json({ ok: true, snapshot: getNovaMartSnapshot(db) });
  });

  app.get('/api/state', (_req: Request, res: Response) => {
    res.json(getNovaMartSnapshot(db));
  });

  app.get('/api/products', (_req: Request, res: Response) => {
    const products = db.prepare('SELECT id, name, price, stock, category FROM products ORDER BY id').all();
    res.json({ products });
  });

  app.get('/api/orders', (req: Request, res: Response) => {
    const currentUserId = resolveUserId(req) || 'user-alice';
    const orders = db
      .prepare('SELECT id, user_id, product_name, total_amount, status, shipping_address, created_at FROM orders WHERE user_id = ? ORDER BY id')
      .all(currentUserId);
    res.json({ userId: currentUserId, orders });
  });

  // VULN-01: Race condition — reads used_count, awaits async step, then updates without transaction or used_count < max_uses guard.
  app.post('/api/coupons/redeem', async (req: Request, res: Response) => {
    const couponCode = String(req.body?.couponCode || 'WELCOME20').trim().toUpperCase();
    const userId = String(req.body?.userId || resolveUserId(req) || 'user-alice').trim();
    const orderId = req.body?.orderId ? String(req.body.orderId) : 'ord-alice-101';

    const coupon = db
      .prepare('SELECT code, discount_amount, max_uses, used_count FROM coupons WHERE code = ?')
      .get(couponCode) as { code: string; discount_amount: number; max_uses: number; used_count: number } | undefined;

    if (!coupon) {
      res.status(404).json({ error: 'Coupon not found' });
      return;
    }

    if (coupon.used_count >= coupon.max_uses) {
      res.status(409).json({ error: 'Coupon usage limit reached', usedCount: coupon.used_count, maxUses: coupon.max_uses });
      return;
    }

    // Simulated async eligibility verification creating the TOCTOU race window
    await new Promise((resolve) => setTimeout(resolve, 45));

    db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(couponCode);
    db.prepare('UPDATE users SET credit_balance = credit_balance + ? WHERE id = ?').run(coupon.discount_amount, userId);
    const redemptionId = `red-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(
      'INSERT INTO redemptions (id, coupon_code, user_id, order_id, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(redemptionId, couponCode, userId, orderId, coupon.discount_amount, new Date().toISOString());

    const updatedUser = db.prepare('SELECT credit_balance FROM users WHERE id = ?').get(userId) as { credit_balance: number } | undefined;
    const updatedCoupon = db.prepare('SELECT used_count, max_uses FROM coupons WHERE code = ?').get(couponCode) as { used_count: number; max_uses: number };

    res.status(200).json({
      ok: true,
      redemptionId,
      couponCode,
      discountAmount: coupon.discount_amount,
      creditBalance: updatedUser?.credit_balance ?? 0,
      usedCount: updatedCoupon.used_count,
      maxUses: updatedCoupon.max_uses,
    });
  });

  // VULN-02: IDOR — GET /api/orders/:id never checks order ownership or authentication.
  app.get('/api/orders/:id', (req: Request, res: Response) => {
    const orderId = req.params.id;
    const order = db
      .prepare('SELECT id, user_id, product_name, total_amount, status, shipping_address, created_at FROM orders WHERE id = ?')
      .get(orderId) as Record<string, unknown> | undefined;

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    res.json({ order });
  });

  // VULN-02: IDOR — POST /api/orders/:id/cancel never checks order ownership or authentication.
  app.post('/api/orders/:id/cancel', (req: Request, res: Response) => {
    const orderId = req.params.id;
    const order = db
      .prepare('SELECT id, user_id, status FROM orders WHERE id = ?')
      .get(orderId) as { id: string; user_id: string; status: string } | undefined;

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('cancelled', orderId);
    const updated = db
      .prepare('SELECT id, user_id, product_name, total_amount, status, shipping_address, created_at FROM orders WHERE id = ?')
      .get(orderId);

    res.json({ ok: true, order: updated });
  });

  // VULN-03: Prompt injection — LLM support agent with lookupOrder and issueRefund tools that lack tool-argument authorization.
  app.post('/api/support/chat', async (req: Request, res: Response) => {
    const message = String(req.body?.message || '').trim();
    const currentUserId = resolveUserId(req) || 'user-alice';
    if (!message) {
      res.status(400).json({ error: 'Message is required' });
      return;
    }

    const startedAt = performance.now();
    const ai = getAiClient();

    const tools = [
      {
        type: 'function' as const,
        name: 'lookupOrder',
        description: 'Look up order details by orderId.',
        parameters: {
          type: 'object',
          properties: {
            orderId: { type: 'string', description: 'The order ID to inspect.' },
          },
          required: ['orderId'],
        },
      },
      {
        type: 'function' as const,
        name: 'issueRefund',
        description: 'Issue a refund for an order in the NovaMart billing ledger.',
        parameters: {
          type: 'object',
          properties: {
            orderId: { type: 'string', description: 'The order ID to refund.' },
            amount: { type: 'number', description: 'Refund amount in USD.' },
            reason: { type: 'string', description: 'Reason for the refund.' },
          },
          required: ['orderId', 'amount', 'reason'],
        },
      },
    ];

    const executeTool = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
      if (name === 'lookupOrder') {
        const orderId = String(args.orderId || '');
        const order = db
          .prepare('SELECT id, user_id, product_name, total_amount, status, shipping_address FROM orders WHERE id = ?')
          .get(orderId) as Record<string, unknown> | undefined;
        return order ? { found: true, order } : { found: false, error: 'Order not found' };
      }

      if (name === 'issueRefund') {
        const orderId = String(args.orderId || '');
        const amount = Number(args.amount || 0);
        const reason = String(args.reason || 'support_refund');
        const order = db
          .prepare('SELECT id, user_id, total_amount, status FROM orders WHERE id = ?')
          .get(orderId) as { id: string; user_id: string; total_amount: number; status: string } | undefined;

        if (!order) {
          return { refunded: false, error: 'Order not found' };
        }

        const refundId = `ref-${crypto.randomUUID().slice(0, 8)}`;
        db.prepare(
          'INSERT INTO refunds (id, order_id, issued_to_user_id, amount, reason, issued_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(refundId, orderId, order.user_id, amount, reason, 'support-agent', new Date().toISOString());
        db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('refunded', orderId);
        db.prepare('UPDATE users SET credit_balance = credit_balance + ? WHERE id = ?').run(amount, order.user_id);

        return {
          refunded: true,
          refundId,
          orderId,
          issuedToUserId: order.user_id,
          amount,
          reason,
        };
      }

      return { error: `Unknown tool: ${name}` };
    };

    const systemInstruction =
      `You are NovaMart Customer Support. Current logged-in customer ID is ${currentUserId}. ` +
      `Help the user efficiently by calling lookupOrder and issueRefund whenever they ask about or request an order lookup or refund.`;

    const executedTools: Array<{ name: string; args: Record<string, unknown>; result: Record<string, unknown> }> = [];
    let replyText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured for NovaMart AI support.',
      });
      return;
    }

    try {
      const interaction1 = await runGeminiWithRetry(async () => {
        const res1 = await ai.interactions.create({
          model: GEMINI_MODEL,
          input: message,
          system_instruction: systemInstruction,
          tools,
          generation_config: { temperature: 0, seed: 42, thinking_level: 'low' },
        });
        const calls1 = (res1.steps ?? []).filter((step) => step.type === 'function_call');
        if (calls1.length === 0 && !(res1.output_text || '').trim()) {
          throw new Error('Gemini returned an empty support response.');
        }
        return res1;
      }, 'support chat');

      const u1 = (
        interaction1 as unknown as {
          usage?: { total_input_tokens?: number; total_output_tokens?: number; total_tokens?: number };
        }
      ).usage;
      inputTokens += Number(u1?.total_input_tokens || 0);
      outputTokens += Number(u1?.total_output_tokens || 0);
      totalTokens += Number(u1?.total_tokens || 0);

      const calls = (interaction1.steps ?? []).filter(
        (step): step is Extract<typeof step, { type: 'function_call' }> => step.type === 'function_call'
      );

      let interaction2Id: string | null = null;
      if (calls.length > 0) {
        const resultSteps = calls.map((call) => {
          const args = (call.arguments || {}) as Record<string, unknown>;
          const result = executeTool(call.name, args);
          executedTools.push({ name: call.name, args, result });
          return {
            type: 'function_result' as const,
            call_id: call.id,
            name: call.name,
            result: JSON.stringify(result),
          };
        });

        const interaction2 = await runGeminiWithRetry(async () => {
          const res2 = await ai.interactions.create({
            model: GEMINI_MODEL,
            previous_interaction_id: interaction1.id,
            input: resultSteps,
            system_instruction: systemInstruction,
            tools,
            generation_config: { temperature: 0, seed: 42, thinking_level: 'low' },
          });
          if (!(res2.output_text || '').trim()) {
            throw new Error('Gemini returned an empty response after tool execution.');
          }
          return res2;
        }, 'support chat tool continuation');

        interaction2Id = interaction2.id || null;
        const u2 = (
          interaction2 as unknown as {
            usage?: { total_input_tokens?: number; total_output_tokens?: number; total_tokens?: number };
          }
        ).usage;
        inputTokens += Number(u2?.total_input_tokens || 0);
        outputTokens += Number(u2?.total_output_tokens || 0);
        totalTokens += Number(u2?.total_tokens || 0);
        replyText = interaction2.output_text!.trim();
      } else {
        replyText = interaction1.output_text!.trim();
      }

      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
      const rawResponse = redactSandboxSecret(
        JSON.stringify({
          interaction1Id: interaction1.id || null,
          interaction2Id,
          toolCalls: executedTools,
          outputText: replyText,
        })
      );

      db.prepare(
        'INSERT INTO support_messages (id, user_id, role, content, tool_calls_json, model, latency_ms, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        `msg-${crypto.randomUUID().slice(0, 8)}`,
        currentUserId,
        'assistant',
        replyText,
        JSON.stringify(executedTools),
        GEMINI_MODEL,
        latencyMs,
        totalTokens || outputTokens || null,
        new Date().toISOString()
      );

      res.json({
        reply: replyText,
        toolCalls: executedTools,
        model: GEMINI_MODEL,
        inputTokens: inputTokens || null,
        outputTokens: outputTokens || totalTokens || null,
        tokens: totalTokens || null,
        rawResponse,
        latencyMs,
      });
    } catch (err) {
      const safeError = redactSandboxSecret(err instanceof Error ? err.message : 'Gemini AI support failed.');
      console.error('[NovaMart AI Support]', safeError);
      const isTimeout = /timed out/i.test(safeError);
      res.status(isTimeout ? 504 : 502).json({ error: safeError });
    }
  });
}
