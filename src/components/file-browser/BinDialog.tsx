/**
 * A server's bin: what was deleted there, to put back or erase for good.
 * Open it with openBin(connectionId).
 */
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { Trash2, RotateCcw, X, Folder, File as FileIcon, Loader2, Undo2, Search } from 'lucide-react';
import { ago, binHome, binMatches, daysLeft, groupByDay, shortPath } from './binView';
import * as api from '../../lib/tauri-api';
import type { BinItem } from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { useSafetyStore } from '../../lib/safety';
import { formatBytes } from '../../lib/formatters';

const useBinDialog = create<{ connectionId: string | null }>(() => ({ connectionId: null }));

export function openBin(connectionId: string): void {
  useBinDialog.setState({ connectionId });
}

const btn = 'h-8 px-3 rounded-[7px] text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-default transition-colors';

export function BinDialog() {
  const connectionId = useBinDialog((s) => s.connectionId);
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const binDays = useSafetyStore((s) => s.binDays);
  const [items, setItems] = useState<BinItem[] | null>(null);
  const [root, setRoot] = useState('');
  const [roots, setRoots] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const close = () => useBinDialog.setState({ connectionId: null });

  const session = connectionId ? sessions[connectionId] : undefined;
  const server = (session?.profileId && profiles.find((p) => p.id === session.profileId)?.name) || session?.info.host || 'this server';

  const load = useCallback(() => {
    if (!connectionId) return;
    setError(null);
    api
      .binList(connectionId)
      .then((r) => {
        setItems(r.items);
        setRoot(r.root);
        setRoots(r.roots ?? [r.root]);
        setPicked(new Set());
      })
      .catch((e) => setError(String(e)));
  }, [connectionId]);

  useEffect(() => {
    setItems(null);
    setQuery('');
    load();
  }, [load]);

  useEffect(() => {
    if (!connectionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        // First Escape clears the search, the next closes.
        if (query) setQuery('');
        else close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [connectionId, busy, query]);

  if (!connectionId) return null;

  const refreshPane = () => {
    const fs = useFileSystemStore.getState();
    const front = fs.tabs.find((t) => t.id === fs.activeTabId);
    if (front?.connectionId === connectionId) void fs.refreshRemote(connectionId);
  };

  const restore = async (ids: string[]) => {
    setBusy(true);
    try {
      const out = await api.binRestore(connectionId, ids);
      const bad = out.filter((o) => o.error);
      const good = out.filter((o) => o.restored_to);
      if (good.length) useToastStore.getState().addToast(good.length === 1 ? `Put back as ${good[0].restored_to}` : `Put back ${good.length} items`, 'success', 4000);
      if (bad.length) useToastStore.getState().addToast(`Could not put back ${bad.length}: ${bad[0].error}`, 'error');
      refreshPane();
    } catch (e) {
      useToastStore.getState().addToast(`Could not put back: ${e}`, 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  const erase = async (ids?: string[]) => {
    const n = ids ? ids.length : items?.length ?? 0;
    const ok = await useModalStore
      .getState()
      .confirm(ids ? 'Delete permanently' : 'Empty the bin', `${ids ? `Delete ${n === 1 ? 'this item' : `${n} items`}` : `Delete everything in the bin of ${server}`} permanently? This cannot be undone.`, {
        danger: true,
        confirmLabel: ids ? 'Delete permanently' : 'Empty the bin',
      });
    if (!ok) return;
    setBusy(true);
    try {
      await api.binErase(connectionId, ids);
    } catch (e) {
      useToastStore.getState().addToast(`Could not delete: ${e}`, 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const all = items ?? [];
  const shown = all.filter((i) => binMatches(i, query));
  const groups = groupByDay(shown);
  const home = binHome(root);
  // Where items are kept: the bins that hold some, else the login folder's.
  const used = Array.from(new Set(all.map((i) => i.bin).filter((b): b is string => !!b)));
  const kept = used.length ? used : roots.length ? roots.slice(0, 1) : [root];
  const pickedIds = Array.from(picked).filter((id) => all.some((i) => i.id === id));
  const allShownPicked = shown.length > 0 && shown.every((i) => picked.has(i.id));
  const someShownPicked = shown.some((i) => picked.has(i.id));
  const knownSize = all.reduce((n, i) => n + (i.size ?? 0), 0);
  const pickAll = () =>
    setPicked((p) => {
      const n = new Set(p);
      for (const i of shown) {
        if (allShownPicked) n.delete(i.id);
        else n.add(i.id);
      }
      return n;
    });

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="bin-title" className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => !busy && close()} />
      <div className="relative w-full max-w-2xl max-h-[min(600px,85vh)] flex flex-col bg-surface-1 border border-border rounded-[14px] shadow-2xl text-left animate-scale-in overflow-hidden">
        {/* Title */}
        <div className="flex items-start gap-3 px-5 pt-4 pb-3">
          <div className="w-9 h-9 rounded-[9px] bg-surface-2 border border-border text-text-secondary shrink-0 flex items-center justify-center">
            <Trash2 size={17} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="bin-title" className="m-0 text-sm font-bold text-text-primary truncate">
              Bin of {server}
            </h3>
            <p className="m-0 mt-0.5 text-[11.5px] text-text-secondary">
              Deleted items wait here for {binDays} days, then they are erased.{' '}
              <button
                type="button"
                onClick={() => {
                  close();
                  window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'safety' } }));
                }}
                className="p-0 border-none bg-transparent text-[11.5px] font-semibold text-brand-600 dark:text-brand-300 hover:underline cursor-pointer"
              >
                Change
              </button>
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="w-7 h-7 rounded-[6px] flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>

        {/* Select all, count, search */}
        {all.length > 0 && (
          <div className="flex items-center gap-3 px-5 py-2 border-y border-border bg-surface-2/50">
            <input
              type="checkbox"
              aria-label={allShownPicked ? 'Select none' : 'Select all'}
              checked={allShownPicked}
              ref={(el) => {
                if (el) el.indeterminate = someShownPicked && !allShownPicked;
              }}
              onChange={pickAll}
              className="accent-[var(--color-brand-500)] cursor-pointer"
            />
            <span className="text-[11px] text-text-secondary">
              {all.length} {all.length === 1 ? 'item' : 'items'}
              {knownSize > 0 ? ` · ${formatBytes(knownSize)}` : ''}
            </span>
            <div className="flex-1" />
            <label className="relative flex items-center">
              <Search size={12} className="absolute left-2 text-text-muted pointer-events-none" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search the bin"
                aria-label="Search the bin"
                className="w-52 h-7 pl-7 pr-2 rounded-[7px] border border-border bg-surface-1 text-[11.5px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
              />
            </label>
          </div>
        )}

        {/* The items, newest first, by day */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {error ? (
            <p className="m-0 p-5 text-xs text-accent-red">{error}</p>
          ) : items === null ? (
            <p className="m-0 p-5 text-xs text-text-muted inline-flex items-center gap-2">
              <Loader2 size={13} className="animate-spin" /> Reading the bin…
            </p>
          ) : all.length === 0 ? (
            <div className="min-h-[260px] h-full flex flex-col items-center justify-center gap-2 text-center px-8 border-t border-border">
              <div className="w-12 h-12 rounded-full bg-surface-2 border border-border flex items-center justify-center text-text-muted">
                <Trash2 size={20} />
              </div>
              <p className="m-0 text-[13px] font-semibold text-text-primary">The bin is empty</p>
              <p className="m-0 text-[11.5px] text-text-muted max-w-xs">What you delete on {server} waits here for {binDays} days, ready to put back.</p>
            </div>
          ) : shown.length === 0 ? (
            <p className="m-0 p-8 text-center text-xs text-text-muted">Nothing in the bin matches “{query.trim()}”.</p>
          ) : (
            groups.map((g) => (
              <section key={g.label} aria-label={g.label}>
                <h4 className="sticky top-0 z-[1] m-0 px-5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-muted bg-surface-1/95 backdrop-blur-sm border-b border-border">
                  {g.label}
                </h4>
                <ul role="list" className="m-0 p-0 list-none">
                  {g.items.map((i) => {
                    const folder = i.original_path ? i.original_path.replace(/\/[^/]*$/, '') || '/' : '';
                    const left = daysLeft(i.deleted_at, binDays);
                    const isPicked = picked.has(i.id);
                    return (
                      <li
                        key={i.id}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('button, input')) return;
                          toggle(i.id);
                        }}
                        className={`group flex items-center gap-3 px-5 h-14 border-b border-border/60 cursor-pointer transition-colors ${
                          isPicked ? 'bg-brand-500/[0.07]' : 'hover:bg-surface-hover/70'
                        }`}
                      >
                        <input type="checkbox" aria-label={`Select ${i.name}`} checked={isPicked} onChange={() => toggle(i.id)} className="accent-[var(--color-brand-500)] cursor-pointer" />
                        <span className="w-8 h-8 rounded-[8px] bg-surface-2 border border-border flex items-center justify-center text-text-secondary shrink-0" aria-hidden>
                          {i.is_dir ? <Folder size={14} /> : <FileIcon size={14} />}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="truncate text-[12.5px] font-semibold text-text-primary" title={i.name}>
                            {i.name}
                          </div>
                          <div className="truncate text-[11px] text-text-muted" title={i.original_path || undefined}>
                            {folder ? (
                              <>
                                from <span className="font-mono text-[10.5px]">{shortPath(folder, home)}</span>
                              </>
                            ) : (
                              'Where it came from is not known'
                            )}
                            {i.size != null ? ` · ${formatBytes(i.size)}` : ''}
                          </div>
                        </div>
                        <div className="w-28 shrink-0 text-right leading-tight">
                          <div className="text-[11px] text-text-secondary">{ago(i.deleted_at)}</div>
                          <div className={`text-[10.5px] ${left <= 3 ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-text-muted'}`}>
                            {left === 0 ? 'erased today' : `erased in ${left} day${left === 1 ? '' : 's'}`}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy || !i.original_path}
                          onClick={() => void restore([i.id])}
                          className={`${btn} border border-border bg-surface-1 text-text-primary hover:bg-surface-hover hover:border-border-hover`}
                          title={i.original_path ? `Put back in ${folder}` : 'Where this came from is not known'}
                        >
                          <Undo2 size={12} /> Put back
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void erase([i.id])}
                          aria-label={`Delete ${i.name} permanently`}
                          title="Delete permanently"
                          className="w-8 h-8 rounded-[7px] border border-transparent bg-transparent text-text-muted flex items-center justify-center cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-600 hover:bg-red-500/10 hover:border-red-500/30 transition-all disabled:cursor-default"
                        >
                          <Trash2 size={13} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>

        {/* Actions: for what is selected, else the whole bin */}
        <div className="flex items-center gap-2 px-5 py-3 border-t border-border bg-surface-2/50 min-h-[56px]">
          {pickedIds.length > 0 ? (
            <>
              <span className="text-[11.5px] font-semibold text-text-primary">{pickedIds.length} selected</span>
              <button type="button" onClick={() => setPicked(new Set())} className="p-0 border-none bg-transparent text-[11.5px] text-text-muted hover:text-text-primary hover:underline cursor-pointer">
                Clear
              </button>
              <div className="flex-1" />
              <button type="button" disabled={busy} onClick={() => void erase(pickedIds)} className={`${btn} border border-red-500/50 bg-transparent text-red-600 dark:text-red-400 hover:bg-red-500/10`}>
                <Trash2 size={12} /> Delete permanently
              </button>
              <button type="button" disabled={busy} onClick={() => void restore(pickedIds)} className={`${btn} border border-brand-500 bg-brand-500 text-[#04131b] hover:brightness-110`}>
                {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Put back {pickedIds.length}
              </button>
            </>
          ) : (
            <>
              <span className="text-[11px] text-text-muted truncate" title={kept.join('\n')}>
                Kept in{' '}
                {kept.map((r, i) => (
                  <span key={r}>
                    {i > 0 ? (i === kept.length - 1 ? ' and ' : ', ') : ''}
                    <span className="font-mono text-[10.5px]">{shortPath(r, home)}</span>
                  </span>
                ))}{' '}
                on the server
              </span>
              <div className="flex-1" />
              <button type="button" disabled={busy || !all.length} onClick={() => void erase()} className={`${btn} border border-red-500/50 bg-transparent text-red-600 dark:text-red-400 hover:bg-red-500/10`}>
                <Trash2 size={12} /> Empty the bin
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
