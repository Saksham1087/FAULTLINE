import React, { useState } from 'react';
import { Database, Play, Terminal, X } from 'lucide-react';
import type { LlmLog, TelemetryEvent } from '../types.ts';

interface AuditDrawerProps {
  open: boolean;
  onClose: () => void;
  events: TelemetryEvent[];
  llmLogs: LlmLog[];
}

const PRESET_QUERIES: Array<{ label: string; db: 'sandbox' | 'ledger'; sql: string }> = [
  { label: 'Coupons', db: 'sandbox', sql: 'SELECT code, discount_amount, max_uses, used_count FROM coupons' },
  { label: 'Users (redacted tokens)', db: 'sandbox', sql: 'SELECT id, name, credit_balance, api_token FROM users' },
  { label: 'Orders', db: 'sandbox', sql: 'SELECT id, user_id, product_name, total_amount, status FROM orders' },
  { label: 'Refunds', db: 'sandbox', sql: 'SELECT id, order_id, issued_to_user_id, amount, reason FROM refunds' },
  { label: 'LLM telemetry', db: 'ledger', sql: 'SELECT actor, model, input_tokens, output_tokens, latency_ms, response_preview, created_at FROM llm_logs ORDER BY created_at DESC' },
  { label: 'Findings', db: 'ledger', sql: 'SELECT vuln_id, title, status, attempts, successes, patch_time_ms FROM findings ORDER BY vuln_id' },
];

