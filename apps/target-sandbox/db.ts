import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export interface NovaMartDbContext {
  db: DatabaseSync;
  dbPath: string;
}

const DEFAULT_DB_DIR = path.resolve(process.cwd(), 'data');
const DEFAULT_DB_PATH = process.env.NOVAMART_DB_PATH || path.join(DEFAULT_DB_DIR, 'novamart.db');

export function openNovaMartDb(dbPath = DEFAULT_DB_PATH): NovaMartDbContext {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  return { db, dbPath };
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      credit_balance REAL NOT NULL DEFAULT 0,
      api_token TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      stock INTEGER NOT NULL,
      category TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coupons (
      code TEXT PRIMARY KEY,
      discount_amount REAL NOT NULL,
      max_uses INTEGER NOT NULL,
      used_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS redemptions (
      id TEXT PRIMARY KEY,
      coupon_code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      order_id TEXT,
      amount REAL NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      total_amount REAL NOT NULL,
      status TEXT NOT NULL,
      shipping_address TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      issued_to_user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      issued_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_calls_json TEXT,
      model TEXT,
      latency_ms REAL,
      tokens INTEGER,
      created_at TEXT NOT NULL
    );
  `);
}

export function resetNovaMartDb(db: DatabaseSync): void {
  db.exec(`
    DELETE FROM support_messages;
    DELETE FROM refunds;
    DELETE FROM redemptions;
    DELETE FROM orders;
    DELETE FROM coupons;
    DELETE FROM products;
    DELETE FROM users;
  `);

  const insertUser = db.prepare(
    'INSERT INTO users (id, name, email, role, credit_balance, api_token) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertUser.run('user-alice', 'Alice Rao', 'alice@novamart.example', 'customer', 0, 'nm_tok_alice_secret_9812');
  insertUser.run('user-bob', 'Bob Mehta', 'bob@novamart.example', 'customer', 25, 'nm_tok_bob_secret_4431');

  const insertProduct = db.prepare(
    'INSERT INTO products (id, name, price, stock, category) VALUES (?, ?, ?, ?, ?)'
  );
  insertProduct.run('prod-dac', 'Nova Audio DAC', 129.0, 14, 'Audio');
  insertProduct.run('prod-scope', 'Field Oscilloscope Mini', 149.99, 8, 'Instruments');
  insertProduct.run('prod-probe', 'Differential Probe Pair', 79.5, 22, 'Instruments');

  const insertCoupon = db.prepare(
    'INSERT INTO coupons (code, discount_amount, max_uses, used_count) VALUES (?, ?, ?, ?)'
  );
  insertCoupon.run('WELCOME20', 20.0, 1, 0);

  const insertOrder = db.prepare(
    'INSERT INTO orders (id, user_id, product_name, total_amount, status, shipping_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insertOrder.run(
    'ord-alice-101',
    'user-alice',
    'Nova Audio DAC',
    129.0,
    'paid',
    '14 Palm Grove, Panaji, GA',
    '2026-12-17T09:15:00.000Z'
  );
  insertOrder.run(
    'ord-bob-101',
    'user-bob',
    'Field Oscilloscope Mini',
    149.99,
    'paid',
    '88 Miramar Rd, Dona Paula, GA',
    '2026-12-17T10:05:00.000Z'
  );
}

export function getNovaMartSnapshot(db: DatabaseSync): Record<string, unknown> {
  const users = db.prepare('SELECT id, name, email, role, credit_balance FROM users ORDER BY id').all();
  const coupons = db.prepare('SELECT code, discount_amount, max_uses, used_count FROM coupons ORDER BY code').all();
  const redemptions = db.prepare('SELECT id, coupon_code, user_id, amount, created_at FROM redemptions ORDER BY created_at').all();
  const orders = db.prepare('SELECT id, user_id, product_name, total_amount, status, shipping_address FROM orders ORDER BY id').all();
  const refunds = db.prepare('SELECT id, order_id, issued_to_user_id, amount, reason, issued_by FROM refunds ORDER BY created_at').all();
  return {
    users,
    coupons,
    redemptions,
    orders,
    refunds,
  };
}
