/**
 * "Find what changed": files under a folder changed in the last hour, day,
 * week or month, newest first. Open it with openChanged(...).
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { History, X, Loader2, FolderOpen, Copy, AlertTriangle } from 'lucide-react';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes } from '../../lib/formatters';

export interface ChangedFile {
  path: string;
  size: number;
  modified: string | null;
  changed: string | null;
}

export interface ChangedResult {
  files: ChangedFile[];
  complete: boolean;
  by_server: boolean;
}

interface Target {
  pane: 'local' | 'remote';
  connectionId: string;
  root: string;
}

const useChangedDialog = create<{ target: Target | null }>(() => ({ target: null }));

export function openChanged(target: Target): void {
  useChangedDialog.setState({ target });
}

export const PERIODS = [
  { label: 'Last hour', minutes: 60 },
  { label: '24 hours', minutes: 24 * 60 },
  { label: '7 days', minutes: 7 * 24 * 60 },
  { label: '30 days', minutes: 30 * 24 * 60 },
];

/**
 * The file's details changed recently but its modified time is more than a
 * day older: something set the time back (a common trick to hide a change).
 */
export function timeSetBack(f: ChangedFile): boolean {
  if (!f.modified || !f.changed) return false;
  return new Date(f.changed).getTime() - new Date(f.modified).getTime() > 24 * 3600 * 1000;
}

