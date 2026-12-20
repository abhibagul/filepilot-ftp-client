/**
 * "This file already exists": the incoming file and the one already there
 * side by side, then Replace (always or only when…), Keep both or Skip.
 */
import { useEffect } from 'react';
import { AlertTriangle, ArrowRight, Copy, File, GitCompare, SkipForward, Replace, X } from 'lucide-react';
import { formatBytes } from '../../lib/formatters';
import { comparison, confirmLabel, type ConflictAction, type FileFacts } from './conflictView';

export interface ConflictSide extends FileFacts {
  path: string;
}

interface Props {
  name: string;
  /** This one's place in the queue: 1 of 3. */
  index: number;
  total: number;
  incoming: ConflictSide;
  existing: ConflictSide | null;
  /** The name "Keep both" will save the incoming file under. */
  keepBothAs: string;
  action: ConflictAction;
  onAction: (a: ConflictAction) => void;
  applyToAll: boolean;
  onApplyToAll: (v: boolean) => void;
  /** Opens the two side by side (text files), when offered. */
  onCompare?: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}

const folderOf = (p: string) => p.replace(/[/\\][^/\\]*$/, '') || p;
/** Long paths keep both ends: "/home/u/domains/blan…/uploads/branding". */
const shortPath = (p: string, max = 46) => (p.length <= max ? p : `${p.slice(0, 16)}…${p.slice(-(max - 17))}`);
const when = (ms: number) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

const CONDITIONS: { id: ConflictAction; label: string }[] = [
  { id: 'overwrite', label: 'Always' },
  { id: 'newer', label: 'If newer' },
  { id: 'differentSize', label: 'If size differs' },
  { id: 'differentSizeOrNewer', label: 'If newer or size differs' },
];

function Badge({ children, strong }: { children: string; strong?: boolean }) {
  return (
    <span
      className={`px-1.5 py-px rounded-[4px] text-[10px] font-semibold leading-4 ${
        strong ? 'bg-brand-500/15 text-brand-600 dark:text-brand-300' : 'bg-surface-3 text-text-secondary border border-border'
      }`}
    >
      {children}
    </span>
  );
}

function Side({ title, side, other }: { title: string; side: ConflictSide | null; other: ConflictSide | null }) {
  const newer = !!side && !!other && side.time > other.time && !!other.time;
  const larger = !!side && !!other && side.size > other.size;
  const smaller = !!side && !!other && side.size < other.size;
  return (
    <div className="flex-1 min-w-0 p-3 rounded-[10px] border border-border bg-surface-2/60">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
        <File size={11} aria-hidden /> {title}
      </div>
      {side ? (
        <dl className="m-0 mt-2 space-y-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <dt className="sr-only">Size</dt>
            <dd className="m-0 text-[13px] font-semibold text-text-primary tabular-nums">{formatBytes(side.size)}</dd>
            {larger && <Badge>Larger</Badge>}
            {smaller && <Badge>Smaller</Badge>}
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <dt className="sr-only">Modified</dt>
            <dd className="m-0 text-[11.5px] text-text-secondary tabular-nums truncate">{when(side.time)}</dd>
            {newer && <Badge strong>Newer</Badge>}
          </div>
          <div className="min-w-0">
            <dt className="sr-only">Folder</dt>
            <dd className="m-0 font-mono text-[10.5px] text-text-muted truncate" title={side.path}>
              {shortPath(folderOf(side.path))}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="m-0 mt-2 text-[11.5px] text-text-muted">Details not available.</p>
      )}
    </div>
  );
}

