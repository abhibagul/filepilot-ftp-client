import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export type MenuItem =
  | { kind: 'item'; label: string; icon?: ReactNode; danger?: boolean; checked?: boolean; onSelect: () => void }
  | { kind: 'header'; label: string }
  | { kind: 'separator' }
  | { kind: 'custom'; render: (close: () => void) => ReactNode };

/** A small right-click menu at (x, y). Closes on Escape, outside click or a choice. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const onKeyNav = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') || []);
    const i = all.indexOf(document.activeElement as HTMLElement);
    const next = all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
    next?.focus();
  };

  return (
    <div
      ref={ref}
      role="menu"
      onKeyDown={onKeyNav}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[90] min-w-[200px] max-w-[260px] py-1 bg-surface-1 border border-border rounded-lg shadow-2xl text-xs text-left animate-fade-in"
      style={{ left: pos.left, top: pos.top }}
    >
      {items.map((it, i) => {
        if (it.kind === 'separator') return <div key={i} className="my-1 border-t border-border" />;
        if (it.kind === 'header')
          return (
            <div key={i} className="px-3 pt-1.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
              {it.label}
            </div>
          );
        if (it.kind === 'custom') return <div key={i}>{it.render(onClose)}</div>;
        return (
          <button
            key={i}
            role="menuitem"
            type="button"
            onClick={() => {
              onClose();
              it.onSelect();
            }}
            className={`flex items-center gap-2 w-full px-3 py-1.5 text-left bg-transparent border-none cursor-pointer focus:outline-none focus:bg-surface-hover hover:bg-surface-hover ${
              it.danger ? 'text-accent-red' : 'text-text-primary'
            }`}
          >
            <span className="w-3.5 shrink-0 flex items-center justify-center text-text-muted">{it.icon}</span>
            <span className="flex-1 truncate">{it.label}</span>
            {it.checked && <span className="text-brand-400">✓</span>}
          </button>
        );
      })}
    </div>
  );
}
