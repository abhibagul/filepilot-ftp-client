import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, ChevronDown, FolderInput, FolderOpen, Link2, SquareTerminal, Unlink } from 'lucide-react';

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

/**
 * Whether the terminal and the file pane keep to the same folder, both ways
 * or one way. A button that says the current state in words, and a small
 * panel that explains each direction.
 */
export function FolderLinkMenu({
  filesFollow,
  terminalFollows,
  onFilesFollow,
  onTerminalFollows,
  onGoNow,
}: {
  filesFollow: boolean;
  terminalFollows: boolean;
  onFilesFollow: (on: boolean) => void;
  onTerminalFollows: (on: boolean) => void;
  /** Take the terminal to the file pane's folder now (when connected). */
  onGoNow?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Drawn over everything, under the button, or above it where there is no room below.
  const [pos, setPos] = useState<{ right: number; top?: number; bottom?: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!open || !rootRef.current) return;
    const r = rootRef.current.getBoundingClientRect();
    const height = panelRef.current?.offsetHeight ?? 300;
    const up = window.innerHeight - r.bottom < height + 12 && r.top > height + 12;
    setPos({ right: window.innerWidth - r.right, ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }), up });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!rootRef.current?.contains(t) && !panelRef.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  const label =
    filesFollow && terminalFollows
      ? 'Folders linked'
      : filesFollow
        ? 'Files follow terminal'
        : terminalFollows
          ? 'Terminal follows files'
          : 'Folders not linked';
  const linked = filesFollow || terminalFollows;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Keep the terminal and the file pane in the same folder"
        onClick={() => setOpen(!open)}
        className={`h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 text-[11.5px] font-medium border cursor-pointer whitespace-nowrap ${
          open ? 'bg-surface-2 border-border text-text-primary' : 'bg-transparent border-border text-text-secondary hover:text-text-primary hover:bg-surface-hover'
        }`}
      >
        {linked ? <Link2 size={13} className="text-brand-500" /> : <Unlink size={13} />}
        {label}
        <ChevronDown size={12} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Link the terminal and the file pane"
          className="fixed z-[150] w-80 rounded-xl border border-border bg-surface-1 shadow-xl p-3 motion-pop"
          style={{
            right: pos?.right ?? 0,
            top: pos?.top,
            bottom: pos?.bottom,
            visibility: pos ? 'visible' : 'hidden',
            ['--menu-origin' as string]: pos?.up ? 'bottom right' : 'top right',
          }}
        >
          <p className="text-[12.5px] font-semibold text-text-primary">Keep both in the same folder</p>
          <p className="text-[11.5px] text-text-muted mt-0.5 mb-3">Choose which side follows the other.</p>

          {/* The two sides, and which way they follow */}
          <div className="flex items-center justify-between gap-2 px-3 py-2 mb-3 rounded-lg bg-surface-2 border border-border text-[11.5px] text-text-primary">
            <span className="inline-flex items-center gap-1.5">
              <SquareTerminal size={14} className="text-text-muted" /> Terminal
            </span>
            <span className="flex flex-col items-center leading-none">
              <ArrowRight size={14} className={filesFollow ? 'text-brand-500' : 'text-text-muted/40'} />
              <ArrowLeft size={14} className={terminalFollows ? 'text-brand-500' : 'text-text-muted/40'} />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <FolderOpen size={14} className="text-text-muted" /> File pane
            </span>
          </div>

          <LinkOption
            on={filesFollow}
            onChange={onFilesFollow}
            title="The file pane follows the terminal"
            detail="When you change folder in the terminal (cd), the file pane opens that folder."
          />
          <LinkOption
            on={terminalFollows}
            onChange={onTerminalFollows}
            title="The terminal follows the file pane"
            detail="When you open a folder in the file pane, the terminal changes to it (it types the cd for you)."
          />

          {onGoNow && (
            <button
              type="button"
              onClick={() => {
                onGoNow();
                setOpen(false);
              }}
              className="mt-2 w-full h-7 rounded-md text-[11.5px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center justify-center gap-1.5"
            >
              <FolderInput size={13} /> Take the terminal to the file pane's folder now
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

function LinkOption({ on, onChange, title, detail }: { on: boolean; onChange: (on: boolean) => void; title: string; detail: string }) {
  return (
    <label className="flex items-start gap-2.5 p-2 -mx-1 rounded-lg hover:bg-surface-hover cursor-pointer">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-[var(--color-brand-500)] cursor-pointer" />
      <span>
        <span className="block text-[12px] font-medium text-text-primary">{title}</span>
        <span className="block text-[11.5px] text-text-muted">{detail}</span>
      </span>
    </label>
  );
}
