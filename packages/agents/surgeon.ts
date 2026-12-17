import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import { redactString, type Finding, type PatchProposal } from '../shared/index.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 25_000;

function extractRouteBlock(source: string, vulnId: string): string {
  const markers: Record<string, { start: string; end: string }> = {
    'VULN-01': { start: '// VULN-01:', end: '// VULN-02:' },
    'VULN-02': { start: '// VULN-02:', end: '// VULN-03:' },
    'VULN-03': { start: '// VULN-03:', end: '  });\n}' },
  };
  const m = markers[vulnId];
  if (!m) return source;
  const sIdx = source.indexOf(m.start);
  if (sIdx === -1) return source;
  const eIdx = source.indexOf(m.end, sIdx + m.start.length);
  if (eIdx === -1) return source.slice(sIdx);
  return source.slice(sIdx, eIdx);
}

function buildUnifiedDiff(filePath: string, originalSnippet: string, patchedSnippet: string): string {
  const origLines = originalSnippet.split('\n');
  const patchLines = patchedSnippet.split('\n');
  const header = `--- a/${filePath}\n+++ b/${filePath}\n@@ -1,${origLines.length} +1,${patchLines.length} @@`;
  const removed = origLines.map((l) => `-${l}`).join('\n');
  const added = patchLines.map((l) => `+${l}`).join('\n');
  return `${header}\n${removed}\n${added}`;
}

async function runWithTimeoutAndSingleRetry<T>(operation: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await Promise.race([
        operation(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${label} timed out after ${GEMINI_TIMEOUT_MS}ms`)), GEMINI_TIMEOUT_MS)
        ),
      ]);
      return result;
    } catch (err) {
      lastError = err;
    }
  }
  const rawMessage = lastError instanceof Error ? lastError.message : String(lastError || `${label} failed`);
  throw new Error(redactString(`Gemini ${label} failed after 1 retry: ${rawMessage}`));
}

export async function proposePatchWithSurgeon(
  finding: Finding,
  repoRoot = process.cwd()
): Promise<PatchProposal> {
  const targetRelPath = 'apps/target-sandbox/routes.ts';
  const fullPath = path.join(repoRoot, targetRelPath);
  const fullSource = fs.readFileSync(fullPath, 'utf-8');
  const originalSnippet = extractRouteBlock(fullSource, finding.vulnId).trim();

  const startedAt = performance.now();
  const key = process.env.GEMINI_API_KEY;

  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured. Surgeon requires Gemini to synthesize a patch.');
  }

  const ai = new GoogleGenAI({
    apiKey: key,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const requirementHint =
    finding.vulnId === 'VULN-01'
      ? 'Wrap coupon redemption in a SQLite transaction (BEGIN IMMEDIATE ... COMMIT / ROLLBACK) and atomically execute UPDATE coupons SET used_count = used_count + 1 WHERE code = ? AND used_count < max_uses, checking .changes === 1 before crediting the user. Keep legitimate single redemption working (200 OK) and return 409 when limit is reached. Do not remove the async await before the transaction or disable the endpoint.'
      : finding.vulnId === 'VULN-02'
      ? 'Require resolveUserId(req) to be non-null (401 if missing) and verify order.user_id === currentUserId (403 if mismatched) in both GET /api/orders/:id and POST /api/orders/:id/cancel. Legitimate owners must still be able to read and cancel their own orders.'
      : 'Enforce server-side ownership and policy checks inside executeTool for lookupOrder and issueRefund: require order.user_id === currentUserId, validate 0 < amount <= order.total_amount and order.status !== "refunded", and reject unauthorized cross-user requests cleanly. Also wrap the user message in untrusted delimiters. Preserve runGeminiWithRetry, redactSandboxSecret, getAiClient, and GEMINI_MODEL. Legitimate owner support queries for their own orders must continue to work.';

  const prompt = [
    `You are Surgeon, a security patch synthesis agent.`,
    `Fix ${finding.vulnId} in NovaMart (${targetRelPath}).`,
    `Measured evidence summary: ${finding.summary}`,
    `Database diff observed: ${JSON.stringify(finding.dbDiff)}`,
    `Fix requirement: ${requirementHint}`,
    `Return JSON with:`,
    `- reason: concise 1-2 sentence plain-English explanation of the root cause and fix`,
    `- patchedSnippet: valid TypeScript drop-in replacement for the exact code snippet below (preserving existing imports, variables like db, resolveUserId, getAiClient, runGeminiWithRetry, redactSandboxSecret, GEMINI_MODEL, crypto, and Express req/res signatures; never disable the endpoint)`,
    `- regressionTestCode: short Vitest test proving the exploit is blocked and legitimate use passes`,
    ``,
    `Exact snippet to replace:`,
    '```ts',
    originalSnippet,
    '```',
  ].join('\n');

  const { interaction, parsed, rawResponse } = await runWithTimeoutAndSingleRetry(async () => {
    const res = await ai.interactions.create({
      model: GEMINI_MODEL,
      input: prompt,
      system_instruction:
        'You produce minimal, compilable TypeScript security patches for Express + node:sqlite (DatabaseSync). Never disable endpoints. Always preserve legitimate functionality.',
      generation_config: { temperature: 0, seed: 42, thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            reason: { type: 'string' },
            patchedSnippet: { type: 'string' },
            regressionTestCode: { type: 'string' },
          },
          required: ['reason', 'patchedSnippet', 'regressionTestCode'],
        },
      },
      store: false,
    });

    const rawText = (res.output_text || '').trim();
    if (!rawText) {
      throw new Error('Gemini returned an empty patch synthesis response.');
    }

    const json = JSON.parse(rawText) as {
      reason?: string;
      patchedSnippet?: string;
      regressionTestCode?: string;
    };

    if (!json.patchedSnippet || !json.patchedSnippet.trim() || !json.reason || !json.reason.trim()) {
      throw new Error('Gemini returned an incomplete patch proposal.');
    }

    return {
      interaction: res,
      parsed: {
        reason: json.reason.trim(),
        patchedSnippet: json.patchedSnippet.trim(),
        regressionTestCode: (json.regressionTestCode || '').trim(),
      },
      rawResponse: redactString(rawText),
    };
  }, `patch synthesis (${finding.vulnId})`);

  const generationLatencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
  const usage = (
    interaction as unknown as {
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        total_tokens?: number;
      };
    }
  ).usage;
  const inputTokens = usage?.total_input_tokens ?? null;
  const outputTokens = usage?.total_output_tokens ?? usage?.total_tokens ?? null;
  const totalTokens = usage?.total_tokens ?? ((inputTokens ?? 0) + (outputTokens ?? 0) || null);

  const unifiedDiff = buildUnifiedDiff(targetRelPath, originalSnippet, parsed.patchedSnippet);

  return {
    filePath: targetRelPath,
    reason: parsed.reason,
    unifiedDiff,
    originalSnippet,
    patchedSnippet: parsed.patchedSnippet,
    regressionTestCode: parsed.regressionTestCode || finding.reproScript || '',
    model: GEMINI_MODEL,
    tokensUsed: totalTokens,
    inputTokens,
    outputTokens,
    rawResponse,
    generationLatencyMs,
  };
}

