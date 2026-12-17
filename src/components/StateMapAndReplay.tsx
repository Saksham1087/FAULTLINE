import React, { useMemo, useState } from 'react';
import type { ReplayFrame, StateEdge, StateNode } from '../types.ts';

interface StateMapAndReplayProps {
  nodes: StateNode[];
  edges: StateEdge[];
  replayFrames: ReplayFrame[];
  runStatus: string;
}

export const StateMapAndReplay: React.FC<StateMapAndReplayProps> = ({
  nodes,
  edges,
  replayFrames,
  runStatus,
}) => {
  const [activeTab, setActiveTab] = useState<'map' | 'replay'>('map');
  const [mapMode, setMapMode] = useState<'layered' | 'list'>('layered');
  const [replayIndex, setReplayIndex] = useState<number>(0);

  // Group nodes deterministically by route, preserving discovery order so existing nodes never reshuffle
  const routeGroups = useMemo(() => {
    const groups = new Map<string, StateNode[]>();
    for (const n of nodes) {
      const list = groups.get(n.route) || [];
      list.push(n);
      groups.set(n.route, list);
    }
    return Array.from(groups.entries());
  }, [nodes]);

  const clampedIndex = replayFrames.length > 0 ? Math.min(replayIndex, replayFrames.length - 1) : 0;
  const activeFrame = replayFrames[clampedIndex] || null;

  return (
    <section className="panel-surface flex flex-col min-h-0 flex-1 overflow-hidden" aria-label="State map and replay">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--rule)] shrink-0">
        <div className="flex items-center gap-4" role="tablist" aria-label="Exploration views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'map'}
            onClick={() => setActiveTab('map')}
            className={`text-[14px] py-1 font-medium whitespace-nowrap ${
              activeTab === 'map'
                ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            State map ({nodes.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'replay'}
            onClick={() => setActiveTab('replay')}
            className={`text-[14px] py-1 font-medium whitespace-nowrap ${
              activeTab === 'replay'
                ? 'text-[var(--ink)] border-b-2 border-[var(--survey)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            Replay ({replayFrames.length})
          </button>
        </div>

        {activeTab === 'map' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMapMode(mapMode === 'layered' ? 'list' : 'layered')}
              className="control-radius px-2.5 py-1 text-[12px] border border-[var(--rule)] hover:border-[var(--ink)] whitespace-nowrap"
            >
              {mapMode === 'layered' ? 'List view' : 'Layered view'}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === 'map' ? (
          nodes.length === 0 ? (
            <div className="text-[13px] text-[var(--muted)]">
              {runStatus === 'idle'
                ? 'State map populates during Cartographer BFS crawl (64-bit SimHash clustering).'
                : 'Discovering states and SimHash fingerprints...'}
            </div>
          ) : mapMode === 'list' ? (
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--rule)] text-[var(--muted)]">
                  <th className="py-1.5 pr-3 font-medium">Route</th>
                  <th className="py-1.5 pr-3 font-medium">Auth</th>
                  <th className="py-1.5 pr-3 font-medium">SimHash</th>
                  <th className="py-1.5 pr-3 font-medium">Layer</th>
                  <th className="py-1.5 font-medium">Roles / Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule)]">
                {nodes.map((n) => (
                  <tr key={n.id}>
                    <td className="py-1.5 pr-3 font-mono-code">{n.route}</td>
                    <td className="py-1.5 pr-3">{n.authContext}</td>
                    <td className="py-1.5 pr-3 font-mono-code text-[var(--muted)]">{n.simhashHex.slice(0, 12)}</td>
                    <td className="py-1.5 pr-3 tabular">L{n.layer}</td>
                    <td className="py-1.5 tabular">
                      {n.roleCount} / {n.interactiveCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="space-y-3">
              {routeGroups.map(([route, groupNodes]) => (
                <div key={route} className="border border-[var(--rule)] p-3 bg-[var(--canvas)]/40">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-mono-code text-[13px] font-semibold">{route}</span>
                    <span className="text-[12px] text-[var(--muted)] tabular">
                      {groupNodes.length} auth states · {edges.filter((e) => groupNodes.some((gn) => gn.id === e.toNodeId)).length} edges
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {groupNodes.map((n) => (
                      <div key={n.id} className="border border-[var(--rule)] bg-[var(--surface)] px-3 py-2 text-[13px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{n.authContext}</span>
                          <span className="font-mono-code text-[12px] text-[var(--survey)]">
                            {n.simhashHex.slice(0, 8)}
                          </span>
                        </div>
                        <div className="text-[12px] text-[var(--muted)] tabular mt-0.5">
                          Layer {n.layer} · {n.roleCount} roles · {n.interactiveCount} interactive
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : replayFrames.length === 0 ? (
          <div className="text-[13px] text-[var(--muted)]">
            No replay frames recorded yet. Start a run to record synchronized DOM, network, and database steps.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <label htmlFor="replay-scrubber" className="text-[13px] font-medium whitespace-nowrap">
                Step {clampedIndex + 1} / {replayFrames.length}
              </label>
              <input
                id="replay-scrubber"
                type="range"
                min={0}
                max={Math.max(0, replayFrames.length - 1)}
                value={clampedIndex}
                onChange={(e) => setReplayIndex(Number(e.target.value))}
                className="flex-1 accent-[var(--survey)]"
              />
              {activeFrame && (
                <span className="font-mono-code text-[12px] text-[var(--muted)] tabular whitespace-nowrap">
                  {activeFrame.method} {activeFrame.path} · {activeFrame.statusCode}
                </span>
              )}
            </div>

            {activeFrame && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
                <div className="border border-[var(--rule)] p-3">
                  <div className="font-semibold mb-1">Network & Actor</div>
                  <div className="text-[var(--muted)]">{activeFrame.actor}</div>
                  <div className="font-mono-code text-[12px] mt-1">
                    {activeFrame.method} {activeFrame.path} ({activeFrame.statusCode})
                  </div>
                  <div className="text-[12px] text-[var(--muted)] tabular mt-1">
                    Latency: {activeFrame.latencyMs.toFixed(1)} ms
                  </div>
                </div>
                <div className="border border-[var(--rule)] p-3">
                  <div className="font-semibold mb-1">DOM State</div>
                  <div className="text-[13px] leading-snug">{activeFrame.domSummary}</div>
                </div>
                <div className="border border-[var(--rule)] p-3 overflow-x-auto">
                  <div className="font-semibold mb-1">Database Snapshot</div>
                  <pre className="font-mono-code text-[11px] leading-snug whitespace-pre-wrap break-all m-0">
                    {Object.keys(activeFrame.dbSnapshot).length > 0
                      ? JSON.stringify(activeFrame.dbSnapshot, null, 2).slice(0, 400)
                      : 'No DB mutation on discovery step.'}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
