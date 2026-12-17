import React from 'react';
import type { Finding } from '../types.ts';

interface FindingsListProps {
  findings: Finding[];
  selectedFindingId: string | null;
  onSelectFinding: (id: string) => void;
  runStatus: string;
  errorMessage: string | null;
}

function statusDescriptor(status: Finding['status']): { label: string; shape: string; color: string } {
  switch (status) {
    case 'confirmed':
      return { label: 'Confirmed', shape: '┐└', color: 'var(--rupture)' };
    case 'patch_pending':
      return { label: 'Diff ready', shape: '┐└', color: 'var(--probe)' };
    case 'patching':
      return { label: 'Patching', shape: '┄┄', color: 'var(--probe)' };
    case 'verified':
      return { label: 'Verified', shape: '─┼─', color: 'var(--sealed)' };
    case 'rolled_back':
      return { label: 'Rolled back', shape: '┐└', color: 'var(--rupture)' };
    case 'unconfirmed':
      return { label: 'Unconfirmed', shape: '──', color: 'var(--muted)' };
    default:
      return { label: 'Probing', shape: '┄┄', color: 'var(--probe)' };
  }
}

export const FindingsList: React.FC<FindingsListProps> = ({
  findings,
  selectedFindingId,
  onSelectFinding,
  runStatus,
  errorMessage,
}) => {
  return (
    <aside
      className="panel-surface flex flex-col min-h-0 overflow-hidden"
      aria-label="Findings list"
      data-testid="findings-pane"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--rule)] shrink-0">
        <h2 className="text-[15px] font-semibold">Findings</h2>
        <span className="text-[13px] text-[var(--muted)] tabular">J / K</span>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--rule)]">
        {errorMessage && (
          <div className="p-4 text-[13px]" style={{ color: 'var(--rupture)' }}>
            Run failed: {errorMessage}
          </div>
        )}

        {findings.length === 0 && !errorMessage && (
          <div className="p-4 text-[13px] text-[var(--muted)] leading-relaxed">
            {runStatus === 'idle'
              ? 'No run yet. Start an attack on the sandbox.'
              : runStatus === 'mapping'
              ? 'Mapping routes and auth states with Playwright...'
              : 'Running parallel attacks and 2-of-2 verification...'}
          </div>
        )}

        {findings.map((f) => {
          const isSelected = f.id === selectedFindingId;
          const st = statusDescriptor(f.status);
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelectFinding(f.id)}
              aria-current={isSelected ? 'true' : undefined}
              className={`w-full text-left px-4 py-3 transition-colors duration-150 block ${
                isSelected ? 'bg-[var(--surface-alt)]' : 'hover:bg-[var(--surface-alt)]/60'
              }`}
              style={{
                boxShadow: isSelected ? 'inset 0 0 0 1px var(--survey)' : undefined,
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[12px] mb-1">
                <span className="font-mono-code text-[var(--muted)]">
                  {f.vulnId} · {f.severity}
                </span>
                <span className="flex items-center gap-1.5 font-medium whitespace-nowrap" style={{ color: st.color }}>
                  <span className="font-mono-code" aria-hidden="true">
                    {st.shape}
                  </span>
                  <span>{st.label}</span>
                </span>
              </div>
              <div className="text-[14px] font-semibold leading-snug text-[var(--ink)]">
                {f.title}
              </div>
              <div className="mt-1.5 flex items-center gap-3 text-[12px] text-[var(--muted)] tabular">
                <span>
                  Repro {f.successes}/{f.attempts}
                </span>
                {f.latencyMs !== null && <span>{f.latencyMs.toFixed(1)} ms</span>}
                {f.patchTimeMs !== null && <span>Fixed {(f.patchTimeMs / 1000).toFixed(1)} s</span>}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
};
