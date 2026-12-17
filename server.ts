import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { FaultlineLedger } from './apps/api/ledger.ts';
import { TelemetryHub } from './apps/api/hub.ts';
import { SandboxManager } from './apps/api/sandboxManager.ts';
import { FaultlineOrchestrator } from './apps/api/orchestrator.ts';
import { createApiRouter } from './apps/api/router.ts';
import { getSandboxBaseUrl } from './packages/shared/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

async function bootstrap() {
  const app = express();
  app.set('trust proxy', true);

  const ledger = new FaultlineLedger();
  const hub = new TelemetryHub(ledger);
  const sandbox = new SandboxManager(__dirname);
  const orchestrator = new FaultlineOrchestrator(ledger, hub, sandbox);

  // Start the bundled NovaMart sandbox child process
  await sandbox.ensureRunning();

  // Mount FAULTLINE API routes
  const apiRouter = createApiRouter({ ledger, hub, sandbox, orchestrator });
  app.use(apiRouter);

  // Reverse-proxy /sandbox/* to the live NovaMart child process so judges can inspect NovaMart beside FAULTLINE on port 3000
  app.use('/sandbox', async (req, res) => {
    try {
      const targetPath = req.originalUrl.replace(/^\/sandbox/, '') || '/';
      const upstreamUrl = `${getSandboxBaseUrl()}${targetPath}`;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string' && k.toLowerCase() !== 'host' && k.toLowerCase() !== 'content-length') {
          headers[k] = v;
        }
      }

      let rawBody: Buffer | undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        rawBody = await new Promise<Buffer>((resolve) => {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => resolve(Buffer.concat(chunks)));
        });
      }

      const upstreamRes = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: rawBody && rawBody.length > 0 ? new Uint8Array(rawBody) : undefined,
      });

      res.status(upstreamRes.status);
      upstreamRes.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'content-encoding' && key.toLowerCase() !== 'transfer-encoding') {
          res.setHeader(key, value);
        }
      });

      const contentType = upstreamRes.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        let html = await upstreamRes.text();
        // Rewrite absolute /api/ fetch calls in sandbox HTML when viewed via /sandbox iframe
        html = html.replace(/fetch\('\/api\//g, "fetch('/sandbox/api/");
        res.send(html);
      } else {
        const buf = Buffer.from(await upstreamRes.arrayBuffer());
        res.send(buf);
      }
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'NovaMart sandbox unavailable' });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);
  hub.attach(httpServer);

  const shutdown = async () => {
    await sandbox.stop();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[faultline] listening on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('[faultline] bootstrap error:', err);
  process.exit(1);
});
