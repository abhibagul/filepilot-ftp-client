import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useClampedPosition, useMenuKeys } from '../../../lib/useMenuKeys';

export type MenuItem =
  | { kind: 'item'; label: string; icon?: ReactNode; danger?: boolean; checked?: boolean; disabled?: boolean; hint?: string; onSelect: () => void }
  | { kind: 'header'; label: string }
  | { kind: 'separator' }
  | { kind: 'custom'; render: (close: () => void) => ReactNode };

/**
 * A small right-click menu at (x, y). Closes on Escape, outside click or a choice.
 * Drawn at the top of the page: inside a side panel or a pane (which may be a
 * layer of its own while it animates) it would go behind other parts.
 */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the menu inside the window.
  const pos = useClampedPosition(ref, x, y);
  useMenuKeys(ref, onClose);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-orientation="vertical"
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[160] min-w-[200px] max-w-[260px] py-1 bg-surface-1 border border-border rounded-lg shadow-2xl text-xs text-left animate-fade-in"
      style={{ left: pos.left, top: pos.top }}
    >
      {items.map((it, i) => {
        if (it.kind === 'separator') return <div key={i} role="separator" className="my-1 border-t border-border" />;
        if (it.kind === 'header')
          return (
            <div key={i} role="presentation" className="px-3 pt-1.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
              {it.label}
            </div>
          );
        if (it.kind === 'custom') return <div key={i}>{it.render(onClose)}</div>;
        return (
          <button
            key={i}
            role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.checked === undefined ? undefined : it.checked}
            type="button"
            disabled={it.disabled}
            title={it.hint}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
            className={`menu-item flex items-center gap-2 w-full px-3 py-1.5 text-left bg-transparent border-none cursor-pointer focus:outline-none focus:bg-surface-hover hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed ${
              it.danger ? 'text-accent-red' : 'text-text-primary'
            }`}
          >
            <span className="w-3.5 shrink-0 flex items-center justify-center text-text-muted" aria-hidden>{it.icon}</span>
            <span className="flex-1 truncate">{it.label}</span>
            {it.checked && <span className="text-brand-400" aria-hidden>✓</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
