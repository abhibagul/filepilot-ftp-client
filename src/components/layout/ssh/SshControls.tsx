import type { ReactNode } from 'react';

/** A quiet square button with a tooltip; `pressed` for the ones that toggle. */
export function IconButton({
  title,
  onClick,
  pressed,
  disabled,
  children,
}: {
  title: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`w-7 h-7 shrink-0 rounded-md inline-flex items-center justify-center border-none cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
        pressed ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400' : 'bg-transparent text-text-muted hover:text-text-primary hover:bg-surface-hover'
      }`}
    >
      {children}
    </button>
  );
}

/** One of the "follow" switches: an icon and a short label, lit when on. */
export function FollowToggle({ on, onChange, icon, label, title }: { on: boolean; onChange: (on: boolean) => void; icon: ReactNode; label: string; title: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      title={title}
      onClick={() => onChange(!on)}
      className={`h-6 px-2 rounded inline-flex items-center gap-1.5 text-[11px] font-medium border-none cursor-pointer whitespace-nowrap ${
        on ? 'bg-surface-1 text-text-primary shadow-sm' : 'bg-transparent text-text-muted hover:text-text-primary'
      }`}
    >
      <span className={on ? 'text-brand-500' : ''}>{icon}</span>
      {label}
    </button>
  );
}

/** Small round status light of a session. */
export function StatusDot({ status }: { status: 'connected' | 'connecting' | 'disconnected' }) {
  const label = status === 'connected' ? 'Connected' : status === 'connecting' ? 'Connecting' : 'Not connected';
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`h-2 w-2 rounded-full shrink-0 ${
        status === 'connected'
          ? 'bg-brand-500 shadow-[0_0_0_3px_rgba(0,184,87,0.15)]'
          : status === 'connecting'
            ? 'bg-amber-400 animate-pulse'
            : 'bg-transparent border border-text-muted/60'
      }`}
    />
  );
}
