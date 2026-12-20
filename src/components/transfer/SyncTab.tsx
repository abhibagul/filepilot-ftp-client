import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  FolderOpen,
  FolderSync,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  AlertTriangle,
  GitCompare,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { waitForTransfer } from '../../stores/transferStore';
import { formatBytes } from '../../lib/formatters';
import * as api from '../../lib/tauri-api';
import { FolderPicker } from '../layout/FolderPicker';
import { DiffViewerModal } from '../file-browser/DiffViewerModal';
import { saveDurable } from '../../lib/durableStorage';
import { Select } from '../ui/Select';

type Action = 'upload' | 'download' | 'delete_local' | 'delete_remote' | 'conflict' | 'in_sync';
type Direction = 'two-way' | 'upload' | 'download';
/** What to do with a conflicting file. */
type Choice = 'upload' | 'download' | 'keep_both' | 'skip';

interface SyncDifference {
  name: string;
  path: string;
  local_path: string;
  remote_path: string;
  size: number;
  local_size?: number | null;
  remote_size?: number | null;
  local_mtime?: string | null;
  remote_mtime?: string | null;
  action: Action;
  reason: string;
}

const REASONS: Record<string, string> = {
  missing_remote: 'Only on this computer',
  missing_local: 'Only on the server',
  newer_local: 'Changed on this computer',
  newer_remote: 'Changed on the server',
  size_mismatch: 'Different size',
  conflict: 'Changed on both sides',
  deleted_local: 'Deleted on this computer',
  deleted_remote: 'Deleted on the server',
  not_in_source: 'Not in the source',
  not_compared: 'Left alone: a link, or in a folder that could not be read',
};

const DEFAULT_EXCLUDE = 'node_modules, .git, .DS_Store, Thumbs.db, desktop.ini';

const inputCls =
  'h-8 px-2.5 bg-surface-1 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
const btnCls =
  'inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer disabled:opacity-50';

