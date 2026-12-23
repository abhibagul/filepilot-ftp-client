import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

/*
 * Parts of the right-click menu of a file: big buttons for the main action,
 * a row of small buttons for the everyday ones, rows in groups, and rows that
 * open a submenu. Every part is a role="menuitem", so the arrow keys and
 * letters of useMenuKeys reach all of them.
 */

/*
 * Corners are in px: the theme makes rounded-md 12px and rounded-lg 16px,
 * which turns these small squares and buttons into circles and pills.
 */

/*
 * Everything is grey: only the Download and Packed buttons have colour.
 */

/** A grey tint under the item the mouse or keyboard is on. */
const ROW =
  'group flex items-center gap-2.5 w-full h-7 px-2 rounded-[6px] text-left border-none bg-transparent cursor-pointer text-text-primary transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover aria-expanded:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent';

/** An icon in grey, darker when its item is under the mouse. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <span className="w-4 shrink-0 flex items-center justify-center text-text-muted group-hover:text-text-primary transition-colors" aria-hidden>
      {children}
    </span>
  );
}

type RowProps = {
  icon: ReactNode;
  label: string;
  /** Shown on hover: what it does. */
  hint?: string;
  onSelect: () => void;
  disabled?: boolean;
};

/** One line in the menu. */
export function MenuRow({ icon, label, hint, onSelect, disabled, keys }: RowProps & { keys?: string }) {
  return (
    <button role="menuitem" type="button" title={hint} disabled={disabled} onClick={onSelect} className={ROW} aria-keyshortcuts={keys?.replace(/\+/g, '+')}>
      <Glyph>{icon}</Glyph>
      <span className="flex-1 truncate">{label}</span>
      {keys && <span className="shrink-0 pl-3 text-[10.5px] text-text-muted font-mono">{keys}</span>}
    </button>
  );
}

/** A thin line between groups. */
export function MenuSeparator() {
  return <div role="separator" className="my-1.5 mx-1.5 border-t border-border/70" />;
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
      className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 h-8 px-2 rounded-[7px] cursor-pointer font-semibold transition-colors ${
        strong
          ? 'bg-brand-500 text-[#04131b] border border-brand-500 shadow-sm shadow-brand-500/30 hover:brightness-110'
          : 'bg-brand-500/10 text-brand-600 dark:text-brand-300 border border-brand-500/30 hover:bg-brand-500/20 hover:border-brand-500/50'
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
}: {
  icon: ReactNode;
  /** The short word under the icon. */
  label: string;
  /** The full name, for screen readers and the tooltip. */
  name: string;
  onSelect: () => void;
}) {
  return (
    <button
      role="menuitem"
      type="button"
      aria-label={name}
      title={name}
      onClick={onSelect}
      // A bordered button, so it doesn't look like a loose icon.
      className="group flex-1 min-w-0 flex flex-col items-center justify-center gap-1.5 h-[50px] rounded-[8px] border border-border bg-surface-2/60 cursor-pointer transition-colors shadow-[0_1px_1px_rgba(0,30,43,0.04)] text-text-secondary hover:bg-surface-hover hover:border-border-hover hover:text-text-primary focus-visible:bg-surface-hover"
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
 * Delete: last in the menu, the whole width, in bright red, away from the
 * everyday buttons so it is not hit by mistake. It asks before deleting.
 */
export function DangerAction({ icon, label, hint, onSelect }: { icon: ReactNode; label: string; hint?: string; onSelect: () => void }) {
  return (
    <button
      role="menuitem"
      type="button"
      title={hint}
      onClick={onSelect}
      className="w-full flex items-center justify-center gap-1.5 h-8 rounded-[7px] border border-red-500 bg-red-500/10 text-red-600 dark:text-red-400 font-semibold cursor-pointer transition-colors hover:bg-red-600 hover:border-red-600 hover:text-white focus-visible:bg-red-600 focus-visible:text-white"
    >
      <span className="shrink-0 flex" aria-hidden>
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

/**
 * A row that opens more choices beside it: on hover, on a click, or with
 * → (← or Escape goes back).
 */
export function Submenu({
  icon,
  label,
  hint,
  children,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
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
        className={ROW}
      >
        <Glyph>{icon}</Glyph>
        <span className="flex-1 truncate">{label}</span>
        <ChevronRight size={12} className="shrink-0 text-text-muted group-hover:text-text-primary" aria-hidden />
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
          className={`absolute z-10 -top-1.5 min-w-[190px] max-w-[260px] p-1.5 bg-surface-1 border border-border rounded-[10px] shadow-2xl ring-1 ring-black/5 ${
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
