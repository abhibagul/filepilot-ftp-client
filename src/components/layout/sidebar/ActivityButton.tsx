import type { ReactNode } from 'react';

/** "Quick Connect (Ctrl+N)" → "Control+N", for screen readers. */
function keyShortcut(hint?: string): string | undefined {
  const m = hint?.match(/\(((?:Ctrl|Shift|Alt)\+[^)]+)\)/);
  return m ? m[1].replace(/Ctrl/g, 'Control') : undefined;
}

/** An icon button of the sidebar's activity bar, with a tooltip to its right. */
export function ActivityButton({
  label,
  hint,
  icon,
  active,
  onClick,
  badge,
  dot,
  tone = 'default',
  ariaControls,
  badgeTone,
}: {
  label: string;
  /** Shown under the label in the tooltip, e.g. a shortcut. */
  hint?: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
  /** A small count (or a short word, from a plugin) in the corner. */
  badge?: number | string;
  /** The badge's colour (a plugin's: ok, warn, error, info). */
  badgeTone?: 'ok' | 'warn' | 'error' | 'info';
  /** A status dot in the corner (CSS colour). */
  dot?: string;
  tone?: 'default' | 'primary';
  ariaControls?: string;
}) {
  const shown = typeof badge === 'number' ? (badge > 0 ? (badge > 99 ? '99+' : String(badge)) : '') : (badge ?? '');
  const toneCls = { ok: 'bg-accent-green text-white border-transparent', warn: 'bg-accent-amber text-black border-transparent', error: 'bg-accent-red text-white border-transparent', info: 'bg-accent-cyan text-white border-transparent' };
  const base =
    tone === 'primary'
      ? 'bg-brand-500 hover:bg-brand-400 text-white shadow-sm shadow-brand-500/30'
      : active
        ? 'bg-brand-500/15 text-brand-500'
        : 'text-text-muted hover:text-text-primary hover:bg-surface-hover';
  return (
    <div className="relative group/act">
      {active && tone !== 'primary' && (
        <span aria-hidden className="absolute -left-1.5 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-brand-500" />
      )}
      <button
        type="button"
        onClick={onClick}
        // The count is part of the name ("Macros, 3"), as it is visible.
        aria-label={shown ? `${label}, ${shown}` : label}
        aria-keyshortcuts={keyShortcut(hint)}
        aria-pressed={tone === 'primary' ? undefined : !!active}
        aria-controls={ariaControls}
        className={`relative flex items-center justify-center w-9 h-9 rounded-lg border-none cursor-pointer transition-colors ${base}`}
      >
        {icon}
        {shown && (
          <span
            className={`absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-0.5 rounded-full border text-[9px] font-bold leading-[13px] text-center ${badgeTone ? toneCls[badgeTone] : 'bg-surface-3 border-border text-text-secondary'}`}
          >
            {shown}
          </span>
        )}
        {dot && <span aria-hidden className="absolute top-1 right-1 w-2 h-2 rounded-full ring-2 ring-surface-2" style={{ background: dot }} />}
      </button>
      <span
        aria-hidden
        className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 z-[80] whitespace-nowrap rounded-md bg-text-primary px-2 py-1 text-[11px] font-medium text-surface-1 opacity-0 shadow-lg transition-opacity duration-100 group-hover/act:opacity-100 group-focus-within/act:opacity-100"
      >
        {label}
        {hint && <span className="block text-[10px] font-normal opacity-70">{hint}</span>}
      </span>
    </div>
  );
}
