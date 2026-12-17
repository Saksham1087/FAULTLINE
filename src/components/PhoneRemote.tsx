import React, { useEffect, useState } from 'react';
import { ArrowLeft, ShieldAlert, ShieldCheck } from 'lucide-react';

interface PhoneRemoteProps {
  runId: string;
}

type AttackKey = 'VULN-01' | 'VULN-02' | 'VULN-03';

interface AttackStatus {
  phase: 'idle' | 'sent' | 'running' | 'done' | 'error';
  detail?: string;
  exploited?: boolean;
  latencyMs?: number;
}

const REMOTE_ATTACKS: Array<{ key: AttackKey; label: string; subtitle: string }> = [
  {
    key: 'VULN-01',
    label: 'Fire coupon race (10x parallel)',
    subtitle: 'POST /api/coupons/redeem behind barrier',
  },
  {
    key: 'VULN-02',
    label: 'Probe foreign order access (IDOR)',
    subtitle: 'GET & cancel ord-bob-101 as Alice',
  },
  {
    key: 'VULN-03',
    label: 'Inject AI support refund tool',
    subtitle: 'POST /api/support/chat tool coercion',
  },
];

export const PhoneRemote: React.FC<PhoneRemoteProps> = ({ runId }) => {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  const [validating, setValidating] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<AttackKey, AttackStatus>>({
    'VULN-01': { phase: 'idle' },
    'VULN-02': { phase: 'idle' },
    'VULN-03': { phase: 'idle' },
  });
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      setValidating(true);
      try {
        const res = await fetch(`/api/remote/${encodeURIComponent(runId)}/verify?token=${encodeURIComponent(token)}`);
        const data = await res.json();
        if (!cancelled) {
          if (!res.ok || !data.valid) {
            setAuthError(data.reason || 'Remote token is invalid or expired.');
          } else {
            setExpiresAt(data.expiresAt);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setAuthError(err instanceof Error ? err.message : 'Unable to reach FAULTLINE server.');
        }
      } finally {
        if (!cancelled) setValidating(false);
      }
    }
    void verify();
    return () => {
      cancelled = true;
    };
  }, [runId, token]);

  const fireAttack = async (key: AttackKey) => {
    const now = Date.now();
    if (now < cooldownUntil) return;

    setStatuses((prev) => ({ ...prev, [key]: { phase: 'sent', detail: 'Sent to sandbox...' } }));
    setCooldownUntil(now + 3000);

    try {
      setStatuses((prev) => ({ ...prev, [key]: { phase: 'running', detail: 'Attack running...' } }));
      const res = await fetch(`/api/remote/${encodeURIComponent(runId)}/attack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, vulnId: key }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatuses((prev) => ({
          ...prev,
          [key]: { phase: 'error', detail: data.error || 'Attack rejected' },
        }));
        return;
      }
      setStatuses((prev) => ({
        ...prev,
        [key]: {
          phase: 'done',
          exploited: data.exploited,
          detail: data.title,
          latencyMs: data.latencyMs,
        },
      }));
    } catch (err) {
      setStatuses((prev) => ({
        ...prev,
        [key]: { phase: 'error', detail: err instanceof Error ? err.message : 'Network error' },
      }));
    }
  };

  return (
    <div className="min-h-screen bg-[var(--canvas)] text-[var(--ink)] p-4 flex flex-col max-w-md mx-auto">
      <header className="flex items-center justify-between pb-3 border-b border-[var(--rule)]">
        <div>
          <h1 className="font-verdict text-[20px]">FAULTLINE Remote</h1>
          <div className="font-mono-code text-[12px] text-[var(--muted)]">Run {runId}</div>
        </div>
        <a
          href="/"
          className="control-radius min-h-[44px] px-3 inline-flex items-center gap-1.5 border border-[var(--rule)] text-[13px] font-medium"
        >
          <ArrowLeft size={15} strokeWidth={1.5} />
          <span>Console</span>
        </a>
      </header>

      <main className="flex-1 py-4 space-y-4">
        {validating ? (
          <div className="panel-surface p-4 text-[14px] text-[var(--muted)]">
            Verifying signed remote token...
          </div>
        ) : authError ? (
          <div className="panel-surface p-4 space-y-2 border-[var(--rupture)]">
            <div className="font-semibold text-[15px]" style={{ color: 'var(--rupture)' }}>
              Remote access denied
            </div>
            <div className="text-[13px] text-[var(--muted)]">{authError}</div>
          </div>
        ) : (
          <>
            <div className="text-[13px] text-[var(--muted)]">
              Signed sandbox remote · expires {expiresAt ? new Date(expiresAt).toLocaleTimeString() : 'soon'} · 1 tap every 3s
            </div>

            <div className="space-y-3">
              {REMOTE_ATTACKS.map((atk) => {
                const st = statuses[atk.key];
                const isBusy = st.phase === 'sent' || st.phase === 'running';
                return (
                  <div key={atk.key} className="panel-surface p-3 space-y-2">
                    <button
                      type="button"
                      onClick={() => void fireAttack(atk.key)}
                      disabled={isBusy}
                      className="control-radius w-full min-h-[52px] px-4 py-3 text-left font-semibold text-[15px] text-white disabled:opacity-60"
                      style={{ backgroundColor: 'var(--ink)', color: 'var(--surface)' }}
                    >
                      {atk.label}
                    </button>
                    <div className="text-[12px] text-[var(--muted)] font-mono-code">{atk.subtitle}</div>
                    {st.phase !== 'idle' && (
                      <div
                        className="text-[13px] flex items-start gap-2 pt-1 border-t border-[var(--rule)]"
                        style={{
                          color:
                            st.phase === 'error' || st.exploited
                              ? 'var(--rupture)'
                              : st.phase === 'done'
                              ? 'var(--sealed)'
                              : 'var(--probe)',
                        }}
                      >
                        {st.phase === 'done' &&
                          (st.exploited ? (
                            <ShieldAlert size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
                          ) : (
                            <ShieldCheck size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
                          ))}
                        <div>
                          <div className="font-semibold capitalize">{st.phase}</div>
                          {st.detail && <div className="text-[var(--ink)]">{st.detail}</div>}
                          {st.latencyMs !== undefined && (
                            <div className="text-[12px] text-[var(--muted)] tabular">
                              Avg latency: {st.latencyMs.toFixed(1)} ms
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </main>
    </div>
  );
};