function Choice({
  selected,
  onSelect,
  icon,
  title,
  detail,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  title: string;
  detail: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-[10px] border transition-colors ${
        selected ? 'border-brand-500 bg-brand-500/[0.06] shadow-[0_0_0_1px_var(--color-brand-500)]' : 'border-border hover:border-border-hover hover:bg-surface-hover/60'
      }`}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={onSelect}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left border-none bg-transparent cursor-pointer"
      >
        <span
          className={`w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center ${selected ? 'border-brand-500' : 'border-border-hover'}`}
          aria-hidden
        >
          {selected && <span className="w-2 h-2 rounded-full bg-brand-500" />}
        </span>
        <span className={`shrink-0 flex ${selected ? 'text-text-primary' : 'text-text-muted'}`} aria-hidden>
          {icon}
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-[12.5px] font-semibold text-text-primary">{title}</span>
          <span className="block text-[11px] text-text-secondary truncate">{detail}</span>
        </span>
      </button>
      {children}
    </div>
  );
}

export function ConflictDialog(p: Props) {
  const replacing = p.action !== 'rename' && p.action !== 'skip';
  const remaining = p.total - p.index;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      p.onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [p.onCancel]);

  const label =
    replacing && p.action !== 'overwrite' ? `Replace ${CONDITIONS.find((c) => c.id === p.action)!.label.toLowerCase()}` : confirmLabel(p.action);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="conflict-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={p.onCancel} />
      <div className="relative w-full max-w-[600px] max-h-[90vh] flex flex-col bg-surface-1 border border-border rounded-[14px] shadow-2xl overflow-hidden animate-fade-in text-xs text-left">
        {/* Title */}
        <div className="flex items-start gap-3 px-5 pt-4 pb-3">
          <div className="w-9 h-9 rounded-[9px] bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0 flex items-center justify-center">
            <AlertTriangle size={17} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="conflict-title" className="m-0 text-sm font-bold text-text-primary">
              This file already exists
            </h3>
            <p className="m-0 mt-0.5 font-mono text-[11.5px] text-text-secondary truncate" title={p.name}>
              {p.name}
            </p>
          </div>
          {p.total > 1 && (
            <span className="shrink-0 mt-0.5 px-2 py-0.5 rounded-full bg-surface-2 border border-border text-[10.5px] font-semibold text-text-secondary tabular-nums">
              {p.index} of {p.total}
            </span>
          )}
          <button
            type="button"
            aria-label="Cancel the transfer"
            onClick={p.onCancel}
            className="w-7 h-7 rounded-[6px] flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <div className="px-5 pb-4 space-y-4 overflow-y-auto">
          {/* The two files */}
          <div>
            <div className="flex items-center gap-2">
              <Side title="Incoming" side={p.incoming} other={p.existing} />
              <span className="w-7 h-7 rounded-full bg-surface-2 border border-border text-text-muted shrink-0 flex items-center justify-center" aria-hidden>
                <ArrowRight size={13} />
              </span>
              <Side title="Already there" side={p.existing} other={p.incoming} />
            </div>
            <div className="flex items-center gap-2 mt-2 min-h-[28px]">
              <p className="m-0 flex-1 text-[11.5px] text-text-secondary">{comparison(p.incoming, p.existing)}</p>
              {p.onCompare && (
                <button
                  type="button"
                  onClick={p.onCompare}
                  title="See the two files side by side before choosing"
                  className="shrink-0 h-7 px-2.5 rounded-[7px] border border-border bg-surface-1 hover:bg-surface-hover text-text-primary text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <GitCompare size={12} /> Compare contents
                </button>
              )}
            </div>
          </div>

          {/* What to do */}
          <div role="radiogroup" aria-label="What to do" className="space-y-2">
            <Choice
              selected={replacing}
              onSelect={() => !replacing && p.onAction('overwrite')}
              icon={<Replace size={15} />}
              title="Replace"
              detail="Put the incoming file in place of the one already there."
            >
              {replacing && (
                <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5 pl-10">
                  <span className="text-[10.5px] text-text-muted mr-0.5">Only:</span>
                  {CONDITIONS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={p.action === c.id}
                      onClick={() => p.onAction(c.id)}
                      className={`h-6 px-2 rounded-[6px] border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                        p.action === c.id ? 'border-brand-500 bg-brand-500 text-[#04131b]' : 'border-border bg-surface-1 text-text-secondary hover:border-border-hover hover:text-text-primary'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              )}
            </Choice>
            <Choice
              selected={p.action === 'rename'}
              onSelect={() => p.onAction('rename')}
              icon={<Copy size={15} />}
              title="Keep both"
              detail={`Save the incoming file as “${p.keepBothAs}”.`}
            />
            <Choice
              selected={p.action === 'skip'}
              onSelect={() => p.onAction('skip')}
              icon={<SkipForward size={15} />}
              title="Skip"
              detail="Leave the file that is there, and don't copy this one."
            />
          </div>

          {remaining > 0 && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={p.applyToAll} onChange={(e) => p.onApplyToAll(e.target.checked)} className="w-3.5 h-3.5 accent-[var(--color-brand-500)] cursor-pointer" />
              <span className="text-[11.5px] text-text-secondary">
                Do the same for the {remaining === 1 ? 'other file' : `other ${remaining} files`} that already exist
              </span>
            </label>
          )}
        </div>

        {/* Buttons */}
        <div className="flex items-center gap-2 px-5 py-3 border-t border-border bg-surface-2/50">
          <button
            type="button"
            onClick={p.onCancel}
            className="h-8 px-3 rounded-[7px] border border-border bg-transparent text-[11.5px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
          >
            Cancel transfer
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={p.onConfirm}
            className="h-8 px-4 rounded-[7px] border border-brand-500 bg-brand-500 text-[#04131b] text-[12px] font-semibold cursor-pointer shadow-sm shadow-brand-500/30 hover:brightness-110"
          >
            {label}
            {p.applyToAll && remaining > 0 ? ` (all ${p.total})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
