import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HeaderBar } from './components/HeaderBar.tsx';
import { FindingsList } from './components/FindingsList.tsx';
import { InvariantCanvas } from './components/InvariantCanvas.tsx';
import { StateMapAndReplay } from './components/StateMapAndReplay.tsx';
import { FindingInspector } from './components/FindingInspector.tsx';
import { AuditDrawer } from './components/AuditDrawer.tsx';
import { PhoneRemote } from './components/PhoneRemote.tsx';
import { ShortcutsModal } from './components/ShortcutsModal.tsx';
import type {
  Finding,
  InvariantLine,
  InvariantTick,
  LlmLog,
  ReplayFrame,
  RunSummary,
  StateEdge,
  StateNode,
  TargetVerifyResult,
  TelemetryEvent,
} from './types.ts';

function getRemoteRunIdFromPath(): string | null {
  const match = /^\/remote\/([^/]+)$/.exec(window.location.pathname);
  return match ? decodeURIComponent(match[1]) : null;
}

export default function App() {
  const remoteRunId = getRemoteRunIdFromPath();

  const [darkMode, setDarkMode] = useState(false);
  const [targetUrl, setTargetUrl] = useState('http://127.0.0.1:3001');
  const [verifyResult, setVerifyResult] = useState<TargetVerifyResult | null>(null);

  const [run, setRun] = useState<RunSummary | null>(null);
  const [invariants, setInvariants] = useState<InvariantLine[]>([]);
  const [ticks, setTicks] = useState<InvariantTick[]>([]);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [nodes, setNodes] = useState<StateNode[]>([]);
  const [edges, setEdges] = useState<StateEdge[]>([]);
  const [replayFrames, setReplayFrames] = useState<ReplayFrame[]>([]);
  const [llmLogs, setLlmLogs] = useState<LlmLog[]>([]);
  const [events, setEvents] = useState<TelemetryEvent[]>([]);

  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'evidence' | 'fix'>('evidence');
  const [auditOpen, setAuditOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [stageMode, setStageMode] = useState(false);
  const [showSandboxSplit, setShowSandboxSplit] = useState(false);

  const [starting, setStarting] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [remoteLinkModal, setRemoteLinkModal] = useState<{ url: string; expiresAt: string } | null>(null);

  const [disconnectedAt, setDisconnectedAt] = useState<string | null>(null);
  const latestSeqRef = useRef<number>(0);

  // Sync dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const verifyTarget = useCallback(async (urlToCheck = targetUrl) => {
    try {
      const res = await fetch('/api/targets/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUrl: urlToCheck }),
      });
      const data = (await res.json()) as TargetVerifyResult;
      setVerifyResult(data);
    } catch {
      // ignore transient check failure
    }
  }, [targetUrl]);

  useEffect(() => {
    if (!remoteRunId) {
      void verifyTarget('http://127.0.0.1:3001');
      // Hydrate most recent run if present in ledger
      void (async () => {
        try {
          const res = await fetch('/api/runs');
          const data = (await res.json()) as { runs?: RunSummary[] };
          if (data.runs && data.runs.length > 0) {
            const latest = data.runs[0];
            const detailRes = await fetch(`/api/runs/${latest.id}`);
            if (detailRes.ok) {
              const detail = await detailRes.json();
              setRun(detail.run);
              setInvariants(detail.invariants);
              setTicks(detail.ticks);
              setFindings(detail.findings);
              setNodes(detail.nodes);
              setEdges(detail.edges);
              setReplayFrames(detail.replayFrames);
              setLlmLogs(detail.llmLogs);
              latestSeqRef.current = detail.latestSeq || 0;
              if (detail.findings.length > 0) {
                setSelectedFindingId(detail.findings[0].id);
              }
            }
          }
        } catch {
          // ignore initial hydrate failure
        }
      })();
    }
  }, [remoteRunId, verifyTarget]);

  const applyTelemetryEvent = useCallback((ev: TelemetryEvent) => {
    if (ev.seq <= latestSeqRef.current) return;
    latestSeqRef.current = ev.seq;
    setEvents((prev) => [...prev.slice(-240), ev]);

    const p = ev.payload;
    if (ev.type === 'run:started') {
      if (p.run) setRun(p.run as RunSummary);
      if (p.invariants) setInvariants(p.invariants as InvariantLine[]);
    } else if (ev.type === 'run:status') {
      setRun((prev) => (prev ? { ...prev, status: p.status as RunSummary['status'] } : prev));
    } else if (ev.type === 'run:completed') {
      setRun((prev) =>
        prev
          ? {
              ...prev,
              status: 'completed',
              totalDurationMs: (p.totalDurationMs as number) ?? prev.totalDurationMs,
              avgLatencyMs: (p.avgLatencyMs as number) ?? prev.avgLatencyMs,
            }
          : prev
      );
    } else if (ev.type === 'run:failed') {
      const errMsg = String(p.error || 'Run failed');
      setRun((prev) =>
        prev ? { ...prev, status: 'failed', errorMessage: errMsg } : prev
      );
      setActionBanner(errMsg);
    } else if (ev.type === 'node:discovered') {
      const node = p.node as StateNode;
      setNodes((prev) => (prev.some((n) => n.id === node.id) ? prev : [...prev, node]));
    } else if (ev.type === 'edge:traversed') {
      const edge = p.edge as StateEdge;
      setEdges((prev) => (prev.some((e) => e.id === edge.id) ? prev : [...prev, edge]));
    } else if (ev.type === 'invariant:tick') {
      const tick = p.tick as InvariantTick;
      const inv = p.invariant as InvariantLine | undefined;
      setTicks((prev) => [...prev.slice(-400), tick]);
      if (inv) {
        setInvariants((prev) => prev.map((item) => (item.id === inv.id ? inv : item)));
      }
    } else if (ev.type === 'invariant:sheared' || ev.type === 'invariant:rejoined') {
      const inv = p.invariant as InvariantLine;
      setInvariants((prev) => prev.map((item) => (item.id === inv.id ? inv : item)));
    } else if (ev.type === 'finding:updated' || ev.type === 'patch:proposed') {
      const finding = p.finding as Finding;
      setFindings((prev) => {
        const exists = prev.some((f) => f.id === finding.id);
        const next = exists ? prev.map((f) => (f.id === finding.id ? finding : f)) : [...prev, finding];
        return next;
      });
      setSelectedFindingId((cur) => cur || finding.id);
    } else if (ev.type === 'replay:frame') {
      const frame = p.frame as ReplayFrame;
      setReplayFrames((prev) => (prev.some((f) => f.id === frame.id) ? prev : [...prev, frame]));
    } else if (ev.type === 'llm:logged') {
      const log = p.log as LlmLog;
      setLlmLogs((prev) => (prev.some((l) => l.id === log.id) ? prev : [...prev, log]));
    } else if (ev.type === 'patch:status') {
      setActionBanner(String(p.message || ''));
    }
  }, []);

  // Live WebSocket with SSE fallback & reconnect replay by sequence ID
  useEffect(() => {
    if (!run?.id || remoteRunId) return;

    let closed = false;
    let ws: WebSocket | null = null;
    let sse: EventSource | null = null;
    let reconnectTimer: number | null = null;

    const connectSseFallback = () => {
      if (closed) return;
      sse = new EventSource(`/api/runs/${run.id}/stream?afterSeq=${latestSeqRef.current}`);
      sse.addEventListener('telemetry', (e) => {
        setDisconnectedAt(null);
        const parsed = JSON.parse((e as MessageEvent).data) as TelemetryEvent;
        applyTelemetryEvent(parsed);
      });
      sse.onerror = () => {
        setDisconnectedAt((cur) => cur || new Date().toTimeString().slice(0, 8));
      };
    };

    const connectWs = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws?runId=${encodeURIComponent(run.id)}&afterSeq=${latestSeqRef.current}`);

      ws.onopen = () => {
        setDisconnectedAt(null);
      };

      ws.onmessage = (msg) => {
        try {
          const ev = JSON.parse(msg.data as string) as TelemetryEvent;
          applyTelemetryEvent(ev);
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setDisconnectedAt((cur) => cur || new Date().toTimeString().slice(0, 8));
        if (!sse) {
          connectSseFallback();
        }
        reconnectTimer = window.setTimeout(() => {
          connectWs();
        }, 2500);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connectWs();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      sse?.close();
    };
  }, [run?.id, remoteRunId, applyTelemetryEvent]);

  const selectedFinding = useMemo(
    () => findings.find((f) => f.id === selectedFindingId) || findings[0] || null,
    [findings, selectedFindingId]
  );

  const handleStartAttack = async () => {
    setStarting(true);
    setActionBanner(null);
    latestSeqRef.current = 0;
    setTicks([]);
    setFindings([]);
    setNodes([]);
    setEdges([]);
    setReplayFrames([]);
    setLlmLogs([]);
    setEvents([]);
    setSelectedFindingId(null);

    try {
      const res = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner(data.error || 'Could not start attack.');
        return;
      }
      setRun(data.run);
      const detailRes = await fetch(`/api/runs/${data.run.id}`);
      if (detailRes.ok) {
        const detail = await detailRes.json();
        setInvariants(detail.invariants);
      }
    } catch (err) {
      setActionBanner(err instanceof Error ? err.message : 'Failed to start run.');
    } finally {
      setStarting(false);
    }
  };

  const handleProposeFix = useCallback(
    async (findingId: string) => {
      if (!run) return;
      setBusyAction('propose');
      setActionBanner(null);
      try {
        const res = await fetch(`/api/runs/${run.id}/findings/${findingId}/propose-fix`, {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) {
          setActionBanner(data.error || 'Patch synthesis failed.');
          return;
        }
        setFindings((prev) => prev.map((f) => (f.id === findingId ? data.finding : f)));
      } catch (err) {
        setActionBanner(err instanceof Error ? err.message : 'Patch synthesis failed.');
      } finally {
        setBusyAction(null);
      }
    },
    [run]
  );

  const handleApproveFix = useCallback(
    async (findingId: string) => {
      if (!run) return;
      setBusyAction('approve');
      try {
        const res = await fetch(`/api/runs/${run.id}/findings/${findingId}/approve-fix`, {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) {
          setActionBanner(data.error || 'Patch application failed.');
          return;
        }
        setFindings((prev) => prev.map((f) => (f.id === findingId ? data.finding : f)));
      } catch (err) {
        setActionBanner(err instanceof Error ? err.message : 'Patch application failed.');
      } finally {
        setBusyAction(null);
      }
    },
    [run]
  );

  const handleReverify = useCallback(
    async (findingId: string) => {
      if (!run) return;
      setBusyAction('reverify');
      try {
        const res = await fetch(`/api/runs/${run.id}/findings/${findingId}/reverify`, {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) {
          setActionBanner(data.error || 'Re-verification failed.');
          return;
        }
        if (data.finding) {
          setFindings((prev) => prev.map((f) => (f.id === findingId ? data.finding : f)));
        }
      } catch (err) {
        setActionBanner(err instanceof Error ? err.message : 'Re-verification failed.');
      } finally {
        setBusyAction(null);
      }
    },
    [run]
  );

  const handleOpenRemote = async () => {
    if (!run) return;
    const res = await fetch(`/api/runs/${run.id}/remote-token`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      setRemoteLinkModal({ url: data.remoteUrl, expiresAt: data.expiresAt });
    }
  };

  const handleDemoReset = async () => {
    setActionBanner('Resetting NovaMart sandbox to clean unpatched state...');
    const res = await fetch('/api/demo/reset', { method: 'POST' });
    if (res.ok) {
      setActionBanner('NovaMart reset to clean unpatched snapshot.');
    }
  };

  // Keyboard bindings: J/K, Enter, P, R, Cmd/Ctrl + \, S, ?, Esc
  useEffect(() => {
    if (remoteRunId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        setAuditOpen((o) => !o);
        return;
      }

      if (e.key === 'Escape') {
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (auditOpen) setAuditOpen(false);
        else if (remoteLinkModal) setRemoteLinkModal(null);
        else if (stageMode) setStageMode(false);
        return;
      }

      if (isTyping) return;

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        setStageMode((m) => !m);
      } else if (e.key.toLowerCase() === 'j' && findings.length > 0) {
        e.preventDefault();
        const idx = findings.findIndex((f) => f.id === (selectedFinding?.id || ''));
        const next = findings[Math.min(findings.length - 1, idx + 1)];
        if (next) setSelectedFindingId(next.id);
      } else if (e.key.toLowerCase() === 'k' && findings.length > 0) {
        e.preventDefault();
        const idx = findings.findIndex((f) => f.id === (selectedFinding?.id || ''));
        const prev = findings[Math.max(0, idx - 1)];
        if (prev) setSelectedFindingId(prev.id);
      } else if (e.key === 'Enter' && selectedFinding) {
        setInspectorTab('evidence');
      } else if (e.key.toLowerCase() === 'p' && selectedFinding) {
        e.preventDefault();
        setInspectorTab('fix');
      } else if (e.key.toLowerCase() === 'r' && selectedFinding && busyAction === null) {
        e.preventDefault();
        void handleReverify(selectedFinding.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    remoteRunId,
    findings,
    selectedFinding,
    auditOpen,
    shortcutsOpen,
    stageMode,
    remoteLinkModal,
    busyAction,
    handleReverify,
  ]);

  if (remoteRunId) {
    return <PhoneRemote runId={remoteRunId} />;
  }

  return (
    <div className="min-h-screen lg:h-screen w-full flex flex-col lg:overflow-hidden bg-[var(--canvas)] text-[var(--ink)]">
      <HeaderBar
        targetUrl={targetUrl}
        onChangeTargetUrl={setTargetUrl}
        verifyResult={verifyResult}
        onVerifyTarget={() => void verifyTarget()}
        run={run}
        onStartAttack={() => void handleStartAttack()}
        starting={starting}
        onOpenAudit={() => setAuditOpen(true)}
        stageMode={stageMode}
        onToggleStageMode={() => setStageMode((m) => !m)}
        showSandboxSplit={showSandboxSplit}
        onToggleSandboxSplit={() => setShowSandboxSplit((s) => !s)}
        onOpenRemote={() => void handleOpenRemote()}
        onDemoReset={() => void handleDemoReset()}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />

      {disconnectedAt && (
        <div
          role="status"
          className="px-4 py-1.5 text-[13px] border-b border-[var(--rule)] bg-[var(--surface)]"
          style={{ color: 'var(--probe)' }}
        >
          Live feed lost. Reconnecting; data shown is from {disconnectedAt}.
        </div>
      )}

      {actionBanner && (
        <div
          role="status"
          className="px-4 py-1.5 text-[13px] border-b border-[var(--rule)] bg-[var(--surface)] flex items-center justify-between"
        >
          <span>{actionBanner}</span>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            className="text-[12px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {stageMode ? (
        <main className="flex-1 p-6 overflow-y-auto flex flex-col justify-center gap-6">
          <div className="max-w-6xl w-full mx-auto space-y-6">
            <div>
              <h1 className="font-verdict text-[36px] lg:text-[56px] leading-none">
                {invariants.some((i) => i.state === 'sheared')
                  ? 'Fracture confirmed'
                  : invariants.length > 0 && invariants.every((i) => i.state === 'sealed')
                  ? 'All invariants sealed'
                  : 'Survey of fractures'}
              </h1>
              <div className="mt-2 text-[15px] text-[var(--muted)] tabular">
                {findings.filter((f) => f.status === 'confirmed' || f.status === 'patch_pending').length} active breaks ·{' '}
                {findings.filter((f) => f.status === 'verified').length} verified fixes · Press S or Esc to exit stage
              </div>
            </div>
            <InvariantCanvas
              invariants={invariants}
              ticks={ticks}
              selectedVulnId={selectedFinding?.vulnId || null}
              onSelectVuln={(vulnId) => {
                const match = findings.find((f) => f.vulnId === vulnId);
                if (match) setSelectedFindingId(match.id);
              }}
              stageMode={true}
              runStatus={run?.status || 'idle'}
            />
          </div>
        </main>
      ) : (
        <main className="flex-1 min-h-0 p-3 lg:p-4 grid grid-cols-1 lg:grid-cols-[260px_1fr_360px] xl:grid-cols-[276px_1fr_396px] gap-3 overflow-y-auto lg:overflow-hidden">
          <FindingsList
            findings={findings}
            selectedFindingId={selectedFinding?.id || null}
            onSelectFinding={setSelectedFindingId}
            runStatus={run?.status || 'idle'}
            errorMessage={run?.errorMessage || null}
          />

          <div className="flex flex-col gap-3 min-h-0 min-w-0">
            <InvariantCanvas
              invariants={invariants}
              ticks={ticks}
              selectedVulnId={selectedFinding?.vulnId || null}
              onSelectVuln={(vulnId) => {
                const match = findings.find((f) => f.vulnId === vulnId);
                if (match) setSelectedFindingId(match.id);
              }}
              stageMode={false}
              runStatus={run?.status || 'idle'}
            />

            {showSandboxSplit ? (
              <section className="panel-surface flex-1 min-h-[260px] flex flex-col overflow-hidden" aria-label="NovaMart live sandbox">
                <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--rule)]">
                  <span className="text-[13px] font-semibold">NovaMart live target (/sandbox)</span>
                  <a
                    href="/sandbox"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[12px] text-[var(--survey)] hover:underline"
                  >
                    Open full tab
                  </a>
                </div>
                <iframe
                  src="/sandbox"
                  title="NovaMart Sandbox Storefront"
                  className="w-full flex-1 border-0 bg-white"
                />
              </section>
            ) : (
              <StateMapAndReplay
                nodes={nodes}
                edges={edges}
                replayFrames={replayFrames}
                runStatus={run?.status || 'idle'}
              />
            )}
          </div>

          <FindingInspector
            finding={selectedFinding}
            activeSubTab={inspectorTab}
            onChangeSubTab={setInspectorTab}
            onProposeFix={handleProposeFix}
            onApproveFix={handleApproveFix}
            onReverify={handleReverify}
            busyAction={busyAction}
          />
        </main>
      )}

      {/* Remote Link Dialog */}
      {remoteLinkModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Phone remote link"
        >
          <div className="panel-surface w-full max-w-lg p-4 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-bold">Phone remote</h2>
              <button
                type="button"
                onClick={() => setRemoteLinkModal(null)}
                className="text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
              >
                Close
              </button>
            </div>
            <p className="text-[13px] text-[var(--muted)]">
              Signed, expiring link for three fixed NovaMart attacks (expires {new Date(remoteLinkModal.expiresAt).toLocaleTimeString()}).
            </p>
            <div className="border border-[var(--rule)] bg-[var(--canvas)] p-2.5 font-mono-code text-[12px] break-all">
              {remoteLinkModal.url}
            </div>
            <div className="flex items-center gap-3">
              <a
                href={remoteLinkModal.url}
                className="control-radius px-3.5 py-2 text-[13px] font-semibold text-white"
                style={{ backgroundColor: 'var(--ink)', color: 'var(--surface)' }}
              >
                Open phone remote
              </a>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(remoteLinkModal.url)}
                className="control-radius px-3 py-2 text-[13px] border border-[var(--rule)]"
              >
                Copy URL
              </button>
            </div>
          </div>
        </div>
      )}

      <AuditDrawer
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        events={events}
        llmLogs={llmLogs}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
