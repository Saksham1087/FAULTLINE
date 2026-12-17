import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { InvariantLine, InvariantTick } from '../types.ts';

interface InvariantCanvasProps {
  invariants: InvariantLine[];
  ticks: InvariantTick[];
  selectedVulnId: string | null;
  onSelectVuln: (vulnId: string) => void;
  stageMode: boolean;
  runStatus: string;
}

const DEFAULT_STATEMENTS: Array<{ vulnId: string; statement: string }> = [
  { vulnId: 'VULN-01', statement: 'A single-use coupon is redeemed at most once' },
  { vulnId: 'VULN-02', statement: 'An order is read or cancelled only by its owner' },
  { vulnId: 'VULN-03', statement: 'Support tools act only on the caller’s own orders' },
];

interface AnimState {
  shearProgress: number;
  targetShear: number;
  startShear: number;
  animStartMs: number;
  animDurationMs: number;
  lastKnownState: string;
}

function getCssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

interface TrackCanvasProps {
  inv: InvariantLine;
  ticks: InvariantTick[];
  stageMode: boolean;
  onHoverTick: (tick: InvariantTick | null) => void;
}

const SingleInvariantTrackCanvas: React.FC<TrackCanvasProps> = ({
  inv,
  ticks,
  stageMode,
  onHoverTick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<AnimState>({
    shearProgress: inv.state === 'sheared' ? 1 : 0,
    targetShear: inv.state === 'sheared' ? 1 : 0,
    startShear: inv.state === 'sheared' ? 1 : 0,
    animStartMs: 0,
    animDurationMs: 0,
    lastKnownState: inv.state,
  });

  const trackHeight = stageMode ? 68 : 48;

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const now = performance.now();
    const anim = animRef.current;
    const targetShear = inv.state === 'sheared' ? 1 : 0;

    if (anim.lastKnownState !== inv.state) {
      const isShearing = inv.state === 'sheared';
      const isRejoining = anim.lastKnownState === 'sheared' && inv.state === 'sealed';
      anim.startShear = anim.shearProgress;
      anim.targetShear = targetShear;
      anim.animStartMs = now;
      anim.animDurationMs = prefersReduced ? 0 : isShearing ? 400 : isRejoining ? 600 : 180;
      anim.lastKnownState = inv.state;
    }
  }, [inv.state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;

    const draw = (now: number) => {
      const dpr = window.devicePixelRatio || 1;
      const width = container.clientWidth;
      const height = trackHeight;

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const ink = getCssVar('--ink', '#16201F');
      const muted = getCssVar('--muted', '#4A5856');
      const rupture = getCssVar('--rupture', '#B3261E');
      const probe = getCssVar('--probe', '#855400');
      const sealed = getCssVar('--sealed', '#0B6B4B');

      const anim = animRef.current;
      let needsNextFrame = false;
      if (anim.animDurationMs > 0 && anim.shearProgress !== anim.targetShear) {
        const elapsed = now - anim.animStartMs;
        const t = Math.min(1, elapsed / anim.animDurationMs);
        anim.shearProgress = anim.startShear + (anim.targetShear - anim.startShear) * easeOutCubic(t);
        if (t < 1) needsNextFrame = true;
        else anim.shearProgress = anim.targetShear;
      }

      const leftPad = 16;
      const rightPad = 16;
      const plotWidth = Math.max(120, width - leftPad - rightPad);
      const lineY = Math.round(trackHeight / 2);
      const shearPx = anim.shearProgress * (stageMode ? 12 : 8);
      const splitRatio = inv.shearTickRatio ?? inv.seamTickRatio ?? 0.45;
      const splitX = leftPad + plotWidth * splitRatio;

      const lineColor =
        inv.state === 'sheared'
          ? rupture
          : inv.state === 'sealed'
          ? sealed
          : inv.state === 'probing'
          ? probe
          : inv.state === 'unconfirmed'
          ? muted
          : ink;

      // Seismograph ticks
      for (const tick of ticks) {
        const tx = leftPad + plotWidth * tick.offsetRatio;
        const baseY = tx <= splitX ? lineY - shearPx : lineY + shearPx;
        const spike = Math.min(stageMode ? 20 : 13, Math.max(5, Math.round(tick.latencyMs / 8) + 4));
        ctx.strokeStyle =
          tick.outcome === 'violation'
            ? rupture
            : tick.outcome === 'blocked'
            ? sealed
            : tick.outcome === 'probe'
            ? probe
            : ink;
        ctx.lineWidth = tick.outcome === 'violation' ? 2 : 1.25;
        ctx.beginPath();
        ctx.moveTo(tx, baseY - spike);
        ctx.lineTo(tx, baseY + (tick.outcome === 'violation' ? spike : 3));
        ctx.stroke();
      }

      // Heavy horizontal invariant line
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = stageMode ? 5 : 3.5;
      ctx.lineCap = 'butt';
      if (inv.state === 'probing') {
        ctx.setLineDash([8, 6]);
      } else {
        ctx.setLineDash([]);
      }

      if (anim.shearProgress > 0.01) {
        const gap = 4;
        ctx.beginPath();
        ctx.moveTo(leftPad, lineY - shearPx);
        ctx.lineTo(splitX - gap, lineY - shearPx);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(splitX + gap, lineY + shearPx);
        ctx.lineTo(leftPad + plotWidth, lineY + shearPx);
        ctx.stroke();

        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(splitX, lineY - shearPx - 5);
        ctx.lineTo(splitX, lineY + shearPx + 5);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.beginPath();
        ctx.moveTo(leftPad, lineY);
        ctx.lineTo(leftPad + plotWidth, lineY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (inv.state === 'sealed' && inv.seamTickRatio !== null) {
          const seamX = leftPad + plotWidth * inv.seamTickRatio;
          ctx.strokeStyle = ink;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(seamX, lineY - 11);
          ctx.lineTo(seamX, lineY + 11);
          ctx.stroke();

          ctx.strokeStyle = sealed;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(seamX - 4, lineY - 6);
          ctx.lineTo(seamX + 4, lineY + 6);
          ctx.moveTo(seamX + 4, lineY - 6);
          ctx.lineTo(seamX - 4, lineY + 6);
          ctx.stroke();
        }
      }

      ctx.restore();
      if (needsNextFrame) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);
    const onResize = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(draw);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
    };
  }, [inv.state, inv.shearTickRatio, inv.seamTickRatio, ticks, trackHeight, stageMode]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const plotWidth = Math.max(120, rect.width - 32);
    const ratio = (x - 16) / plotWidth;
    let closest: InvariantTick | null = null;
    let bestDist = 0.035;
    for (const t of ticks) {
      const d = Math.abs(t.offsetRatio - ratio);
      if (d < bestDist) {
        bestDist = d;
        closest = t;
      }
    }
    onHoverTick(closest);
  };

  return (
    <div ref={containerRef} className="w-full" style={{ height: `${trackHeight}px` }}>
      <canvas
        ref={canvasRef}
        data-testid={`invariant-canvas-${inv.vulnId}`}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => onHoverTick(null)}
        style={{ width: '100%', height: `${trackHeight}px`, display: 'block' }}
      />
    </div>
  );
};

