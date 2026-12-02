import { useEffect, useMemo, useRef, useState } from "react";
import { Command, Search, X } from "lucide-react";

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        c.hint.toLowerCase().includes(q)
    );
  }, [commands, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-20"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close command palette backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/70 backdrop-blur-sm"
      />
      <div
        role="document"
        className="an-panel relative z-10 w-full max-w-xl overflow-hidden shadow-2xl"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIndex((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIndex((idx) => (filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0));
          } else if (e.key === "Enter" && filtered[activeIndex]) {
            e.preventDefault();
            filtered[activeIndex].onSelect();
            onClose();
          }
        }}
      >
        <div className="flex items-center gap-3 border-b border-[var(--an-border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--an-accent)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to submissions, Delphi markets, or SDK telemetry…"
            className="w-full rounded bg-transparent px-1 py-0.5 text-sm text-[var(--an-text-primary)] placeholder:text-[var(--an-text-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--an-accent)]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="an-subpanel an-interactive inline-flex h-8 w-8 items-center justify-center text-[var(--an-text-secondary)] hover:text-[var(--an-text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ul role="listbox" className="max-h-80 space-y-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-[var(--an-text-muted)]">No matching commands.</li>
          ) : (
            filtered.map((cmd, idx) => {
              const selected = idx === activeIndex;
              return (
                <li key={cmd.id} role="option" aria-selected={selected}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      cmd.onSelect();
                      onClose();
                    }}
                    className={`an-interactive flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-start text-sm ${
                      selected
                        ? "bg-[var(--an-accent-tint)] text-[var(--an-text-primary)]"
                        : "text-[var(--an-text-secondary)] hover:bg-[var(--an-surface-recessed)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="rounded border border-[var(--an-border-subtle)] px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[var(--an-accent)]">
                        {cmd.group}
                      </span>
                      <span className="font-medium">{cmd.label}</span>
                    </div>
                    <span className="font-mono text-xs text-[var(--an-text-muted)]">{cmd.hint}</span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="flex items-center justify-between border-t border-[var(--an-border-subtle)] bg-[var(--an-surface-recessed)] px-4 py-2 text-[11px] text-[var(--an-text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <Command className="h-3 w-3" aria-hidden="true" />
            Navigate with ↑/↓ · Enter to execute · Esc to close
          </span>
          <span className="font-mono">AdminNull Console</span>
        </div>
      </div>
    </div>
  );
}
