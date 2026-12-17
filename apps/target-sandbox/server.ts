import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openNovaMartDb, resetNovaMartDb } from './db.ts';
import { registerNovaMartRoutes } from './routes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.SANDBOX_PORT || 3001);

export function createNovaMartApp() {
  const { db, dbPath } = openNovaMartDb();
  // Ensure clean seeded state on boot if empty
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (userCount === 0) {
    resetNovaMartDb(db);
  }

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  registerNovaMartRoutes(app, db);

  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir));
  app.get(['/', '/orders', '/support', '/account'], (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return { app, db, dbPath };
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  const { app } = createNovaMartApp();
  app.listen(port, '127.0.0.1', () => {
    console.log(`[novamart] listening on http://127.0.0.1:${port}`);
  });
}
