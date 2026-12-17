import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Columns2,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelRightOpen,
  RotateCcw,
  ShieldAlert,
  Smartphone,
  Sun,
} from 'lucide-react';
import type { RunSummary, TargetVerifyResult } from '../types.ts';

interface HeaderBarProps {
  targetUrl: string;
  onChangeTargetUrl: (url: string) => void;
  verifyResult: TargetVerifyResult | null;
  onVerifyTarget: () => void;
  run: RunSummary | null;
  onStartAttack: () => void;
  starting: boolean;
  onOpenAudit: () => void;
  stageMode: boolean;
  onToggleStageMode: () => void;
  showSandboxSplit: boolean;
  onToggleSandboxSplit: () => void;
  onOpenRemote: () => void;
  onDemoReset: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  targetUrl,
  onChangeTargetUrl,
  verifyResult,
  onVerifyTarget,
  run,
  onStartAttack,
  starting,
  onOpenAudit,
  stageMode,
  onToggleStageMode,
  showSandboxSplit,
  onToggleSandboxSplit,
  onOpenRemote,
  onDemoReset,
  darkMode,
  onToggleDarkMode,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const isRunning =
    run !== null &&
    ['mapping', 'attacking', 'verifying', 'patching'].includes(run.status);

  const authAuthorized = verifyResult ? verifyResult.authorized : true;

