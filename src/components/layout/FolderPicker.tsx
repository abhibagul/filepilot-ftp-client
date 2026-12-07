import { useEffect, useState } from 'react';
import { X, Folder, ArrowUp, Loader2 } from 'lucide-react';
import * as api from '../../lib/tauri-api';
import { Breadcrumbs } from '../file-browser/Breadcrumbs';
import { getParentPath } from '../../stores/fileSystemStore';
import type { RemoteEntry } from '../../types/file';

interface Props {
  /** null = this computer. */
  connectionId: string | null;
  initialPath: string;
  title: string;
  onPick: (path: string) => void;
  onClose: () => void;
}

/** Browse the folders of a connection (or this computer) and pick one. */
export function FolderPicker({ connectionId, initialPath, title, onPick, onClose }: Props) {
  const isLocal = connectionId === null;
  const [path, setPath] = useState(initialPath || (isLocal ? '' : '.'));
  const [folders, setFolders] = useState<RemoteEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const localRoot = navigator.userAgent.includes('Windows') ? 'C:\\' : '/';
    const target = path || (isLocal ? localRoot : '.');
    (isLocal ? api.listLocalDirectory(target) : api.listDirectory(connectionId!, target))
      .then((res) => {
        if (cancelled) return;
        // Show where we really are (e.g. "." resolved to the home folder).
        if (res.resolved_path && res.resolved_path !== path) setPath(res.resolved_path);
        setFolders(res.entries.filter((e) => e.entry_type === 'directory' && e.path !== 'PARENT_DIR'));
      })
      .catch((e) => !cancelled && setError(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [path, connectionId, isLocal]);

  const parent = getParentPath(path, isLocal);

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[95] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-lg h-[60vh] flex flex-col rounded-xl border border-border bg-surface-1 shadow-2xl text-left">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex items-center gap-1 px-3 py-2 border-b border-border bg-surface-2">
          <button
            type="button"
            onClick={() => setPath(parent)}
            disabled={parent === path}
            aria-label="Up one folder"
            title="Up one folder"
            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-30"
          >
            <ArrowUp size={14} />
          </button>
          <div className="flex-1 min-w-0">
            <Breadcrumbs path={path} onNavigate={setPath} />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="h-full flex items-center justify-center text-text-muted">
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : error ? (
            <div className="p-4 text-xs text-accent-red">{error}</div>
          ) : folders.length === 0 ? (
            <div className="p-4 text-xs text-text-muted">No subfolders.</div>
          ) : (
            <ul>
              {folders.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    onDoubleClick={() => setPath(f.path)}
                    onClick={() => setPath(f.path)}
                    className="w-full flex items-center gap-2 px-4 py-1.5 text-left text-xs text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
                  >
                    <Folder size={14} className="text-brand-400 shrink-0" />
                    <span className="truncate">{f.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border">
          <span className="text-xs text-text-muted font-mono truncate" title={path}>
            {path}
          </span>
          <div className="flex gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 rounded-md border border-border bg-transparent text-xs text-text-primary hover:bg-surface-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onPick(path)}
              disabled={!path || !!error}
              className="h-8 px-4 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
            >
              Use this folder
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
