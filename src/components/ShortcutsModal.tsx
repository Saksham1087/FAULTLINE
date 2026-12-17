import React from 'react';
import { X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { key: 'J / K', desc: 'Move selection up or down in Findings' },
  { key: 'Enter', desc: 'Open Evidence for selected finding' },
  { key: 'P', desc: 'Open Fix review (never applies without approval)' },
  { key: 'R', desc: 'Re-verify selected finding (2 of 2)' },
  { key: 'S', desc: 'Toggle Stage mode for back-of-room visibility' },
  { key: 'Cmd/Ctrl + \\', desc: 'Open or close Audit ledger drawer' },
  { key: '?', desc: 'Toggle this shortcuts list' },
  { key: 'Esc', desc: 'Close active drawer or modal' },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
    >
      <div className="panel-surface w-full max-w-md shadow-xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--rule)]">
          <h2 className="text-[15px] font-bold">Keyboard shortcuts</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="control-radius p-1 border border-[var(--rule)]"
          >
            <X size={15} strokeWidth={1.5} />
          </button>
        </div>
        <div className="divide-y divide-[var(--rule)]">
          {SHORTCUTS.map((s) => (
            <div key={s.key} className="px-4 py-2.5 flex items-center justify-between gap-4 text-[13px]">
              <span>{s.desc}</span>
              <kbd className="font-mono-code text-[12px] px-2 py-0.5 bg-[var(--canvas)] border border-[var(--rule)] control-radius whitespace-nowrap">
                {s.key}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