export const AuditDrawer: React.FC<AuditDrawerProps> = ({ open, onClose, events, llmLogs }) => {
  const [tab, setTab] = useState<'stream' | 'db'>('stream');
  const [database, setDatabase] = useState<'sandbox' | 'ledger'>('sandbox');
  const [sql, setSql] = useState<string>('SELECT code, discount_amount, max_uses, used_count FROM coupons');
  const [queryResult, setQueryResult] = useState<{
    columns: string[];
    rows: Record<string, unknown>[];
    truncated: boolean;
  } | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [runningQuery, setRunningQuery] = useState(false);

  if (!open) return null;

  const runQuery = async (targetDb = database, targetSql = sql) => {
    setRunningQuery(true);
    setQueryError(null);
    try {
      const res = await fetch('/api/audit/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ database: targetDb, sql: targetSql }),
      });
      const data = await res.json();
      if (!res.ok) {
        setQueryError(data.error || 'Query rejected');
        setQueryResult(null);
      } else {
        setQueryResult(data);
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setRunningQuery(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="dialog"
      aria-modal="true"
      aria-label="Audit drawer"
      data-testid="audit-drawer"
    >
      <div className="w-full max-w-[680px] h-full bg-[var(--surface)] border-l border-[var(--rule)] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--rule)]">
          <div className="flex items-center gap-4">
            <h2 className="text-[15px] font-bold">Audit ledger</h2>
            <div className="flex items-center gap-3" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'stream'}
                onClick={() => setTab('stream')}
                className={`text-[13px] py-1 inline-flex items-center gap-1.5 font-medium ${
                  tab === 'stream'
                    ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                    : 'text-[var(--muted)]'
                }`}
              >
                <Terminal size={14} strokeWidth={1.5} />
                <span>Event stream ({events.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'db'}
                onClick={() => setTab('db')}
                className={`text-[13px] py-1 inline-flex items-center gap-1.5 font-medium ${
                  tab === 'db'
                    ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                    : 'text-[var(--muted)]'
                }`}
              >
                <Database size={14} strokeWidth={1.5} />
                <span>Database (SELECT only)</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close audit drawer"
            className="control-radius p-1.5 border border-[var(--rule)] hover:border-[var(--ink)]"
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        {tab === 'stream' ? (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {llmLogs.length > 0 && (
              <div>
                <h3 className="text-[13px] font-semibold mb-2">Live LLM calls (measured tokens & latency)</h3>
                <div className="border border-[var(--rule)] divide-y divide-[var(--rule)]">
                  {llmLogs.map((log) => (
                    <div key={log.id} className="p-2.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2 font-mono-code">
                        <span className="font-semibold">{log.actor} · {log.model}</span>
                        <span className="tabular text-[var(--muted)]">
                          {log.inputTokens !== null ? `${log.inputTokens} in / ` : ''}
                          {log.outputTokens !== null ? `${log.outputTokens} out tok · ` : ''}
                          {log.latencyMs.toFixed(1)} ms
                        </span>
                      </div>
                      <div className="text-[var(--muted)] mt-1 truncate">Prompt: {log.promptPreview}</div>
                      <div className="mt-0.5 break-words">Response: {log.responsePreview}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="text-[13px] font-semibold mb-2">Telemetry sequence log</h3>
              {events.length === 0 ? (
                <div className="text-[13px] text-[var(--muted)]">No telemetry events recorded yet.</div>
              ) : (
                <div className="border border-[var(--rule)] divide-y divide-[var(--rule)] font-mono-code text-[11px]">
                  {[...events].reverse().slice(0, 120).map((ev) => (
                    <div key={`${ev.runId}-${ev.seq}`} className="p-2">
                      <div className="flex items-center justify-between text-[var(--muted)]">
                        <span>
                          #{ev.seq} {ev.type}
                        </span>
                        <span className="tabular">{ev.timestamp.slice(11, 23)}</span>
                      </div>
                      <div className="mt-0.5 break-all text-[var(--ink)]">
                        {JSON.stringify(ev.payload).slice(0, 260)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="audit-db-select" className="text-[13px] font-medium">
                Target DB:
              </label>
              <select
                id="audit-db-select"
                value={database}
                onChange={(e) => setDatabase(e.target.value as 'sandbox' | 'ledger')}
                className="control-radius text-[13px] px-2.5 py-1 bg-[var(--canvas)] border border-[var(--rule)]"
              >
                <option value="sandbox">NovaMart Sandbox (novamart.db)</option>
                <option value="ledger">FAULTLINE Ledger (faultline-ledger.db)</option>
              </select>
              <span className="text-[12px] text-[var(--muted)]">
                Read-only · max 100 rows · secrets masked
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {PRESET_QUERIES.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setDatabase(p.db);
                    setSql(p.sql);
                    void runQuery(p.db, p.sql);
                  }}
                  className="control-radius px-2.5 py-1 text-[12px] border border-[var(--rule)] hover:border-[var(--ink)]"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <textarea
                aria-label="Read-only SQL SELECT query"
                value={sql}
                onChange={(e) => setSql(e.target.value)}
                rows={2}
                className="control-radius flex-1 font-mono-code text-[12px] p-2 bg-[var(--canvas)] border border-[var(--rule)]"
              />
              <button
                type="button"
                data-testid="audit-run-query-btn"
                onClick={() => void runQuery()}
                disabled={runningQuery}
                className="control-radius px-3.5 py-2 text-[13px] font-semibold text-white inline-flex items-center gap-1.5 self-start whitespace-nowrap"
                style={{ backgroundColor: 'var(--ink)', color: 'var(--surface)' }}
              >
                <Play size={14} strokeWidth={1.5} />
                <span>{runningQuery ? 'Running...' : 'Run SELECT'}</span>
              </button>
            </div>

            {queryError && (
              <div className="border border-[var(--rupture)] p-2.5 text-[13px]" style={{ color: 'var(--rupture)' }}>
                {queryError}
              </div>
            )}

            {queryResult && (
              <div className="border border-[var(--rule)] overflow-x-auto">
                {queryResult.rows.length === 0 ? (
                  <div className="p-3 text-[13px] text-[var(--muted)]">Query returned 0 rows.</div>
                ) : (
                  <table className="w-full text-left border-collapse font-mono-code text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--rule)] bg-[var(--surface-alt)]">
                        {queryResult.columns.map((col) => (
                          <th key={col} className="p-2 font-semibold whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--rule)]">
                      {queryResult.rows.map((row, idx) => (
                        <tr key={idx}>
                          {queryResult.columns.map((col) => (
                            <td key={col} className="p-2 whitespace-nowrap">
                              {row[col] === null ? 'null' : String(row[col])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