function when(iso?: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

export function SyncTab() {
  const { localPath, remotePath, leftConnectionId } = useFileSystemStore(useShallow((s) => ({ localPath: s.localPath, remotePath: s.remotePath, leftConnectionId: s.leftConnectionId })));
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const confirm = useModalStore((s) => s.confirm);
  const toast = useToastStore((s) => s.addToast);

  const [localDir, setLocalDir] = useState(leftConnectionId ? '' : localPath);
  const [remoteDir, setRemoteDir] = useState(remotePath);
  const [direction, setDirection] = useState<Direction>('two-way');
  const [mirror, setMirror] = useState(false);
  const [exclude, setExclude] = useState(() => localStorage.getItem('filepilot_sync_exclude') ?? DEFAULT_EXCLUDE);

  const [differences, setDifferences] = useState<SyncDifference[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [filter, setFilter] = useState<Action | 'all'>('all');
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<'local' | 'remote' | null>(null);
  const [diffItem, setDiffItem] = useState<SyncDifference | null>(null);

  const connId = activeConnection?.connection_id ?? null;
  const serverName = useMemo(() => {
    if (!activeConnection) return '';
    const pid = sessions[activeConnection.connection_id]?.profileId;
    return profiles.find((p) => p.id === pid)?.name || activeConnection.host;
  }, [activeConnection, sessions, profiles]);

  // Follow the panes until the user starts typing their own folders.
  useEffect(() => {
    if (!leftConnectionId && differences === null) setLocalDir(localPath);
  }, [localPath, leftConnectionId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (differences === null) setRemoteDir(remotePath);
  }, [remotePath]); // eslint-disable-line react-hooks/exhaustive-deps
  // A comparison of other folders / another server is stale.
  useEffect(() => {
    setDifferences(null);
  }, [connId]);

  const patterns = () =>
    exclude
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

  const analyze = async () => {
    if (!connId) return setError('Connect to a server in the right-hand pane first.');
    if (!localDir.trim() || !remoteDir.trim()) return setError('Choose both folders.');
    setLoading(true);
    setError(null);
    saveDurable('filepilot_sync_exclude', exclude);
    try {
      const results = await invoke<SyncDifference[]>('compare_directories', {
        options: {
          local_dir: localDir.trim(),
          remote_dir: remoteDir.trim(),
          connection_id: connId,
          direction,
          ignore_patterns: patterns(),
          mirror_deletes: direction !== 'two-way' && mirror,
        },
      });
      const diffs = results.filter((r) => r.action !== 'in_sync').sort((a, b) => a.path.localeCompare(b.path));
      setDifferences(diffs);
      // Things left alone because one side could not be compared: say so.
      const leftAlone = results.filter((r) => r.reason === 'not_compared').length;
      if (leftAlone > 0) {
        useToastStore
          .getState()
          .addToast(`${leftAlone} ${leftAlone === 1 ? 'file was' : 'files were'} left alone: ${leftAlone === 1 ? 'it is' : 'they are'} a link, or in a folder that could not be read on one side.`, 'warning', 8000);
      }
      setFilter('all');
      setChoices({});
      // Everything is selected except conflicts, which need a decision.
      setSelected(new Set(diffs.filter((d) => d.action !== 'conflict').map((d) => d.path)));
    } catch (err) {
      setError(String(err));
      setDifferences(null);
    } finally {
      setLoading(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const d of differences ?? []) c[d.action] = (c[d.action] ?? 0) + 1;
    return c;
  }, [differences]);
  const visible = (differences ?? []).filter((d) => filter === 'all' || d.action === filter);

  const toggle = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const chooseConflict = (path: string, choice: Choice) => {
    setChoices((c) => ({ ...c, [path]: choice }));
    setSelected((prev) => {
      const next = new Set(prev);
      if (choice === 'skip') next.delete(path);
      else next.add(path);
      return next;
    });
  };

  /** What a selected row will do. */
  const effective = (d: SyncDifference): Choice | 'delete_local' | 'delete_remote' | null => {
    if (d.action === 'conflict') return choices[d.path] ?? null;
    if (d.action === 'upload' || d.action === 'download' || d.action === 'delete_local' || d.action === 'delete_remote') return d.action;
    return null;
  };

  const run = async () => {
    if (!differences || !connId) return;
    const chosen = differences.filter((d) => selected.has(d.path));
    const plan = chosen.map((d) => ({ d, op: effective(d) })).filter((x) => x.op && x.op !== 'skip');
    const undecided = chosen.filter((d) => d.action === 'conflict' && !choices[d.path]).length;
    if (undecided) return setError(`Choose what to do with ${undecided} conflicting file(s) first, or untick them.`);
    if (plan.length === 0) return;

    const delLocal = plan.filter((x) => x.op === 'delete_local');
    const delRemote = plan.filter((x) => x.op === 'delete_remote');
    if (delLocal.length || delRemote.length) {
      const parts = [];
      if (delLocal.length) parts.push(`${delLocal.length} file(s) on this computer`);
      if (delRemote.length) parts.push(`${delRemote.length} file(s) on ${serverName}`);
      const ok = await confirm(
        'Delete files?',
        `This sync deletes ${parts.join(' and ')}. Deleted files cannot be recovered from FilePilot. Continue?`
      );
      if (!ok) return;
    }

    setRunning(true);
    setError(null);
    const failures: string[] = [];
    const parentOf = (p: string) => {
      const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
      return i > 0 ? p.slice(0, i) : '';
    };

    // "Keep both": move the server copy aside, then upload ours.
    for (const x of plan.filter((x) => x.op === 'keep_both')) {
      const p = x.d.remote_path;
      const dot = p.lastIndexOf('.');
      const slash = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const renamed = dot > slash ? `${p.slice(0, dot)} (server ${stamp})${p.slice(dot)}` : `${p} (server ${stamp})`;
      try {
        await api.renameEntry(connId, p, renamed);
        x.op = 'upload';
      } catch (e) {
        failures.push(`${x.d.path}: could not keep the server copy (${e}); skipped`);
        x.op = 'skip';
      }
    }

    const uploads = plan.filter((x) => x.op === 'upload').map((x) => x.d);
    const downloads = plan.filter((x) => x.op === 'download').map((x) => x.d);

    // The single-file transfers do not create missing parent folders.
    const rootRemote = remoteDir.replace(/\/+$/, '');
    const remoteDirs = new Set(uploads.map((d) => parentOf(d.remote_path)).filter((d) => d && d !== rootRemote));
    for (const dir of Array.from(remoteDirs).sort((a, b) => a.length - b.length)) {
      await api.createDirectory(connId, dir, true).catch(() => {});
    }
    const localDirs = new Set(downloads.map((d) => parentOf(d.local_path)).filter(Boolean));
    for (const dir of Array.from(localDirs).sort((a, b) => a.length - b.length)) {
      await api.createDirectory('local', dir, true).catch(() => {});
    }

    const started: { id: string; d: SyncDifference }[] = [];
    for (const d of uploads) {
      try {
        started.push({ id: await api.uploadFile(connId, d.local_path, d.remote_path), d });
      } catch (err) {
        failures.push(`${d.path}: ${err}`);
      }
    }
    for (const d of downloads) {
      try {
        started.push({ id: await api.downloadFile(connId, d.remote_path, d.local_path), d });
      } catch (err) {
        failures.push(`${d.path}: ${err}`);
      }
    }
    let deleted = 0;
    for (const x of [...delLocal, ...delRemote]) {
      try {
        if (x.op === 'delete_local') await api.deleteEntry('local', x.d.local_path, false);
        else await api.deleteEntry(connId, x.d.remote_path, false);
        deleted++;
      } catch (err) {
        failures.push(`${x.d.path}: could not delete (${err})`);
      }
    }

    // Once the transfers finish, remember both copies' state so the next
    // compare knows they are in sync (and which side changes later).
    const syncedLocalDir = localDir.trim();
    const syncedRemoteDir = remoteDir.trim();
    void Promise.all(started.map(({ id, d }) => waitForTransfer(id).then((t) => (t.status === 'completed' ? d : null)))).then(
      (done) => {
        const files = done
          .filter((d): d is SyncDifference => d !== null)
          .map((d) => ({ path: d.path, local_path: d.local_path, remote_path: d.remote_path }));
        if (files.length === 0) return;
        invoke('record_synced_files', {
          localDir: syncedLocalDir,
          remoteDir: syncedRemoteDir,
          connectionId: connId,
          files,
        }).catch((err) => console.warn('Could not record the sync state:', err));
      }
    );

    setRunning(false);
    setDifferences(null);
    setSelected(new Set());
    const summary = [
      uploads.length && `${uploads.length} upload(s)`,
      downloads.length && `${downloads.length} download(s)`,
      deleted && `${deleted} deletion(s)`,
    ]
      .filter(Boolean)
      .join(', ');
    if (failures.length) {
      setError(`${summary || 'Nothing'} started; ${failures.length} problem(s):\n${failures.join('\n')}`);
    } else {
      toast(`Sync started: ${summary}. Follow the transfers under Queue.`, 'success');
    }
  };

  const actionPill = (d: SyncDifference) => {
    const map: Record<Action, [string, string, typeof ArrowUpRight]> = {
      upload: ['Upload', 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25', ArrowUpRight],
      download: ['Download', 'text-cyan-700 dark:text-cyan-300 bg-cyan-500/10 border-cyan-500/25', ArrowDownLeft],
      delete_local: ['Delete here', 'text-red-700 dark:text-red-300 bg-red-500/10 border-red-500/25', Trash2],
      delete_remote: ['Delete on server', 'text-red-700 dark:text-red-300 bg-red-500/10 border-red-500/25', Trash2],
      conflict: ['Conflict', 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/25', AlertTriangle],
      in_sync: ['In sync', 'text-text-muted bg-surface-3 border-border', ArrowLeftRight],
    };
    const [label, cls, Icon] = map[d.action];
    return (
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${cls}`}>
        <Icon size={11} /> {label}
      </span>
    );
  };

  const sideInfo = (size?: number | null, mtime?: string | null) =>
    size == null ? <span className="text-text-muted">—</span> : (
      <span>
        {formatBytes(size)}
        <span className="text-text-muted"> · {when(mtime)}</span>
      </span>
    );

  const isText = (name: string) => /\.(txt|md|json|ya?ml|toml|xml|html?|css|s?css|less|js|jsx|ts|tsx|py|rb|php|go|rs|java|c|h|cpp|sh|ini|conf|cfg|env|sql|csv)$/i.test(name);

  const chip = (key: Action | 'all', label: string, n: number) =>
    n > 0 || key === 'all' ? (
      <button
        key={key}
        type="button"
        onClick={() => setFilter(key)}
        className={`h-6 px-2 rounded-full text-[11px] border cursor-pointer ${
          filter === key ? 'bg-brand-500/15 border-brand-500 text-brand-600 dark:text-brand-300 font-semibold' : 'bg-surface-1 border-border text-text-secondary'
        }`}
      >
        {label} {n}
      </button>
    ) : null;

  const selectedCount = (differences ?? []).filter((d) => selected.has(d.path)).length;

  return (
    <div className="w-full h-full flex flex-col overflow-hidden text-xs text-text-primary text-left">
      <div className="px-4 py-3 border-b border-border bg-surface-2 space-y-2.5 shrink-0">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">This computer</span>
            <div className="flex gap-1.5">
              <input
                value={localDir}
                onChange={(e) => setLocalDir(e.target.value)}
                placeholder="C:\\projects\\site"
                aria-label="Folder on this computer"
                className={`${inputCls} flex-1 min-w-0 font-mono`}
              />
              <button type="button" onClick={() => setPicker('local')} className={btnCls} aria-label="Browse this computer">
                <FolderOpen size={12} />
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted truncate block">
              {activeConnection ? `Server · ${serverName}` : 'Server (not connected)'}
            </span>
            <div className="flex gap-1.5">
              <input
                value={remoteDir}
                onChange={(e) => setRemoteDir(e.target.value)}
                placeholder="/var/www/site"
                disabled={!activeConnection}
                aria-label="Folder on the server"
                className={`${inputCls} flex-1 min-w-0 font-mono disabled:opacity-50`}
              />
              <button
                type="button"
                onClick={() => setPicker('remote')}
                disabled={!activeConnection}
                className={btnCls}
                aria-label="Browse the server"
              >
                <FolderOpen size={12} />
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="inline-flex rounded-md border border-border overflow-hidden" role="radiogroup" aria-label="Sync direction">
            {(
              [
                ['two-way', 'Two-way', ArrowLeftRight],
                ['upload', 'Upload only', ArrowUpRight],
                ['download', 'Download only', ArrowDownLeft],
              ] as [Direction, string, typeof ArrowUpRight][]
            ).map(([d, label, Icon]) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={direction === d}
                onClick={() => {
                  setDirection(d);
                  setDifferences(null);
                }}
                className={`inline-flex items-center gap-1 h-7 px-2.5 text-xs border-none cursor-pointer ${
                  direction === d ? 'bg-brand-500 text-white font-semibold' : 'bg-surface-1 text-text-secondary hover:text-text-primary'
                }`}
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </div>
          {direction !== 'two-way' && (
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer" title="Make the destination an exact copy of the source">
              <input
                type="checkbox"
                checked={mirror}
                onChange={(e) => {
                  setMirror(e.target.checked);
                  setDifferences(null);
                }}
                className="accent-[#00b857]"
              />
              Also delete files that are not in the {direction === 'upload' ? 'local folder' : 'server folder'}
            </label>
          )}
          <label className="inline-flex items-center gap-1.5 text-xs flex-1 min-w-[260px]">
            <span className="text-text-secondary shrink-0">Leave out</span>
            <input
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              placeholder="node_modules, .git, *.tmp"
              title="Names or patterns, separated by commas: *.log matches any .log file; /build only the build folder at the top"
              className={`${inputCls} h-7 flex-1 min-w-0 font-mono`}
            />
          </label>
          <button
            type="button"
            onClick={analyze}
            disabled={loading || running || !activeConnection}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            {loading ? 'Comparing…' : 'Compare'}
          </button>
        </div>
        <p className="text-[11px] text-text-muted">
          {direction === 'two-way'
            ? 'Copies changes in both directions. Files deleted on one side since the last sync are offered for deletion on the other; files changed on both sides are shown as conflicts.'
            : direction === 'upload'
              ? `Makes the server folder match this computer${mirror ? ', including deletions' : '. Nothing is deleted'}.`
              : `Makes the local folder match the server${mirror ? ', including deletions' : '. Nothing is deleted'}.`}
        </p>
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-3 gap-2 overflow-hidden">
        {error && (
          <div className="flex items-start gap-2 p-2.5 rounded-md bg-accent-red/10 border border-accent-red/30 text-accent-red select-text">
            <ShieldAlert size={14} className="shrink-0 mt-0.5" />
            <span className="text-xs whitespace-pre-wrap">{error}</span>
          </div>
        )}

        {differences === null ? (
          !error && (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center">
              <FolderSync size={28} className="text-text-muted opacity-40" />
              <p className="text-xs text-text-primary font-medium">
                {activeConnection ? 'Compare the two folders to see what is different' : 'Connect to a server to sync a folder with it'}
              </p>
              <p className="text-[11px] text-text-muted max-w-md">
                Nothing changes until you review the list and choose Sync.
              </p>
            </div>
          )
        ) : differences.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center">
            <FolderSync size={28} className="text-accent-green" />
            <p className="text-xs text-text-primary font-medium">The folders are in sync</p>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1.5 flex-wrap shrink-0">
              {chip('all', 'All', differences.length)}
              {chip('upload', 'Upload', counts.upload ?? 0)}
              {chip('download', 'Download', counts.download ?? 0)}
              {chip('conflict', 'Conflicts', counts.conflict ?? 0)}
              {chip('delete_local', 'Delete here', counts.delete_local ?? 0)}
              {chip('delete_remote', 'Delete on server', counts.delete_remote ?? 0)}
              <span className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  className="text-[11px] text-brand-600 dark:text-brand-300 hover:underline bg-transparent border-none cursor-pointer"
                  onClick={() => setSelected(new Set(differences.filter((d) => d.action !== 'conflict' || choices[d.path]).map((d) => d.path)))}
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="text-[11px] text-text-secondary hover:underline bg-transparent border-none cursor-pointer"
                  onClick={() => setSelected(new Set())}
                >
                  None
                </button>
                <button
                  type="button"
                  onClick={run}
                  disabled={running || selectedCount === 0}
                  className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
                >
                  {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                  Sync {selectedCount} file{selectedCount !== 1 ? 's' : ''}
                </button>
              </span>
            </div>

            <div className="flex-1 overflow-auto rounded-md border border-border">
              <table className="w-full border-collapse min-w-[760px]">
                <thead className="sticky top-0 z-10 bg-surface-2">
                  <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
                    <th className="w-9 px-2 py-1.5" />
                    <th className="px-2 py-1.5 font-semibold">File</th>
                    <th className="px-2 py-1.5 font-semibold w-36">Action</th>
                    <th className="px-2 py-1.5 font-semibold w-48">This computer</th>
                    <th className="px-2 py-1.5 font-semibold w-48">Server</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visible.map((d) => (
                    <tr key={d.path} className={selected.has(d.path) ? 'bg-surface-1' : ''}>
                      <td className="px-2 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={selected.has(d.path)}
                          disabled={d.action === 'conflict' && !choices[d.path]}
                          onChange={() => toggle(d.path)}
                          aria-label={`Sync ${d.path}`}
                          className="accent-[#00b857]"
                        />
                      </td>
                      <td className="px-2 py-1.5 min-w-0">
                        <div className="font-mono text-text-primary truncate max-w-[420px]" title={d.path}>
                          {d.path}
                        </div>
                        <div className="text-[11px] text-text-muted">{REASONS[d.reason] ?? d.reason}</div>
                      </td>
                      <td className="px-2 py-1.5">
                        {d.action === 'conflict' ? (
                          <div className="flex items-center gap-1">
                            <Select
                              value={(choices[d.path] ?? '') as Choice | ''}
                              onChange={(v) => v && chooseConflict(d.path, v as Choice)}
                              size="sm"
                              fullWidth={false}
                              placeholder="Choose…"
                              aria-label={`Resolve conflict for ${d.path}`}
                              className="border-accent-amber/50"
                              options={[
                                { value: 'upload', label: 'Upload mine' },
                                { value: 'download', label: 'Download server’s' },
                                { value: 'keep_both', label: 'Keep both' },
                                { value: 'skip', label: 'Skip' },
                              ]}
                            />
                            {isText(d.name) && (
                              <button
                                type="button"
                                onClick={() => setDiffItem(d)}
                                title="Compare the two copies"
                                aria-label="Compare the two copies"
                                className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
                              >
                                <GitCompare size={12} />
                              </button>
                            )}
                          </div>
                        ) : (
                          actionPill(d)
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-[11px] whitespace-nowrap">{sideInfo(d.local_size, d.local_mtime)}</td>
                      <td className="px-2 py-1.5 text-[11px] whitespace-nowrap">{sideInfo(d.remote_size, d.remote_mtime)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {picker && (
        <FolderPicker
          connectionId={picker === 'local' ? null : connId}
          initialPath={picker === 'local' ? localDir : remoteDir}
          title={picker === 'local' ? 'Choose the folder on this computer' : `Choose the folder on ${serverName}`}
          onPick={(p) => {
            if (picker === 'local') setLocalDir(p);
            else setRemoteDir(p);
            setDifferences(null);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
      {diffItem && (
        <DiffViewerModal
          isOpen
          onClose={() => setDiffItem(null)}
          localFilePath={diffItem.local_path}
          remoteFilePath={diffItem.remote_path}
          fileName={diffItem.name}
          localConnectionId="local"
        />
      )}
    </div>
  );
}