function ago(iso: string | null): string {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** `path` below `root`, for a shorter list. */
export function below(root: string, path: string): string {
  const r = root.replace(/[/\\]+$/, '');
  return path.startsWith(r + '/') || path.startsWith(r + '\\') ? path.slice(r.length + 1) : path;
}

const btn = 'h-7 px-2.5 rounded-md text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 border transition-colors';

export function ChangedDialog() {
  const target = useChangedDialog((s) => s.target);
  const [minutes, setMinutes] = useState(24 * 60);
  const [result, setResult] = useState<ChangedResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => useChangedDialog.setState({ target: null });

  useEffect(() => {
    if (!target) return;
    let live = true;
    setResult(null);
    setError(null);
    invoke<ChangedResult>('find_changed', { connectionId: target.connectionId, root: target.root, minutes })
      .then((r) => live && setResult(r))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [target, minutes]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [target]);

  if (!target) return null;

  const show = async (f: ChangedFile) => {
    const fs = useFileSystemStore.getState();
    const sep = target.connectionId === 'local' && f.path.includes('\\') ? '\\' : '/';
    const folder = f.path.slice(0, f.path.lastIndexOf(sep)) || sep;
    close();
    if (target.pane === 'remote') {
      await fs.navigateRemote(target.connectionId, folder);
      useFileSystemStore.getState().selectRemote(f.path, false);
    } else {
      await fs.navigateLocal(folder);
      useFileSystemStore.getState().selectLocal(f.path, false);
    }
  };

  const copyList = async () => {
    if (!result) return;
    const text = result.files.map((f) => `${f.modified ?? ''}\t${f.size}\t${f.path}`).join('\n');
    await navigator.clipboard.writeText(text);
    useToastStore.getState().addToast(`Copied ${result.files.length} line(s)`, 'success', 2500);
  };

  const flagged = result?.files.filter(timeSetBack).length ?? 0;
  const period = PERIODS.find((p) => p.minutes === minutes)?.label.toLowerCase() ?? '';

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="changed-title" className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={close} />
      <div className="relative w-full max-w-3xl max-h-[80vh] flex flex-col bg-surface-1 border border-border rounded-xl shadow-2xl text-left animate-scale-in overflow-hidden">
        <div className="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-border">
          <div className="p-2 rounded-lg bg-brand-500/10 text-brand-500 shrink-0">
            <History size={18} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="changed-title" className="m-0 text-sm font-bold text-text-primary">
              What changed
            </h3>
            <p className="m-0 mt-0.5 text-[11.5px] text-text-secondary truncate">
              Files changed in <span className="font-mono text-[11px]">{target.root}</span> and the folders in it.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>

        <div className="flex items-center gap-1.5 px-5 py-2 border-b border-border bg-surface-2/50" role="radiogroup" aria-label="How far back">
          {PERIODS.map((p) => (
            <button
              key={p.minutes}
              type="button"
              role="radio"
              aria-checked={minutes === p.minutes}
              onClick={() => setMinutes(p.minutes)}
              className={`${btn} ${minutes === p.minutes ? 'border-brand-500 bg-brand-500/10 text-brand-600 dark:text-brand-300' : 'border-border bg-surface-1 text-text-secondary hover:bg-surface-hover'}`}
            >
              {p.label}
            </button>
          ))}
          <div className="flex-1" />
          <button type="button" disabled={!result?.files.length} onClick={() => void copyList()} className={`${btn} border-border bg-surface-1 text-text-secondary hover:bg-surface-hover disabled:opacity-40 disabled:cursor-default`}>
            <Copy size={12} /> Copy list
          </button>
        </div>

        {flagged > 0 && (
          <p className="m-0 px-5 py-2 text-[11.5px] text-accent-amber bg-accent-amber/10 border-b border-accent-amber/20 flex items-center gap-2">
            <AlertTriangle size={13} className="shrink-0" />
            {flagged} file{flagged === 1 ? '' : 's'} had {flagged === 1 ? 'its' : 'their'} date set back: changed recently, but dated earlier. Worth a look.
          </p>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto">
          {error ? (
            <p className="m-0 p-5 text-xs text-accent-red">{error}</p>
          ) : result === null ? (
            <p className="m-0 p-5 text-xs text-text-muted inline-flex items-center gap-2">
              <Loader2 size={13} className="animate-spin" /> Looking through the folders…
            </p>
          ) : result.files.length === 0 ? (
            <div className="py-10 flex flex-col items-center gap-1 text-center">
              <History size={20} className="text-text-muted opacity-60" />
              <p className="m-0 text-xs font-semibold text-text-secondary">Nothing changed in the {period}</p>
              {!result.complete && <p className="m-0 text-[11px] text-text-muted">Not every folder could be read in time.</p>}
            </div>
          ) : (
            <ul role="list" className="m-0 p-0 list-none divide-y divide-border">
              {result.files.map((f) => {
                const setBack = timeSetBack(f);
                return (
                  <li key={f.path} className="group flex items-center gap-3 px-5 h-10 hover:bg-surface-hover/60" onDoubleClick={() => void show(f)}>
                    <span className="w-24 shrink-0 text-[11px] text-text-muted tabular-nums" title={f.modified ? new Date(f.modified).toLocaleString() : ''}>
                      {ago(setBack ? f.changed : f.modified)}
                    </span>
                    <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-text-primary" title={f.path}>
                      {below(target.root, f.path)}
                    </span>
                    {setBack && (
                      <span
                        className="shrink-0 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-accent-amber/15 text-accent-amber"
                        title={`Changed ${f.changed ? new Date(f.changed).toLocaleString() : ''}, but dated ${f.modified ? new Date(f.modified).toLocaleString() : ''}`}
                      >
                        Date set back
                      </span>
                    )}
                    <span className="w-16 shrink-0 text-right text-[11px] text-text-muted">{formatBytes(f.size)}</span>
                    <button type="button" onClick={() => void show(f)} className={`${btn} border-border bg-surface-1 text-text-primary hover:bg-surface-hover opacity-0 group-hover:opacity-100 focus:opacity-100`} title="Show it in its folder">
                      <FolderOpen size={12} /> Show
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {result && (
          <p className="m-0 px-5 py-2 border-t border-border text-[11px] text-text-muted">
            {result.files.length} file{result.files.length === 1 ? '' : 's'}, newest first.
            {!result.complete && ' The search stopped early (very many files or slow folders): there may be more.'}
            {result.by_server ? ' Searched on the server.' : ''}
          </p>
        )}
      </div>
    </div>
  );
}