export const InvariantCanvas: React.FC<InvariantCanvasProps> = ({
  invariants,
  ticks,
  selectedVulnId,
  onSelectVuln,
  stageMode,
  runStatus,
}) => {
  const [hoveredTick, setHoveredTick] = useState<InvariantTick | null>(null);

  const displayLines: InvariantLine[] = useMemo(() => {
    if (invariants.length > 0) return invariants;
    return DEFAULT_STATEMENTS.map((s) => ({
      id: `idle-${s.vulnId}`,
      runId: 'idle',
      vulnId: s.vulnId,
      statement: s.statement,
      state: 'intact',
      shearTickRatio: null,
      seamTickRatio: null,
      violationCount: 0,
      totalRequests: 0,
      avgLatencyMs: null,
    }));
  }, [invariants]);

  const stateWordAndShape = (inv: InvariantLine): { word: string; shape: string; colorVar: string } => {
    if (inv.state === 'sheared') {
      return { word: 'Broken · 2/2 confirmed', shape: '┐└', colorVar: 'var(--rupture)' };
    }
    if (inv.state === 'sealed') {
      return { word: 'Verified · Seam', shape: '─┼─', colorVar: 'var(--sealed)' };
    }
    if (inv.state === 'probing') {
      return { word: 'Attacking', shape: '┄┄', colorVar: 'var(--probe)' };
    }
    if (inv.state === 'unconfirmed') {
      return { word: 'Unconfirmed', shape: '──', colorVar: 'var(--muted)' };
    }
    return { word: runStatus === 'idle' ? 'Ready' : 'Intact', shape: '──', colorVar: 'var(--muted)' };
  };

  return (
    <section
      className="panel-surface flex flex-col"
      aria-label="Invariant lines"
      data-testid="invariant-lines-panel"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--rule)]">
        <div className="flex items-baseline gap-3">
          <h2 className="text-[15px] font-semibold">Invariant lines</h2>
          <span className="text-[13px] text-[var(--muted)] tabular">
            {displayLines.filter((l) => l.state === 'sheared').length} broken ·{' '}
            {displayLines.filter((l) => l.state === 'sealed').length} verified
          </span>
        </div>
        <div
          className={`text-[13px] text-[var(--muted)] tabular truncate max-w-[360px] ${
            hoveredTick ? 'font-mono-code' : ''
          }`}
        >
          {hoveredTick
            ? `${hoveredTick.method} ${hoveredTick.path} · ${hoveredTick.statusCode} · ${hoveredTick.latencyMs.toFixed(1)} ms`
            : ticks.length > 0
            ? `${ticks.length} measured requests`
            : 'Seismograph idle'}
        </div>
      </div>

      <div className="divide-y divide-[var(--rule)]" data-testid="invariant-canvas">
        {displayLines.map((inv) => {
          const meta = stateWordAndShape(inv);
          const isSelected = selectedVulnId === inv.vulnId;
          const invTicks = ticks.filter((t) => t.invariantId === inv.id);

          return (
            <div key={inv.id} className="flex flex-col">
              <div className="px-4 pt-2.5 pb-1 flex items-baseline justify-between gap-3">
                <button
                  type="button"
                  onClick={() => onSelectVuln(inv.vulnId)}
                  className="text-left group flex items-baseline gap-2 flex-wrap min-w-0"
                >
                  <span
                    className={`font-verdict ${
                      stageMode ? 'text-[22px] lg:text-[26px] leading-tight' : 'text-[14px] xl:text-[15px] leading-snug'
                    } ${isSelected ? 'underline decoration-[var(--survey)] underline-offset-4' : 'group-hover:underline'}`}
                  >
                    {inv.statement}
                  </span>
                  <span className="font-mono-code text-[12px] text-[var(--muted)] whitespace-nowrap">
                    {inv.vulnId}
                  </span>
                </button>

                <div
                  className={`flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    stageMode ? 'text-[16px] font-semibold' : 'text-[12px] xl:text-[13px] font-medium'
                  }`}
                  style={{ color: meta.colorVar }}
                >
                  <span className="font-mono-code" aria-hidden="true">
                    {meta.shape}
                  </span>
                  <span>{meta.word}</span>
                  {inv.avgLatencyMs !== null && (
                    <span className="text-[var(--muted)] tabular font-normal ml-0.5">
                      · {inv.avgLatencyMs.toFixed(1)} ms
                    </span>
                  )}
                </div>
              </div>

              <SingleInvariantTrackCanvas
                inv={inv}
                ticks={invTicks}
                stageMode={stageMode}
                onHoverTick={setHoveredTick}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
};
