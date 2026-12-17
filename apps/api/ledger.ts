import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  redactUnknown,
  type Finding,
  type InvariantLine,
  type InvariantTick,
  type LlmLog,
  type ReplayFrame,
  type RunDetail,
  type RunStatus,
  type RunSummary,
  type StateEdge,
  type StateNode,
  type TelemetryEvent,
} from '../../packages/shared/index.ts';

const DEFAULT_LEDGER_PATH = process.env.FAULTLINE_DB_PATH || path.resolve(process.cwd(), 'data', 'faultline-ledger.db');

export class FaultlineLedger {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = DEFAULT_LEDGER_PATH) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        target_url TEXT NOT NULL,
        is_sandbox INTEGER NOT NULL,
        ownership_verified INTEGER NOT NULL,
        ownership_method TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        total_duration_ms REAL,
        avg_latency_ms REAL,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS invariants (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        vuln_id TEXT NOT NULL,
        statement TEXT NOT NULL,
        state TEXT NOT NULL,
        shear_tick_ratio REAL,
        seam_tick_ratio REAL,
        violation_count INTEGER NOT NULL DEFAULT 0,
        total_requests INTEGER NOT NULL DEFAULT 0,
        avg_latency_ms REAL
      );

      CREATE TABLE IF NOT EXISTS ticks (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        invariant_id TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        offset_ratio REAL NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms REAL NOT NULL,
        outcome TEXT NOT NULL,
        label TEXT
      );

      CREATE TABLE IF NOT EXISTS findings (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        vuln_id TEXT NOT NULL,
        invariant_id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        successes INTEGER NOT NULL,
        verified_two_of_two INTEGER NOT NULL,
        latency_ms REAL,
        patch_time_ms REAL,
        db_diff_json TEXT NOT NULL,
        waterfall_json TEXT NOT NULL,
        dom_snapshot TEXT,
        repro_script TEXT,
        evidence_dir TEXT,
        patch_proposal_json TEXT,
        reattack_check_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS state_nodes (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        route TEXT NOT NULL,
        auth_context TEXT NOT NULL,
        simhash_hex TEXT NOT NULL,
        title TEXT NOT NULL,
        role_count INTEGER NOT NULL,
        interactive_count INTEGER NOT NULL,
        layer INTEGER NOT NULL,
        order_index INTEGER NOT NULL,
        discovered_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS state_edges (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        from_node_id TEXT NOT NULL,
        to_node_id TEXT NOT NULL,
        action_label TEXT NOT NULL,
        method TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replay_frames (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        route TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms REAL NOT NULL,
        dom_summary TEXT NOT NULL,
        db_snapshot_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS llm_logs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_preview TEXT NOT NULL,
        response_preview TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        latency_ms REAL NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
    `);
  }

  createRun(run: RunSummary): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, target_url, is_sandbox, ownership_verified, ownership_method, status, started_at, completed_at, total_duration_ms, avg_latency_ms, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.targetUrl,
        run.isSandbox ? 1 : 0,
        run.ownershipVerified ? 1 : 0,
        run.ownershipMethod,
        run.status,
        run.startedAt,
        run.completedAt,
        run.totalDurationMs,
        run.avgLatencyMs,
        run.errorMessage
      );
  }

  updateRunStatus(
    runId: string,
    status: RunStatus,
    extra: { completedAt?: string | null; totalDurationMs?: number | null; avgLatencyMs?: number | null; errorMessage?: string | null } = {}
  ): void {
    this.db
      .prepare(
        `UPDATE runs SET
          status = ?,
          completed_at = COALESCE(?, completed_at),
          total_duration_ms = COALESCE(?, total_duration_ms),
          avg_latency_ms = COALESCE(?, avg_latency_ms),
          error_message = COALESCE(?, error_message)
         WHERE id = ?`
      )
      .run(
        status,
        extra.completedAt ?? null,
        extra.totalDurationMs ?? null,
        extra.avgLatencyMs ?? null,
        extra.errorMessage ?? null,
        runId
      );
  }

  upsertInvariant(inv: InvariantLine): void {
    this.db
      .prepare(
        `INSERT INTO invariants (id, run_id, vuln_id, statement, state, shear_tick_ratio, seam_tick_ratio, violation_count, total_requests, avg_latency_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           shear_tick_ratio = excluded.shear_tick_ratio,
           seam_tick_ratio = excluded.seam_tick_ratio,
           violation_count = excluded.violation_count,
           total_requests = excluded.total_requests,
           avg_latency_ms = excluded.avg_latency_ms`
      )
      .run(
        inv.id,
        inv.runId,
        inv.vulnId,
        inv.statement,
        inv.state,
        inv.shearTickRatio,
        inv.seamTickRatio,
        inv.violationCount,
        inv.totalRequests,
        inv.avgLatencyMs
      );
  }

  insertTick(tick: InvariantTick): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO ticks (id, run_id, invariant_id, timestamp_ms, offset_ratio, method, path, status_code, latency_ms, outcome, label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tick.id,
        tick.runId,
        tick.invariantId,
        tick.timestampMs,
        tick.offsetRatio,
        tick.method,
        tick.path,
        tick.statusCode,
        tick.latencyMs,
        tick.outcome,
        tick.label ?? null
      );
  }

  upsertFinding(f: Finding): void {
    this.db
      .prepare(
        `INSERT INTO findings (
          id, run_id, vuln_id, invariant_id, title, summary, severity, status,
          attempts, successes, verified_two_of_two, latency_ms, patch_time_ms,
          db_diff_json, waterfall_json, dom_snapshot, repro_script, evidence_dir,
          patch_proposal_json, reattack_check_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          severity = excluded.severity,
          status = excluded.status,
          attempts = excluded.attempts,
          successes = excluded.successes,
          verified_two_of_two = excluded.verified_two_of_two,
          latency_ms = excluded.latency_ms,
          patch_time_ms = excluded.patch_time_ms,
          db_diff_json = excluded.db_diff_json,
          waterfall_json = excluded.waterfall_json,
          dom_snapshot = excluded.dom_snapshot,
          repro_script = excluded.repro_script,
          evidence_dir = excluded.evidence_dir,
          patch_proposal_json = excluded.patch_proposal_json,
          reattack_check_json = excluded.reattack_check_json,
          updated_at = excluded.updated_at`
      )
      .run(
        f.id,
        f.runId,
        f.vulnId,
        f.invariantId,
        f.title,
        f.summary,
        f.severity,
        f.status,
        f.attempts,
        f.successes,
        f.verifiedTwoOfTwo ? 1 : 0,
        f.latencyMs,
        f.patchTimeMs,
        JSON.stringify(redactUnknown(f.dbDiff)),
        JSON.stringify(redactUnknown(f.waterfall)),
        f.domSnapshot,
        f.reproScript,
        f.evidenceDir,
        f.patchProposal ? JSON.stringify(f.patchProposal) : null,
        f.reAttackCheck ? JSON.stringify(f.reAttackCheck) : null,
        f.createdAt,
        f.updatedAt
      );
  }

  insertNode(node: StateNode): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO state_nodes (id, run_id, route, auth_context, simhash_hex, title, role_count, interactive_count, layer, order_index, discovered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        node.id,
        node.runId,
        node.route,
        node.authContext,
        node.simhashHex,
        node.title,
        node.roleCount,
        node.interactiveCount,
        node.layer,
        node.orderIndex,
        node.discoveredAt
      );
  }

  insertEdge(edge: StateEdge): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO state_edges (id, run_id, from_node_id, to_node_id, action_label, method, status_code, latency_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        edge.id,
        edge.runId,
        edge.fromNodeId,
        edge.toNodeId,
        edge.actionLabel,
        edge.method,
        edge.statusCode,
        edge.latencyMs
      );
  }

  insertReplayFrame(frame: ReplayFrame): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO replay_frames (id, run_id, seq, timestamp, route, actor, action, method, path, status_code, latency_ms, dom_summary, db_snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        frame.id,
        frame.runId,
        frame.seq,
        frame.timestamp,
        frame.route,
        frame.actor,
        frame.action,
        frame.method,
        frame.path,
        frame.statusCode,
        frame.latencyMs,
        frame.domSummary,
        JSON.stringify(redactUnknown(frame.dbSnapshot))
      );
  }

  insertLlmLog(log: LlmLog): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO llm_logs (id, run_id, actor, model, prompt_preview, response_preview, input_tokens, output_tokens, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        log.id,
        log.runId,
        log.actor,
        log.model,
        String(redactUnknown(log.promptPreview)),
        String(redactUnknown(log.responsePreview)),
        log.inputTokens,
        log.outputTokens,
        log.latencyMs,
        log.createdAt
      );
  }

  appendEvent(runId: string, type: TelemetryEvent['type'], payload: Record<string, unknown>): TelemetryEvent {
    const timestamp = new Date().toISOString();
    const safePayload = redactUnknown(payload) as Record<string, unknown>;
    const info = this.db
      .prepare('INSERT INTO events (run_id, type, timestamp, payload_json) VALUES (?, ?, ?, ?)')
      .run(runId, type, timestamp, JSON.stringify(safePayload));

    return {
      seq: Number(info.lastInsertRowid),
      runId,
      type,
      timestamp,
      payload: safePayload,
    };
  }

  getEventsSince(runId: string, afterSeq: number): TelemetryEvent[] {
    const rows = this.db
      .prepare('SELECT seq, run_id, type, timestamp, payload_json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 500')
      .all(runId, afterSeq) as Array<{
      seq: number;
      run_id: string;
      type: TelemetryEvent['type'];
      timestamp: string;
      payload_json: string;
    }>;

    return rows.map((r) => ({
      seq: r.seq,
      runId: r.run_id,
      type: r.type,
      timestamp: r.timestamp,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    }));
  }

  listRuns(limit = 20): RunSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(mapRunRow);
  }

  getRunDetail(runId: string): RunDetail | null {
    const runRow = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as Record<string, unknown> | undefined;
    if (!runRow) return null;

    const invRows = this.db.prepare('SELECT * FROM invariants WHERE run_id = ? ORDER BY vuln_id ASC').all(runId) as Array<Record<string, unknown>>;
    const tickRows = this.db.prepare('SELECT * FROM ticks WHERE run_id = ? ORDER BY timestamp_ms ASC').all(runId) as Array<Record<string, unknown>>;
    const findingRows = this.db.prepare('SELECT * FROM findings WHERE run_id = ? ORDER BY vuln_id ASC').all(runId) as Array<Record<string, unknown>>;
    const nodeRows = this.db.prepare('SELECT * FROM state_nodes WHERE run_id = ? ORDER BY order_index ASC').all(runId) as Array<Record<string, unknown>>;
    const edgeRows = this.db.prepare('SELECT * FROM state_edges WHERE run_id = ?').all(runId) as Array<Record<string, unknown>>;
    const frameRows = this.db.prepare('SELECT * FROM replay_frames WHERE run_id = ? ORDER BY seq ASC').all(runId) as Array<Record<string, unknown>>;
    const llmRows = this.db.prepare('SELECT * FROM llm_logs WHERE run_id = ? ORDER BY created_at ASC').all(runId) as Array<Record<string, unknown>>;
    const latestSeqRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) as s FROM events WHERE run_id = ?').get(runId) as { s: number };

    return {
      run: mapRunRow(runRow),
      invariants: invRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        vulnId: String(r.vuln_id),
        statement: String(r.statement),
        state: r.state as InvariantLine['state'],
        shearTickRatio: r.shear_tick_ratio === null ? null : Number(r.shear_tick_ratio),
        seamTickRatio: r.seam_tick_ratio === null ? null : Number(r.seam_tick_ratio),
        violationCount: Number(r.violation_count),
        totalRequests: Number(r.total_requests),
        avgLatencyMs: r.avg_latency_ms === null ? null : Number(r.avg_latency_ms),
      })),
      ticks: tickRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        invariantId: String(r.invariant_id),
        timestampMs: Number(r.timestamp_ms),
        offsetRatio: Number(r.offset_ratio),
        method: String(r.method),
        path: String(r.path),
        statusCode: Number(r.status_code),
        latencyMs: Number(r.latency_ms),
        outcome: r.outcome as InvariantTick['outcome'],
        label: r.label ? String(r.label) : undefined,
      })),
      findings: findingRows.map(mapFindingRow),
      nodes: nodeRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        route: String(r.route),
        authContext: String(r.auth_context),
        simhashHex: String(r.simhash_hex),
        title: String(r.title),
        roleCount: Number(r.role_count),
        interactiveCount: Number(r.interactive_count),
        layer: Number(r.layer),
        orderIndex: Number(r.order_index),
        discoveredAt: String(r.discovered_at),
      })),
      edges: edgeRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        fromNodeId: String(r.from_node_id),
        toNodeId: String(r.to_node_id),
        actionLabel: String(r.action_label),
        method: String(r.method),
        statusCode: Number(r.status_code),
        latencyMs: Number(r.latency_ms),
      })),
      replayFrames: frameRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        seq: Number(r.seq),
        timestamp: String(r.timestamp),
        route: String(r.route),
        actor: String(r.actor),
        action: String(r.action),
        method: String(r.method),
        path: String(r.path),
        statusCode: Number(r.status_code),
        latencyMs: Number(r.latency_ms),
        domSummary: String(r.dom_summary),
        dbSnapshot: JSON.parse(String(r.db_snapshot_json)) as Record<string, unknown>,
      })),
      llmLogs: llmRows.map((r) => ({
        id: String(r.id),
        runId: String(r.run_id),
        actor: String(r.actor),
        model: String(r.model),
        promptPreview: String(r.prompt_preview),
        responsePreview: String(r.response_preview),
        inputTokens: r.input_tokens === null ? null : Number(r.input_tokens),
        outputTokens: r.output_tokens === null ? null : Number(r.output_tokens),
        latencyMs: Number(r.latency_ms),
        createdAt: String(r.created_at),
      })),
      latestSeq: latestSeqRow.s,
    };
  }

  /**
   * Read-only SELECT query execution for the Audit Drawer, enforcing SELECT-only,
   * row cap (max 100 rows), and full secret redaction.
   */
  executeAuditSelect(targetDbPath: string, rawSql: string): { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean } {
    const trimmed = rawSql.trim().replace(/;+\s*$/, '');
    if (!/^select\s+/i.test(trimmed)) {
      throw new Error('Only read-only SELECT queries are permitted in the audit viewer.');
    }
    if (trimmed.includes(';')) {
      throw new Error('Multiple SQL statements are not allowed.');
    }
    if (/\b(insert|update|delete|drop|alter|create|attach|detach|pragma|replace|vacuum)\b/i.test(trimmed)) {
      throw new Error('Mutating or schema-modifying keywords are blocked.');
    }

    const hasLimit = /\blimit\s+\d+/i.test(trimmed);
    const boundedSql = hasLimit ? trimmed : `${trimmed} LIMIT 100`;

    const roDb = new DatabaseSync(targetDbPath, { readOnly: true });
    try {
      const stmt = roDb.prepare(boundedSql);
      const rawRows = stmt.all() as Record<string, unknown>[];
      const truncated = rawRows.length >= 100;
      const safeRows = rawRows.slice(0, 100).map((row) => redactUnknown(row) as Record<string, unknown>);
      const columns = safeRows.length > 0 ? Object.keys(safeRows[0]) : [];
      return { columns, rows: safeRows, truncated };
    } finally {
      roDb.close();
    }
  }
}

function mapRunRow(r: Record<string, unknown>): RunSummary {
  return {
    id: String(r.id),
    targetUrl: String(r.target_url),
    isSandbox: Boolean(r.is_sandbox),
    ownershipVerified: Boolean(r.ownership_verified),
    ownershipMethod: String(r.ownership_method),
    status: r.status as RunStatus,
    startedAt: String(r.started_at),
    completedAt: r.completed_at ? String(r.completed_at) : null,
    totalDurationMs: r.total_duration_ms === null ? null : Number(r.total_duration_ms),
    avgLatencyMs: r.avg_latency_ms === null ? null : Number(r.avg_latency_ms),
    errorMessage: r.error_message ? String(r.error_message) : null,
  };
}

function mapFindingRow(r: Record<string, unknown>): Finding {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    vulnId: String(r.vuln_id),
    invariantId: String(r.invariant_id),
    title: String(r.title),
    summary: String(r.summary),
    severity: r.severity as Finding['severity'],
    status: r.status as Finding['status'],
    attempts: Number(r.attempts),
    successes: Number(r.successes),
    verifiedTwoOfTwo: Boolean(r.verified_two_of_two),
    latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
    patchTimeMs: r.patch_time_ms === null ? null : Number(r.patch_time_ms),
    dbDiff: JSON.parse(String(r.db_diff_json)),
    waterfall: JSON.parse(String(r.waterfall_json)),
    domSnapshot: r.dom_snapshot ? String(r.dom_snapshot) : null,
    reproScript: r.repro_script ? String(r.repro_script) : null,
    evidenceDir: r.evidence_dir ? String(r.evidence_dir) : null,
    patchProposal: r.patch_proposal_json ? JSON.parse(String(r.patch_proposal_json)) : null,
    reAttackCheck: r.reattack_check_json ? JSON.parse(String(r.reattack_check_json)) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
