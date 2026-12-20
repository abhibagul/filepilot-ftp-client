import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

/*
 * Parts of the right-click menu of a file: big buttons for the main action,
 * a row of small buttons for the everyday ones, rows in groups, and rows that
 * open a submenu. Every part is a role="menuitem", so the arrow keys and
 * letters of useMenuKeys reach all of them.
 */

const ROW =
  'group flex items-center gap-2.5 w-full h-7 px-2 rounded-md text-left border-none bg-transparent cursor-pointer text-text-primary transition-colors hover:bg-brand-500 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent';

type RowProps = {
  icon: ReactNode;
  label: string;
  /** Shown on hover: what it does. */
  hint?: string;
  onSelect: () => void;
  disabled?: boolean;
};

/** One line in the menu. */
export function MenuRow({ icon, label, hint, onSelect, disabled }: RowProps) {
  return (
    <button role="menuitem" type="button" title={hint} disabled={disabled} onClick={onSelect} className={ROW}>
      <span className="w-3.5 shrink-0 flex items-center justify-center text-text-muted group-hover:text-current" aria-hidden>
        {icon}
      </span>
      <span className="flex-1 truncate">{label}</span>
    </button>
  );
}

/** A thin line between groups. */
export function MenuSeparator() {
  return <div role="separator" className="my-1 mx-1 border-t border-border" />;
}

/** The main action, as a big button at the top: Download, Upload, Open. */
export function PrimaryAction({
  icon,
  label,
  hint,
  onSelect,
  strong,
}: RowProps & { strong?: boolean }) {
  return (
    <button
      role="menuitem"
      type="button"
      title={hint}
      onClick={onSelect}
      className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 h-8 px-2 rounded-md cursor-pointer font-semibold transition-colors ${
        strong
          ? 'bg-brand-500 text-[#04131b] border border-brand-500 hover:bg-brand-400'
          : 'bg-surface-2 text-text-primary border border-border hover:bg-brand-500 hover:border-brand-500'
      }`}
    >
      <span className="shrink-0 flex" aria-hidden>
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

/** A small button with an icon over a short word: Rename, Copy path, Delete. */
export function IconAction({
  icon,
  label,
  name,
  onSelect,
  danger,
}: {
  icon: ReactNode;
  /** The short word under the icon. */
  label: string;
  /** The full name, for screen readers and the tooltip. */
  name: string;
  onSelect: () => void;
  danger?: boolean;
}) {
  return (
    <button
      role="menuitem"
      type="button"
      aria-label={name}
      title={name}
      onClick={onSelect}
      className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 h-11 rounded-md border-none bg-transparent cursor-pointer transition-colors ${
        danger ? 'menu-danger text-accent-red' : 'text-text-primary hover:bg-brand-500'
      }`}
    >
      <span className="flex" aria-hidden>
        {icon}
      </span>
      <span className="text-[10px] leading-none truncate max-w-full px-0.5" aria-hidden>
        {label}
      </span>
    </button>
  );
}

/**
 * A row that opens more choices beside it: on hover, on a click, or with
 * → (← or Escape goes back).
 */
export function Submenu({ icon, label, hint, children }: { icon: ReactNode; label: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'right' | 'left'>('right');
  const [shift, setShift] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const focusFirst = useRef(false);

  const later = (fn: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Beside the row, on the side with room, and no lower than the window.
  useLayoutEffect(() => {
    if (!open || !wrap.current || !panel.current) return;
    const row = wrap.current.getBoundingClientRect();
    const box = panel.current.getBoundingClientRect();
    setSide(row.right + box.width + 6 > window.innerWidth ? 'left' : 'right');
    const over = row.top + box.height - (window.innerHeight - 4);
    setShift(over > 0 ? -over : 0);
  }, [open]);

  useEffect(() => {
    if (!open || !focusFirst.current) return;
    focusFirst.current = false;
    panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  const openNow = (withKeys: boolean) => {
    window.clearTimeout(timer.current);
    focusFirst.current = withKeys;
    setOpen(true);
  };

  return (
    <div
      ref={wrap}
      className="relative"
      onMouseEnter={() => later(() => setOpen(true), 120)}
      onMouseLeave={() => later(() => setOpen(false), 220)}
    >
      <button
        ref={trigger}
        role="menuitem"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={hint}
        onClick={() => openNow(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openNow(true);
          }
        }}
        className={`${ROW} ${open ? 'bg-surface-hover' : ''}`}
      >
        <span className="w-3.5 shrink-0 flex items-center justify-center text-text-muted group-hover:text-current" aria-hidden>
          {icon}
        </span>
        <span className="flex-1 truncate">{label}</span>
        <ChevronRight size={12} className="shrink-0 text-text-muted group-hover:text-current" aria-hidden />
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              trigger.current?.focus();
            }
          }}
          className={`absolute z-10 -top-1.5 min-w-[180px] max-w-[260px] p-1.5 bg-surface-1 border border-border rounded-xl shadow-2xl ${
            side === 'right' ? 'left-full ml-1.5' : 'right-full mr-1.5'
          }`}
          style={{ marginTop: shift }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
