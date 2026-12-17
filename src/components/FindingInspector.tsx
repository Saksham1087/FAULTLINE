import React, { useState } from 'react';
import { Check, Copy, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import type { Finding } from '../types.ts';

interface FindingInspectorProps {
  finding: Finding | null;
  activeSubTab: 'evidence' | 'fix';
  onChangeSubTab: (tab: 'evidence' | 'fix') => void;
  onProposeFix: (findingId: string) => Promise<void>;
  onApproveFix: (findingId: string) => Promise<void>;
  onReverify: (findingId: string) => Promise<void>;
  busyAction: string | null;
}

export const FindingInspector: React.FC<FindingInspectorProps> = ({
  finding,
  activeSubTab,
  onChangeSubTab,
  onProposeFix,
  onApproveFix,
  onReverify,
  busyAction,
}) => {
  const [copiedRepro, setCopiedRepro] = useState(false);

  if (!finding) {
    return (
      <aside
        className="panel-surface flex flex-col min-h-0"
        aria-label="Selected finding"
        data-testid="inspector-pane"
      >
        <div className="px-4 py-2.5 border-b border-[var(--rule)]">
          <h2 className="text-[15px] font-semibold">Selected finding</h2>
        </div>
        <div className="p-4 text-[13px] text-[var(--muted)]">
          Select a finding to inspect its database diff, request waterfall, repro script, and surgical patch.
        </div>
      </aside>
    );
  }

  const maxOffset = Math.max(
    1,
    ...finding.waterfall.map((w) => w.startOffsetMs + w.durationMs)
  );

  const handleCopyRepro = async () => {
    if (!finding.reproScript) return;
    try {
      await navigator.clipboard.writeText(finding.reproScript);
      setCopiedRepro(true);
      setTimeout(() => setCopiedRepro(false), 1800);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <aside
      className="panel-surface flex flex-col min-h-0 overflow-hidden"
      aria-label="Selected finding"
      data-testid="inspector-pane"
    >
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--rule)] shrink-0">
        <div className="flex items-center gap-4" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'evidence'}
            onClick={() => onChangeSubTab('evidence')}
            className={`text-[14px] py-1 font-medium whitespace-nowrap ${
              activeSubTab === 'evidence'
                ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            Evidence
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'fix'}
            onClick={() => onChangeSubTab('fix')}
            className={`text-[14px] py-1 font-medium whitespace-nowrap ${
              activeSubTab === 'fix'
                ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            Fix review (P)
          </button>
        </div>

        <button
          type="button"
          onClick={() => void onReverify(finding.id)}
          disabled={busyAction !== null}
          className="control-radius px-2.5 py-1 text-[12px] border border-[var(--rule)] hover:border-[var(--ink)] disabled:opacity-50 whitespace-nowrap"
          title="Re-verify 2 of 2 (R)"
        >
          {busyAction === 'reverify' ? 'Verifying...' : 'Re-verify (R)'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        <div>
          <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--muted)] mb-1">
            <span className="font-mono-code">
              {finding.vulnId} · {finding.severity}
            </span>
            <span className="tabular">
              Verified {finding.successes}/{finding.attempts}
            </span>
          </div>
          <h3 className="text-[18px] font-bold leading-snug">{finding.title}</h3>
          <p className="text-[13px] text-[var(--muted)] mt-1.5 leading-relaxed">{finding.summary}</p>
        </div>

        {activeSubTab === 'evidence' ? (
          <>
            {/* Database Before & After */}
            <div>
              <h4 className="text-[13px] font-semibold mb-2">Database before and after</h4>
              {finding.dbDiff.length === 0 ? (
                <div className="text-[13px] text-[var(--muted)]">No database changes recorded.</div>
              ) : (
                <div className="border border-[var(--rule)] overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--rule)] bg-[var(--surface-alt)] text-[var(--muted)]">
                        <th className="p-2 font-medium">Table / Key</th>
                        <th className="p-2 font-medium">Before</th>
                        <th className="p-2 font-medium">After</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--rule)] font-mono-code">
                      {finding.dbDiff.map((row, idx) => (
                        <tr key={`${row.table}-${row.key}-${idx}`}>
                          <td className="p-2 align-top whitespace-nowrap">
                            {row.table}:{row.key}
                          </td>
                          <td className="p-2 align-top text-[var(--muted)] whitespace-pre-wrap">
                            {row.before
                              ? Object.entries(row.before)
                                  .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
                                  .join('\n')
                              : 'null'}
                          </td>
                          <td className="p-2 align-top text-[var(--rupture)] whitespace-pre-wrap">
                            {row.after
                              ? Object.entries(row.after)
                                  .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
                                  .join('\n')
                              : 'null'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Request Waterfall */}
            <div>
              <h4 className="text-[13px] font-semibold mb-2">
                Request waterfall ({finding.waterfall.length})
              </h4>
              <div className="border border-[var(--rule)] divide-y divide-[var(--rule)]">
                {finding.waterfall.map((w) => {
                  const leftPct = (w.startOffsetMs / maxOffset) * 100;
                  const widthPct = Math.max(4, (w.durationMs / maxOffset) * 100);
                  return (
                    <div key={w.id} className="p-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2 font-mono-code">
                        <span className="truncate">
                          {w.method} {w.url}
                        </span>
                        <span className="tabular shrink-0">
                          {w.status} · {w.durationMs.toFixed(1)} ms
                        </span>
                      </div>
                      <div className="mt-1 h-2 bg-[var(--canvas)] relative">
                        <div
                          className="h-full"
                          style={{
                            marginLeft: `${Math.min(95, leftPct)}%`,
                            width: `${Math.min(100 - Math.min(95, leftPct), widthPct)}%`,
                            backgroundColor: w.status >= 400 ? 'var(--sealed)' : 'var(--rupture)',
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Repro Script */}
            {finding.reproScript && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-[13px] font-semibold">
                    Repro script (repro_{finding.vulnId.toLowerCase()}.test.ts)
                  </h4>
                  <button
                    type="button"
                    onClick={() => void handleCopyRepro()}
                    className="control-radius px-2 py-1 text-[12px] border border-[var(--rule)] inline-flex items-center gap-1"
                  >
                    {copiedRepro ? <Check size={13} strokeWidth={1.5} /> : <Copy size={13} strokeWidth={1.5} />}
                    <span>{copiedRepro ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="border border-[var(--rule)] bg-[var(--canvas)] p-2.5 font-mono-code text-[11px] overflow-x-auto max-h-48 leading-relaxed m-0">
                  {finding.reproScript}
                </pre>
              </div>
            )}

            {/* DOM Snapshot */}
            {finding.domSnapshot && (
              <details className="border border-[var(--rule)]">
                <summary className="px-3 py-2 text-[13px] font-semibold cursor-pointer bg-[var(--surface-alt)]">
                  Captured DOM snapshot
                </summary>
                <pre className="p-2.5 font-mono-code text-[11px] overflow-x-auto max-h-44 m-0 bg-[var(--canvas)]">
                  {finding.domSnapshot}
                </pre>
              </details>
            )}
          </>
        ) : (
          /* Fix Review Tab */
          <div className="space-y-4">
            {!finding.patchProposal ? (
              <div className="border border-[var(--rule)] p-4 space-y-3 bg-[var(--canvas)]/50">
                <div className="text-[13px]">
                  Surgeon reads the verified evidence and target source to synthesize a minimal diff plus regression test. Nothing is applied without your approval.
                </div>
                <button
                  type="button"
                  onClick={() => void onProposeFix(finding.id)}
                  disabled={busyAction !== null}
                  className="control-radius px-4 py-2 text-[13px] font-semibold text-white inline-flex items-center gap-2 disabled:opacity-50"
                  style={{ backgroundColor: 'var(--ink)' }}
                >
                  <Wrench size={15} strokeWidth={1.5} />
                  <span>{busyAction === 'propose' ? 'Synthesizing diff...' : 'Generate fix diff'}</span>
                </button>
              </div>
            ) : (
              <>
                <div className="border border-[var(--rule)] p-3 bg-[var(--canvas)]/50">
                  <div className="text-[12px] text-[var(--muted)] font-mono-code mb-1">
                    {finding.patchProposal.filePath} · {finding.patchProposal.model} ·{' '}
                    {finding.patchProposal.generationLatencyMs.toFixed(0)} ms
                  </div>
                  <div className="text-[13px] leading-relaxed">{finding.patchProposal.reason}</div>
                </div>

                {/* Side-by-side Diff */}
                <div>
                  <h4 className="text-[13px] font-semibold mb-2">Side-by-side diff</h4>
                  <div className="grid grid-cols-1 gap-2 border border-[var(--rule)]">
                    <div className="p-2.5 bg-[var(--canvas)] border-b border-[var(--rule)]">
                      <div className="text-[12px] font-medium mb-1" style={{ color: 'var(--rupture)' }}>
                        Original (vulnerable)
                      </div>
                      <pre className="font-mono-code text-[11px] overflow-x-auto max-h-40 m-0 leading-relaxed">
                        {finding.patchProposal.originalSnippet}
                      </pre>
                    </div>
                    <div className="p-2.5 bg-[var(--canvas)]">
                      <div className="text-[12px] font-medium mb-1" style={{ color: 'var(--sealed)' }}>
                        Patched (proposed)
                      </div>
                      <pre className="font-mono-code text-[11px] overflow-x-auto max-h-44 m-0 leading-relaxed">
                        {finding.patchProposal.patchedSnippet}
                      </pre>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    data-testid="approve-fix-btn"
                    onClick={() => void onApproveFix(finding.id)}
                    disabled={busyAction !== null || finding.status === 'verified'}
                    className="control-radius px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                    style={{
                      backgroundColor: finding.status === 'verified' ? 'var(--sealed)' : 'var(--ink)',
                    }}
                  >
                    {busyAction === 'approve'
                      ? 'Applying in worktree & re-attacking...'
                      : finding.status === 'verified'
                      ? 'Patch verified'
                      : 'Approve and re-attack'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onProposeFix(finding.id)}
                    disabled={busyAction !== null}
                    className="control-radius px-3 py-2 text-[13px] border border-[var(--rule)] hover:border-[var(--ink)] disabled:opacity-50"
                  >
                    Regenerate
                  </button>
                </div>

                {finding.reAttackCheck && (
                  <div className="border border-[var(--rule)] p-3 space-y-2.5">
                    <div className="flex items-center justify-between text-[13px] font-semibold">
                      <span>Re-attack verification</span>
                      <span className="tabular font-normal text-[var(--muted)]">
                        {(finding.reAttackCheck.patchDurationMs / 1000).toFixed(2)} s
                      </span>
                    </div>

                    {finding.reAttackCheck.rolledBack && (
                      <div className="text-[13px] font-medium" style={{ color: 'var(--rupture)' }}>
                        Exploit still works. The change was rolled back.
                      </div>
                    )}

                    <div className="flex items-start gap-2 text-[13px]">
                      {finding.reAttackCheck.exploitBlocked ? (
                        <ShieldCheck size={16} strokeWidth={1.5} style={{ color: 'var(--sealed)' }} className="mt-0.5 shrink-0" />
                      ) : (
                        <ShieldAlert size={16} strokeWidth={1.5} style={{ color: 'var(--rupture)' }} className="mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="font-semibold">
                          Exploit blocked: {finding.reAttackCheck.exploitBlocked ? 'Passed' : 'Failed'}
                        </div>
                        <div className="text-[12px] text-[var(--muted)]">{finding.reAttackCheck.exploitDetails}</div>
                      </div>
                    </div>

                    <div className="flex items-start gap-2 text-[13px]">
                      {finding.reAttackCheck.legitimateUsePassed ? (
                        <ShieldCheck size={16} strokeWidth={1.5} style={{ color: 'var(--sealed)' }} className="mt-0.5 shrink-0" />
                      ) : (
                        <ShieldAlert size={16} strokeWidth={1.5} style={{ color: 'var(--rupture)' }} className="mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="font-semibold">
                          Legitimate use passed: {finding.reAttackCheck.legitimateUsePassed ? 'Passed' : 'Failed'}
                        </div>
                        <div className="text-[12px] text-[var(--muted)]">{finding.reAttackCheck.legitimateDetails}</div>
                      </div>
                    </div>

                    {finding.reAttackCheck.worktreePath && (
                      <div className="text-[11px] font-mono-code text-[var(--muted)] break-all pt-1 border-t border-[var(--rule)]">
                        Active worktree: {finding.reAttackCheck.worktreePath}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
