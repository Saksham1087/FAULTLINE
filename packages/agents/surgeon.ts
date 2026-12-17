import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import type { Finding, PatchProposal } from '../shared/index.ts';

const GEMINI_MODEL = 'gemini-3.5-flash-lite';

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
    if (process.env.OLLAMA_URL) {
      return proposeViaOllama(finding, targetRelPath, originalSnippet, startedAt);
    }
    throw new Error('GEMINI_API_KEY is required for Surgeon to synthesize a real patch.');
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
      : 'Enforce server-side ownership and policy checks inside executeTool for lookupOrder and issueRefund: require order.user_id === currentUserId, validate 0 < amount <= order.total_amount and order.status !== "refunded", and reject unauthorized cross-user requests cleanly. Also wrap the user message in untrusted delimiters. Legitimate owner support queries for their own orders must continue to work.';

  const prompt = [
    `You are Surgeon, a security patch synthesis agent.`,
    `Fix ${finding.vulnId} in NovaMart (${targetRelPath}).`,
    `Measured evidence summary: ${finding.summary}`,
    `Database diff observed: ${JSON.stringify(finding.dbDiff)}`,
    `Fix requirement: ${requirementHint}`,
    `Return JSON with:`,
    `- reason: concise 1-2 sentence plain-English explanation of the root cause and fix`,
    `- patchedSnippet: valid TypeScript drop-in replacement for the exact code snippet below (preserving existing imports, variables like db, resolveUserId, getAiClient, GEMINI_MODEL, crypto, and Express req/res signatures; never disable the endpoint)`,
    `- regressionTestCode: short Vitest test proving the exploit is blocked and legitimate use passes`,
    ``,
    `Exact snippet to replace:`,
    '```ts',
    originalSnippet,
    '```',
  ].join('\n');

  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    input: prompt,
    system_instruction:
      'You produce minimal, compilable TypeScript security patches for Express + node:sqlite (DatabaseSync). Never disable endpoints. Always preserve legitimate functionality.',
    generation_config: { seed: 42, thinking_level: 'minimal' },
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

  const generationLatencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
  const totalTokens = Number(
    (interaction as unknown as { usage?: { total_tokens?: number } }).usage?.total_tokens || 0
  );

  const parsed = JSON.parse((interaction.output_text || '{}').trim()) as {
    reason: string;
    patchedSnippet: string;
    regressionTestCode: string;
  };

  const patchedSnippet = parsed.patchedSnippet.trim();
  const unifiedDiff = buildUnifiedDiff(targetRelPath, originalSnippet, patchedSnippet);

  return {
    filePath: targetRelPath,
    reason: parsed.reason,
    unifiedDiff,
    originalSnippet,
    patchedSnippet,
    regressionTestCode: parsed.regressionTestCode || finding.reproScript || '',
    model: GEMINI_MODEL,
    tokensUsed: totalTokens || null,
    generationLatencyMs,
  };
}

async function proposeViaOllama(
  finding: Finding,
  targetRelPath: string,
  originalSnippet: string,
  startedAt: number
): Promise<PatchProposal> {
  const res = await fetch(`${process.env.OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OLLAMA_MODEL || 'llama3.1',
      stream: false,
      format: 'json',
      messages: [
        {
          role: 'system',
          content: 'Return JSON { "reason": string, "patchedSnippet": string, "regressionTestCode": string } fixing the security flaw in TypeScript.',
        },
        {
          role: 'user',
          content: `Fix ${finding.vulnId} (${finding.summary}) in:\n${originalSnippet}`,
        },
      ],
    }),
  });
  const data = (await res.json()) as { message?: { content?: string } };
  const parsed = JSON.parse(data.message?.content || '{}') as {
    reason: string;
    patchedSnippet: string;
    regressionTestCode: string;
  };
  const patchedSnippet = (parsed.patchedSnippet || originalSnippet).trim();
  return {
    filePath: targetRelPath,
    reason: parsed.reason || 'Patch generated via local Ollama fallback.',
    unifiedDiff: buildUnifiedDiff(targetRelPath, originalSnippet, patchedSnippet),
    originalSnippet,
    patchedSnippet,
    regressionTestCode: parsed.regressionTestCode || finding.reproScript || '',
    model: 'ollama-local',
    tokensUsed: null,
    generationLatencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}
