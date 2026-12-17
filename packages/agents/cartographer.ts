import { chromium } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  computeSimHash64,
  shouldMergeStates,
  hexToHash,
  safeTargetFetch,
  type StateNode,
  type StateEdge,
} from '../shared/index.ts';

const CHROMIUM_EXEC_PATH = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';

export interface CartographerOptions {
  runId: string;
  targetUrl: string;
  maxDepth?: number;
  maxNodes?: number;
  maxTimeMs?: number;
  onNode?: (node: StateNode) => void;
  onEdge?: (edge: StateEdge) => void;
}

export interface CartographerResult {
  nodes: StateNode[];
  edges: StateEdge[];
  domSnapshots: Record<string, string>;
  consoleLogs: string[];
  durationMs: number;
}

interface QueueItem {
  url: string;
  route: string;
  authContext: string;
  depth: number;
  fromNodeId: string | null;
  actionLabel: string;
}

export async function runCartographer(opts: CartographerOptions): Promise<CartographerResult> {
  const startedAt = performance.now();
  const maxDepth = opts.maxDepth ?? 2;
  const maxNodes = opts.maxNodes ?? 16;
  const maxTimeMs = opts.maxTimeMs ?? 15000;

  const nodes: StateNode[] = [];
  const edges: StateEdge[] = [];
  const domSnapshots: Record<string, string> = {};
  const consoleLogs: string[] = [];

  const base = new URL(opts.targetUrl);
  const queue: QueueItem[] = [
    { url: base.origin + '/', route: '/', authContext: 'anonymous', depth: 0, fromNodeId: null, actionLabel: 'GET /' },
    { url: base.origin + '/', route: '/', authContext: 'user-alice', depth: 0, fromNodeId: null, actionLabel: 'GET / (alice)' },
  ];
  const visitedKeys = new Set<string>();

  const hasChromium = fs.existsSync(CHROMIUM_EXEC_PATH);
  if (!hasChromium) {
    throw new Error(`Chromium binary not found at ${CHROMIUM_EXEC_PATH}`);
  }

  const browser = await chromium.launch({
    executablePath: CHROMIUM_EXEC_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');

    page.on('console', (msg) => {
      consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
    });

    while (queue.length > 0 && nodes.length < maxNodes && performance.now() - startedAt < maxTimeMs) {
      const item = queue.shift()!;
      const visitKey = `${item.authContext}:${item.route}`;
      if (visitedKeys.has(visitKey)) continue;
      visitedKeys.add(visitKey);

      const reqStart = performance.now();
      let statusCode = 200;

      try {
        // Set auth cookie context when crawling as user-alice
        if (item.authContext !== 'anonymous') {
          await context.addCookies([
            { name: 'nm_user', value: item.authContext, url: base.origin },
          ]);
        } else {
          await context.clearCookies();
        }

        const resp = await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 5000 });
        statusCode = resp?.status() ?? 200;
        await page.waitForTimeout(120);
      } catch {
        // Fallback check via safeTargetFetch
        try {
          const r = await safeTargetFetch(item.url, { timeoutMs: 3000 });
          statusCode = r.status;
        } catch {
          continue;
        }
      }

      const latencyMs = Math.round((performance.now() - reqStart) * 100) / 100;

      const extracted = await page.evaluate(() => {
        const title = document.title || location.pathname;
        const roleEls = Array.from(document.querySelectorAll('[role], button, a, input, select, nav, main, section, form'));
        const roles = roleEls.slice(0, 40).map((el) => el.getAttribute('role') || el.tagName.toLowerCase());
        const layoutTokens = Array.from(document.querySelectorAll('header, main, section, form, nav'))
          .slice(0, 20)
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return `${el.tagName.toLowerCase()}:${Math.round(rect.width / 50)}x${Math.round(rect.height / 50)}`;
          });
        const links = Array.from(document.querySelectorAll('a[href]'))
          .map((a) => a.getAttribute('href') || '')
          .filter((h) => h.startsWith('/') && !h.startsWith('//'));
        const htmlPreview = document.body ? document.body.innerHTML.slice(0, 2400) : '';
        return {
          title,
          roles,
          layoutTokens,
          interactiveCount: document.querySelectorAll('button, a, input, select').length,
          links: Array.from(new Set(links)),
          htmlPreview,
        };
      });

      const fp = computeSimHash64({
        pathname: item.route,
        authContext: item.authContext,
        roles: extracted.roles,
        layoutTokens: extracted.layoutTokens,
      });

      const existingMatch = nodes.find((n) =>
        shouldMergeStates(
          { pathname: n.route, authContext: n.authContext, hash: hexToHash(n.simhashHex) },
          fp,
          3
        )
      );

      let targetNode: StateNode;
      if (existingMatch) {
        targetNode = existingMatch;
      } else {
        targetNode = {
          id: `node-${crypto.randomUUID().slice(0, 8)}`,
          runId: opts.runId,
          route: item.route,
          authContext: item.authContext,
          simhashHex: fp.hex,
          title: extracted.title,
          roleCount: extracted.roles.length,
          interactiveCount: extracted.interactiveCount,
          layer: item.depth,
          orderIndex: nodes.length,
          discoveredAt: new Date().toISOString(),
        };
        nodes.push(targetNode);
        domSnapshots[targetNode.id] = extracted.htmlPreview;
        opts.onNode?.(targetNode);
      }

      if (item.fromNodeId && item.fromNodeId !== targetNode.id) {
        const edge: StateEdge = {
          id: `edge-${crypto.randomUUID().slice(0, 8)}`,
          runId: opts.runId,
          fromNodeId: item.fromNodeId,
          toNodeId: targetNode.id,
          actionLabel: item.actionLabel,
          method: 'GET',
          statusCode,
          latencyMs,
        };
        edges.push(edge);
        opts.onEdge?.(edge);
      }

      if (item.depth < maxDepth) {
        for (const href of extracted.links) {
          const nextUrl = new URL(href, base.origin);
          if (nextUrl.host === base.host) {
            queue.push({
              url: nextUrl.toString(),
              route: nextUrl.pathname,
              authContext: item.authContext,
              depth: item.depth + 1,
              fromNodeId: targetNode.id,
              actionLabel: `Navigate ${nextUrl.pathname}`,
            });
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  return {
    nodes,
    edges,
    domSnapshots,
    consoleLogs,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}
