import { useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { X, ArrowDown, FolderOpen, Loader2, Info } from 'lucide-react';
import { useFileSystemStore, joinPath, getDefaultLocalPath } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { waitForTransfer } from '../../stores/transferStore';
import { migrateFolders, previewMigration, type MigrationPreview } from '../../lib/tauri-api';
import { formatBytes } from '../../lib/formatters';
import { FolderPicker } from './FolderPicker';
import { Select } from '../ui/Select';

interface MigrationWizardModalProps {
  onClose: () => void;
}

/** "local", "conn:<connection id>" or "profile:<profile id>". */
type EndpointValue = string;

const LOCAL = 'local';

function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  const name = trimmed.split(/[/\\]/).pop() || '';
  // A drive or filesystem root ("C:\", "/") has no folder name.
  return name.endsWith(':') || name === '.' ? '' : name;
}

export function MigrationWizardModal({ onClose }: MigrationWizardModalProps) {
  const { localPath, remotePath, activePane, leftConnectionId } = useFileSystemStore(useShallow((s) => ({ localPath: s.localPath, remotePath: s.remotePath, activePane: s.activePane, leftConnectionId: s.leftConnectionId })));
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const toast = useToastStore.getState().addToast;

  // Start from the two panes: the focused one is the source.
  const leftEndpoint = leftConnectionId ? `conn:${leftConnectionId}` : LOCAL;
  const rightEndpoint = activeConnection ? `conn:${activeConnection.connection_id}` : LOCAL;
  const fromRight = activePane === 'remote' && !!activeConnection;
  const [src, setSrc] = useState<EndpointValue>(fromRight ? rightEndpoint : leftEndpoint);
  const [dest, setDest] = useState<EndpointValue>(fromRight ? leftEndpoint : rightEndpoint);
  const [srcPath, setSrcPath] = useState(fromRight ? remotePath : localPath);
  // An unconnected right pane has no real folder to offer.
  const [destPath, setDestPath] = useState(fromRight ? localPath : activeConnection ? remotePath : '');

  const [move, setMove] = useState(false);
  const [skipUnchanged, setSkipUnchanged] = useState(true);
  const [intoNamedFolder, setIntoNamedFolder] = useState(true);
  const [concurrency, setConcurrency] = useState(4);
  const [exclude, setExclude] = useState('');
  const excludeList = () =>
    exclude
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
  const [busy, setBusy] = useState<'preview' | 'start' | 'connect' | null>(null);
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ side: 'src' | 'dest'; connectionId: string | null } | null>(null);
  /** Connections this wizard opened (closed again when the job ends). */
  const openedRef = useRef<Set<string>>(new Set());

  const openProfileIds = new Set(Object.values(sessions).map((s) => s.profileId).filter(Boolean));
  const endpointLabel = (value: EndpointValue) => {
    if (value === LOCAL) return 'This computer';
    if (value.startsWith('conn:')) {
      const s = sessions[value.slice(5)];
      const p = s?.profileId ? profiles.find((x) => x.id === s.profileId) : undefined;
      return p ? p.name : s ? `${s.info.protocol.toUpperCase()} ${s.info.host}` : 'Connection';
    }
    return profiles.find((p) => p.id === value.slice(8))?.name || 'Saved connection';
  };

  /** The connection to use for an endpoint, connecting a saved profile in
   *  the background if needed (null = this computer). */
  const resolve = async (side: 'src' | 'dest'): Promise<string | null> => {
    const value = side === 'src' ? src : dest;
    if (value === LOCAL) return null;
    if (value.startsWith('conn:')) return value.slice(5);
    const profile = profiles.find((p) => p.id === value.slice(8));
    if (!profile) throw new Error('That saved connection no longer exists.');
    const { connectionId, opened } = await useConnectionStore.getState().connectInBackground(profile);
    if (opened) openedRef.current.add(connectionId);
    // The profile now appears under "Open connections"; select that entry.
    const connValue = `conn:${connectionId}`;
    if (src === value) setSrc(connValue);
    if (dest === value) setDest(connValue);
    return connectionId;
  };

  /** A sensible starting folder for an endpoint: the folder a pane shows
   *  for it, else its home ("" = home of the server, chosen on Browse). */
  const pathFor = (value: EndpointValue): string => {
    const fs = useFileSystemStore.getState();
    if (value === LOCAL) {
      if (!fs.leftConnectionId) return fs.localPath;
      const tab = fs.tabs.find((t) => !t.leftConnectionId && t.localPath);
      return tab?.localPath || getDefaultLocalPath();
    }
    if (!value.startsWith('conn:')) return '';
    const id = value.slice(5);
    if (fs.leftConnectionId === id) return fs.localPath;
    if (activeConnection?.connection_id === id) return fs.remotePath;
    for (const t of fs.tabs) {
      if (t.leftConnectionId === id) return t.localPath;
      if (t.connectionId === id) return t.remotePath;
    }
    return '';
  };

  const changeEndpoint = (side: 'src' | 'dest', value: EndpointValue) => {
    if (side === 'src') {
      setSrc(value);
      setSrcPath(pathFor(value));
    } else {
      setDest(value);
      setDestPath(pathFor(value));
    }
    resetPreview();
  };

  const isLocal = (value: EndpointValue) => value === LOCAL;
  const finalDest = useMemo(() => {
    const name = baseName(srcPath);
    if (!intoNamedFolder || !name || !destPath) return destPath;
    return joinPath(destPath, name, isLocal(dest));
  }, [intoNamedFolder, srcPath, destPath, dest]);

  const resetPreview = () => {
    setPreview(null);
    setError(null);
  };

  const browse = async (side: 'src' | 'dest') => {
    setError(null);
    setBusy('connect');
    try {
      const connectionId = await resolve(side);
      setPicker({ side, connectionId });
    } catch (e) {
      setError(`Could not connect: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const validate = (): string | null => {
    if (!srcPath.trim() || !destPath.trim()) return 'Choose both a source and a destination folder.';
    if (src === dest) {
      const a = srcPath.replace(/[/\\]+$/, '');
      const b = finalDest.replace(/[/\\]+$/, '');
      if (a === b) return 'Source and destination are the same folder.';
      if (b.startsWith(a + '/') || b.startsWith(a + '\\')) return 'The destination is inside the source folder.';
    }
    return null;
  };

  const runPreview = async () => {
    const invalid = validate();
    if (invalid) return setError(invalid);
    setBusy('preview');
    setError(null);
    try {
      const [s, d] = [await resolve('src'), await resolve('dest')];
      const p = await previewMigration(s, srcPath, d, finalDest, skipUnchanged, excludeList());
      // Tolerate a partial answer rather than failing to render.
      setPreview({
        files: p?.files ?? 0,
        bytes: p?.bytes ?? 0,
        to_copy: p?.to_copy ?? 0,
        bytes_to_copy: p?.bytes_to_copy ?? 0,
        unchanged: p?.unchanged ?? 0,
        links_skipped: p?.links_skipped ?? 0,
        excluded: p?.excluded ?? 0,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const start = async () => {
    const invalid = validate();
    if (invalid) return setError(invalid);
    setBusy('start');
    setError(null);
    try {
      const [s, d] = [await resolve('src'), await resolve('dest')];
      const id = await migrateFolders(s, srcPath, d, finalDest, move, { skipUnchanged, concurrency, exclude: excludeList() });
      toast('Migration started. Follow it under Transfers → Queue; a report is shown when it finishes.', 'success', 6000);
      // Close the connections opened only for this job once it is done.
      const opened = Array.from(openedRef.current);
      if (opened.length) {
        void waitForTransfer(id).then(() => {
          const fs = useFileSystemStore.getState();
          for (const c of opened) {
            const shown = fs.tabs.some((t) => t.connectionId === c || t.leftConnectionId === c);
            if (!shown) useConnectionStore.getState().disconnect(c).catch(() => {});
          }
        });
      }
      onClose();
    } catch (e) {
      setError(`Could not start: ${e}`);
      setBusy(null);
    }
  };

  const closeUnused = () => {
    // Connections opened for browsing or a preview but not used for a job.
    for (const c of openedRef.current) useConnectionStore.getState().disconnect(c).catch(() => {});
    onClose();
  };

  const endpointSelect = (value: EndpointValue, onChange: (v: EndpointValue) => void, label: string) => (
    <div className="w-52 shrink-0">
      <Select
        value={value}
        onChange={(v) => onChange(v)}
        aria-label={label}
        options={[
          { value: LOCAL, label: 'This computer' },
          ...Object.values(sessions).map((s) => ({
            value: `conn:${s.info.connection_id}`,
            label: endpointLabel(`conn:${s.info.connection_id}`),
            group: 'Open connections',
          })),
          ...profiles
            .filter((p) => !openProfileIds.has(p.id))
            .map((p) => ({ value: `profile:${p.id}`, label: p.name, group: 'Saved connections' })),
        ]}
      />
    </div>
  );

  const pathRow = (side: 'src' | 'dest') => {
    const value = side === 'src' ? srcPath : destPath;
    const set = side === 'src' ? setSrcPath : setDestPath;
    return (
      <div className="flex gap-2">
        {endpointSelect(side === 'src' ? src : dest, (v) => changeEndpoint(side, v), side === 'src' ? 'Source' : 'Destination')}
        <input
          type="text"
          value={value}
          onChange={(e) => {
            set(e.target.value);
            resetPreview();
          }}
          placeholder={side === 'src' ? 'Folder (or file) to copy' : 'Destination folder'}
          aria-label={side === 'src' ? 'Source path' : 'Destination path'}
          className="flex-1 min-w-0 h-8 px-2.5 bg-surface-1 border border-border rounded-md text-xs font-mono text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
        />
        <button
          type="button"
          onClick={() => browse(side)}
          disabled={busy !== null}
          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer disabled:opacity-50"
        >
          <FolderOpen size={13} /> Browse
        </button>
      </div>
    );
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={closeUnused} />
      <div className="relative w-full max-w-2xl bg-surface-1 border border-border rounded-xl shadow-2xl flex flex-col text-left">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">Copy or move a folder</h3>
            <p className="text-xs text-text-muted">Between this computer, servers and cloud storage — files stream directly, nothing is stored in between.</p>
          </div>
          <button
            aria-label="Close"
            onClick={closeUnused}
            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">From</div>
            {pathRow('src')}
          </div>
          <div className="flex justify-center text-text-muted">
            <ArrowDown size={16} />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">To</div>
            {pathRow('dest')}
            {baseName(srcPath) && (
            <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={intoNamedFolder}
                onChange={(e) => {
                  setIntoNamedFolder(e.target.checked);
                  resetPreview();
                }}
                className="accent-[#00b857]"
              />
              Put it in a folder named “{baseName(srcPath)}” inside the destination
            </label>
            )}
            <div className="text-xs text-text-muted">
              {finalDest ? (
                <>
                  Files go to <span className="font-mono text-text-secondary break-all">{finalDest}</span> on {endpointLabel(dest)}
                </>
              ) : (
                <>Choose the folder on {endpointLabel(dest)} that files go to.</>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-border">
            <div className="space-y-1" role="radiogroup" aria-labelledby="migration-mode-label">
              <div id="migration-mode-label" className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Mode</div>
              <label className="flex items-center gap-2 min-h-[28px] text-xs text-text-primary cursor-pointer">
                <input type="radio" name="migration-mode" checked={!move} onChange={() => setMove(false)} className="accent-[#00b857] w-4 h-4" />
                Copy (keep the source)
              </label>
              <label className="flex items-center gap-2 min-h-[28px] text-xs text-text-primary cursor-pointer">
                <input type="radio" name="migration-mode" checked={move} onChange={() => setMove(true)} className="accent-[#00b857] w-4 h-4" />
                Move (delete the source once every file is copied)
              </label>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Options</div>
              <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={skipUnchanged}
                  onChange={(e) => {
                    setSkipUnchanged(e.target.checked);
                    resetPreview();
                  }}
                  className="accent-[#00b857] mt-0.5"
                />
                <span>
                  Skip files already at the destination
                  <span className="block text-text-muted">Same size and not older — re-running resumes an interrupted job.</span>
                </span>
              </label>
              <label className="block space-y-1 text-xs text-text-primary">
                <span>Leave out</span>
                <input
                  value={exclude}
                  onChange={(e) => {
                    setExclude(e.target.value);
                    resetPreview();
                  }}
                  placeholder="node_modules, .git, *.tmp"
                  title="Names or patterns, separated by commas: *.log matches any .log file; /build only the build folder at the top"
                  className="w-full h-7 px-2 bg-surface-1 border border-border rounded text-xs font-mono text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-text-primary">
                Files at once
                <Select
                  value={concurrency}
                  onChange={setConcurrency}
                  size="sm"
                  fullWidth={false}
                  aria-label="Files at once"
                  options={[1, 2, 4, 8].map((n) => ({ value: n, label: String(n) }))}
                />
              </label>
            </div>
          </div>

          {preview && (
            <div className="rounded-md border border-border bg-surface-2 px-3 py-2.5 text-xs text-text-primary space-y-0.5">
              <div>
                <b>{preview.files.toLocaleString()}</b> file(s), {formatBytes(preview.bytes)} in total.
              </div>
              <div>
                Will copy <b>{preview.to_copy.toLocaleString()}</b> file(s) ({formatBytes(preview.bytes_to_copy)})
                {preview.unchanged > 0 && <>; {preview.unchanged.toLocaleString()} already there and unchanged</>}.
              </div>
              {(preview.excluded ?? 0) > 0 && (
                <div className="text-text-secondary">{preview.excluded} file(s) or folder(s) left out.</div>
              )}
              {preview.links_skipped > 0 && (
                <div className="text-text-secondary">{preview.links_skipped} link(s) to folders will not be followed.</div>
              )}
              {move && <div className="text-accent-amber">The source is deleted only if every file was copied.</div>}
            </div>
          )}

          {error && (
            <div className="flex gap-1.5 text-xs text-accent-red">
              <Info size={13} className="shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-border">
          <button
            type="button"
            onClick={runPreview}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border bg-transparent text-xs text-text-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
          >
            {busy === 'preview' && <Loader2 size={13} className="animate-spin" />}
            Preview
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={closeUnused}
              className="h-8 px-3 rounded-md border border-border bg-transparent text-xs text-text-primary hover:bg-surface-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={start}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
            >
              {(busy === 'start' || busy === 'connect') && <Loader2 size={13} className="animate-spin" />}
              {move ? 'Start move' : 'Start copy'}
            </button>
          </div>
        </div>
      </div>

      {picker && (
        <FolderPicker
          connectionId={picker.connectionId}
          initialPath={picker.side === 'src' ? srcPath : destPath}
          title={picker.side === 'src' ? 'Choose the folder to copy' : 'Choose the destination folder'}
          onPick={(p) => {
            if (picker.side === 'src') setSrcPath(p);
            else setDestPath(p);
            resetPreview();
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}