  const fullVerifyLabel = verifyResult
    ? verifyResult.isSandbox
      ? 'Sandbox pre-authorized'
      : verifyResult.authorized
      ? `Verified (${verifyResult.method})`
      : 'Unverified target'
    : 'Sandbox pre-authorized';

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [menuOpen]);

  const handleMenuAction = (action: () => void) => {
    setMenuOpen(false);
    action();
  };

  return (
    <header className="relative z-30 w-full max-w-full bg-[var(--surface)] border-b border-[var(--rule)] px-3 xl:px-4 py-2 flex items-center justify-between gap-2.5 xl:gap-4 shrink-0">
      {/* Left: Brand & Target (inline on md+, moved into menu on narrower screens) */}
      <div className="flex items-center gap-2.5 xl:gap-3 min-w-0 md:flex-1">
        <span className="font-verdict text-[15px] sm:text-[17px] xl:text-[18px] tracking-tight whitespace-nowrap shrink-0">
          FAULTLINE
        </span>

        {!stageMode && (
          <div className="hidden md:flex items-center gap-1.5 xl:gap-2 min-w-0 flex-1 max-w-[380px]">
            <label htmlFor="target-url-input" className="sr-only">
              Target URL
            </label>
            <input
              id="target-url-input"
              type="url"
              value={targetUrl}
              onChange={(e) => onChangeTargetUrl(e.target.value)}
              onBlur={onVerifyTarget}
              placeholder="http://127.0.0.1:3001"
              className="control-radius font-mono-code text-[12px] xl:text-[13px] px-2 py-1 bg-[var(--canvas)] border border-[var(--rule)] min-w-0 flex-1 max-w-[220px]"
            />
            <span
              className="inline-flex items-center gap-1 text-[12px] whitespace-nowrap shrink-0"
              style={{ color: authAuthorized ? 'var(--sealed)' : 'var(--rupture)' }}
              title={verifyResult?.reason || 'Bundled NovaMart sandbox is pre-authorized.'}
            >
              {authAuthorized ? (
                <CheckCircle2 size={14} strokeWidth={1.5} />
              ) : (
                <ShieldAlert size={14} strokeWidth={1.5} />
              )}
              <span className="hidden xl:inline">{fullVerifyLabel}</span>
              <span className="hidden lg:inline xl:hidden">
                {authAuthorized ? 'Pre-authorized' : 'Unverified'}
              </span>
            </span>
          </div>
        )}
      </div>

      {/* Center/Status: Live Run Status & Measured Latency */}
      <div className="flex items-center gap-1.5 xl:gap-2 text-[12px] xl:text-[13px] text-[var(--muted)] tabular whitespace-nowrap shrink-0">
        <span>
          <strong className="font-semibold text-[var(--ink)]">
            {run ? run.status : 'idle'}
          </strong>
        </span>
        {run?.avgLatencyMs !== null && run?.avgLatencyMs !== undefined && (
          <span className="hidden sm:inline">· {run.avgLatencyMs.toFixed(1)} ms</span>
        )}
        {run?.totalDurationMs !== null && run?.totalDurationMs !== undefined && (
          <span className="hidden lg:inline">· {(run.totalDurationMs / 1000).toFixed(1)} s</span>
        )}
      </div>

      {/* Right: Primary Controls & Secondary Actions Menu */}
      <div className="flex items-center gap-1.5 xl:gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenAudit}
          data-testid="open-audit-btn"
          className="control-radius px-2 xl:px-2.5 py-1.5 text-[12px] xl:text-[13px] border border-[var(--rule)] hover:border-[var(--ink)] inline-flex items-center gap-1 whitespace-nowrap"
          title="Open audit drawer (Cmd/Ctrl + \)"
        >
          <PanelRightOpen size={14} strokeWidth={1.5} />
          <span>Audit</span>
        </button>

        <div className="sm:relative" ref={menuContainerRef}>
          <button
            ref={menuButtonRef}
            type="button"
            data-testid="header-menu-btn"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="header-actions-menu"
            aria-label="Tools and display menu"
            onClick={() => setMenuOpen((prev) => !prev)}
            className={`control-radius px-2 xl:px-2.5 py-1.5 text-[12px] xl:text-[13px] border inline-flex items-center gap-1 whitespace-nowrap ${
              menuOpen
                ? 'border-[var(--ink)] bg-[var(--canvas)]'
                : 'border-[var(--rule)] hover:border-[var(--ink)]'
            }`}
            title="Tools, remote, stage mode, and theme"
          >
            <MoreHorizontal size={15} strokeWidth={1.5} />
            <span className="hidden sm:inline">Menu</span>
          </button>

          {menuOpen && (
            <div
              id="header-actions-menu"
              role="menu"
              aria-label="Secondary header actions"
              className="panel-surface absolute right-3 sm:right-0 top-full mt-1.5 w-[276px] max-w-[calc(100vw-24px)] z-50 shadow-lg p-1.5 space-y-1"
            >
              {!stageMode && (
                <div className="md:hidden px-2 py-2 border-b border-[var(--rule)] space-y-1.5">
                  <label
                    htmlFor="menu-target-url-input"
                    className="block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]"
                  >
                    Target URL
                  </label>
                  <input
                    id="menu-target-url-input"
                    type="url"
                    value={targetUrl}
                    onChange={(e) => onChangeTargetUrl(e.target.value)}
                    onBlur={onVerifyTarget}
                    placeholder="http://127.0.0.1:3001"
                    className="control-radius font-mono-code text-[12px] px-2 py-1.5 bg-[var(--canvas)] border border-[var(--rule)] w-full"
                  />
                  <div
                    className="inline-flex items-center gap-1.5 text-[12px]"
                    style={{ color: authAuthorized ? 'var(--sealed)' : 'var(--rupture)' }}
                  >
                    {authAuthorized ? (
                      <CheckCircle2 size={13} strokeWidth={1.5} />
                    ) : (
                      <ShieldAlert size={13} strokeWidth={1.5} />
                    )}
                    <span>{fullVerifyLabel}</span>
                  </div>
                </div>
              )}

              {(run?.avgLatencyMs !== null && run?.avgLatencyMs !== undefined) ||
              (run?.totalDurationMs !== null && run?.totalDurationMs !== undefined) ? (
                <div className="sm:hidden px-2.5 py-1.5 border-b border-[var(--rule)] text-[12px] text-[var(--muted)] tabular">
                  Measured:{' '}
                  {run?.avgLatencyMs !== null && run?.avgLatencyMs !== undefined
                    ? `${run.avgLatencyMs.toFixed(1)} ms avg`
                    : ''}
                  {run?.avgLatencyMs !== null &&
                  run?.avgLatencyMs !== undefined &&
                  run?.totalDurationMs !== null &&
                  run?.totalDurationMs !== undefined
                    ? ' · '
                    : ''}
                  {run?.totalDurationMs !== null && run?.totalDurationMs !== undefined
                    ? `${(run.totalDurationMs / 1000).toFixed(1)} s total`
                    : ''}
                </div>
              ) : null}

              {!stageMode && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleMenuAction(onToggleSandboxSplit)}
                    className="control-radius w-full px-2.5 py-2 text-[13px] hover:bg-[var(--canvas)] flex items-center justify-between gap-2 text-left"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Columns2 size={15} strokeWidth={1.5} />
                      <span>NovaMart split view</span>
                    </span>
                    <span className="text-[12px] text-[var(--muted)]">
                      {showSandboxSplit ? 'On' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={!run}
                    onClick={() => handleMenuAction(onOpenRemote)}
                    className="control-radius w-full px-2.5 py-2 text-[13px] hover:bg-[var(--canvas)] flex items-center justify-between gap-2 text-left disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Smartphone size={15} strokeWidth={1.5} />
                      <span>Phone remote</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={isRunning}
                    onClick={() => handleMenuAction(onDemoReset)}
                    className="control-radius w-full px-2.5 py-2 text-[13px] hover:bg-[var(--canvas)] flex items-center justify-between gap-2 text-left disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <span className="inline-flex items-center gap-2">
                      <RotateCcw size={15} strokeWidth={1.5} />
                      <span>Reset sandbox</span>
                    </span>
                  </button>
                </>
              )}

              <button
                type="button"
                role="menuitem"
                onClick={() => handleMenuAction(onToggleStageMode)}
                className="control-radius w-full px-2.5 py-2 text-[13px] hover:bg-[var(--canvas)] flex items-center justify-between gap-2 text-left"
              >
                <span className="inline-flex items-center gap-2">
                  {stageMode ? (
                    <Minimize2 size={15} strokeWidth={1.5} />
                  ) : (
                    <Maximize2 size={15} strokeWidth={1.5} />
                  )}
                  <span>{stageMode ? 'Exit stage mode' : 'Stage mode'}</span>
                </span>
                <span className="text-[12px] text-[var(--muted)]">S</span>
              </button>

              <div className="border-t border-[var(--rule)] my-1" />

              <button
                type="button"
                role="menuitem"
                onClick={() => handleMenuAction(onToggleDarkMode)}
                className="control-radius w-full px-2.5 py-2 text-[13px] hover:bg-[var(--canvas)] flex items-center justify-between gap-2 text-left"
              >
                <span className="inline-flex items-center gap-2">
                  {darkMode ? (
                    <Sun size={15} strokeWidth={1.5} />
                  ) : (
                    <Moon size={15} strokeWidth={1.5} />
                  )}
                  <span>{darkMode ? 'Light theme' : 'Dark theme'}</span>
                </span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          data-testid="start-attack-btn"
          onClick={onStartAttack}
          disabled={starting || isRunning || !authAuthorized}
          className="control-radius px-2.5 sm:px-3 py-1.5 text-[12px] xl:text-[13px] font-semibold text-white whitespace-nowrap disabled:opacity-50"
          style={{ backgroundColor: 'var(--ink)', color: 'var(--surface)' }}
        >
          {starting || isRunning ? 'Attacking...' : 'Start attack'}
        </button>
      </div>
    </header>
  );
};

