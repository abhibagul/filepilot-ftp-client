/**
 * A server's bin: what was deleted there, to put back or erase for good.
 * Open it with openBin(connectionId).
 */
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { Trash2, RotateCcw, X, Folder, File as FileIcon, Loader2, Undo2 } from 'lucide-react';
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

function ago(secs: number): string {
  const s = Math.max(0, Date.now() / 1000 - secs);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

const btn = 'h-8 px-3 rounded-lg text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-default transition-colors';

export function BinDialog() {
  const connectionId = useBinDialog((s) => s.connectionId);
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const binDays = useSafetyStore((s) => s.binDays);
  const [items, setItems] = useState<BinItem[] | null>(null);
  const [root, setRoot] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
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
        setPicked(new Set());
      })
      .catch((e) => setError(String(e)));
  }, [connectionId]);

  useEffect(() => {
    setItems(null);
    load();
  }, [load]);

  useEffect(() => {
    if (!connectionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [connectionId, busy]);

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
  const pickedIds = Array.from(picked);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="bin-title" className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => !busy && close()} />
      <div className="relative w-full max-w-2xl max-h-[80vh] flex flex-col bg-surface-1 border border-border rounded-xl shadow-2xl text-left animate-scale-in overflow-hidden">
        <div className="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-border">
          <div className="p-2 rounded-lg bg-brand-500/10 text-brand-500 shrink-0">
            <Trash2 size={18} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="bin-title" className="m-0 text-sm font-bold text-text-primary">
              Bin of {server}
            </h3>
            <p className="m-0 mt-0.5 text-[11.5px] text-text-secondary">
              What was deleted here, kept for {binDays} days. <span className="font-mono text-[11px] text-text-muted">{root}</span>
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {error ? (
            <p className="m-0 p-5 text-xs text-accent-red">{error}</p>
          ) : items === null ? (
            <p className="m-0 p-5 text-xs text-text-muted inline-flex items-center gap-2">
              <Loader2 size={13} className="animate-spin" /> Reading the bin…
            </p>
          ) : items.length === 0 ? (
            <div className="py-10 flex flex-col items-center gap-1 text-center">
              <Trash2 size={20} className="text-text-muted opacity-60" />
              <p className="m-0 text-xs font-semibold text-text-secondary">The bin is empty</p>
              <p className="m-0 text-[11px] text-text-muted">What you delete on this server waits here, ready to put back.</p>
            </div>
          ) : (
            <ul role="list" className="m-0 p-0 list-none divide-y divide-border">
              {items.map((i) => {
                const folder = i.original_path ? i.original_path.replace(/\/[^/]*$/, '') || '/' : 'unknown folder';
                return (
                  <li key={i.id} className="group flex items-center gap-3 px-5 h-12 hover:bg-surface-hover/60">
                    <input type="checkbox" aria-label={`Select ${i.name}`} checked={picked.has(i.id)} onChange={() => toggle(i.id)} className="accent-[var(--color-brand-500)]" />
                    {i.is_dir ? <Folder size={15} className="text-brand-500 shrink-0" /> : <FileIcon size={15} className="text-text-muted shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <div className="truncate text-xs font-semibold text-text-primary">{i.name}</div>
                      <div className="truncate text-[11px] text-text-muted">
                        from <span className="font-mono text-[10.5px]">{folder}</span> · {ago(i.deleted_at)}
                        {i.size != null ? ` · ${formatBytes(i.size)}` : ''}
                      </div>
                    </div>
                    <button type="button" disabled={busy || !i.original_path} onClick={() => void restore([i.id])} className={`${btn} border border-border bg-surface-1 text-text-primary hover:bg-surface-hover`} title={i.original_path ? `Put back in ${folder}` : 'Where this came from is not known'}>
                      <Undo2 size={12} /> Put back
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-2 px-5 py-3 border-t border-border bg-surface-2/50">
          <button type="button" disabled={busy || !items?.length} onClick={() => void erase()} className={`${btn} border border-border bg-transparent text-accent-red hover:bg-accent-red/10`}>
            <Trash2 size={12} /> Empty the bin
          </button>
          <div className="flex-1" />
          {pickedIds.length > 0 && (
            <>
              <button type="button" disabled={busy} onClick={() => void erase(pickedIds)} className={`${btn} border border-border bg-transparent text-text-secondary hover:text-accent-red`}>
                Delete {pickedIds.length} permanently
              </button>
              <button type="button" disabled={busy} onClick={() => void restore(pickedIds)} className={`${btn} border-none bg-brand-600 hover:bg-brand-500 text-white`}>
                {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Put back {pickedIds.length}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
