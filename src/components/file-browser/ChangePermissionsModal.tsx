import { useState } from 'react';
import { AlertTriangle, Folder, File as FileIcon, Loader2, ShieldCheck, X } from 'lucide-react';
import * as api from '../../lib/tauri-api';
import type { RemoteEntry } from '../../types/file';
import { canSudo, isPermissionError, sudoChmod, sudoChmodTree } from '../../lib/sudoUpload';
import { useToastStore } from '../../stores/toastStore';
import { WHO, PRESETS, describe, folderLocksOwnerOut, has, isMode, modeOf, toggle, type Can } from './permissionsView';

interface ChangePermissionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  connectionId: string;
  entry: RemoteEntry;
  onSuccess: () => void;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Who may read, change and open or run an item. A folder can also be set
 * with everything in it: one mode for its folders, another for its files.
 */
export function ChangePermissionsModal({ isOpen, onClose, connectionId, entry, onSuccess }: ChangePermissionsModalProps) {
  const isDir = entry.entry_type === 'directory';
  const current = modeOf(entry.permissions, isDir);
  const [inside, setInside] = useState(false);
  const [mode, setMode] = useState(current);
  const [dirMode, setDirMode] = useState(isDir ? current : '755');
  const [fileMode, setFileMode] = useState('644');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const tree = isDir && inside;
  const valid = tree ? isMode(dirMode) && isMode(fileMode) : isMode(mode);
  const lockOut = tree ? folderLocksOwnerOut(dirMode) : isDir && folderLocksOwnerOut(mode);
  const preset = PRESETS.find((p) => (tree ? p.folders === dirMode && p.files === fileMode : (isDir ? p.folders : p.files) === mode));

  const apply = async () => {
    setSaving(true);
    setError(null);
    try {
      if (tree) {
        let summary: api.TreeModes | null = null;
        try {
          summary = await api.chmodTree(connectionId, entry.path, dirMode, fileMode);
        } catch (err) {
          // Refused for permission on an SSH server: offer sudo (Settings → Safety).
          if (!canSudo(connectionId) || !isPermissionError(err) || !(await sudoChmodTree(connectionId, entry.path, dirMode, fileMode))) throw err;
        }
        const toast = useToastStore.getState().addToast;
        if (summary && summary.failed.length) {
          toast(
            `Changed ${plural(summary.folders, 'folder', 'folders')} and ${plural(summary.files, 'file', 'files')}; ${plural(summary.failed.length, 'item', 'items')} could not be changed: ${summary.failed[0]}`,
            'warning',
            10000
          );
        } else if (summary) {
          toast(`Folders set to ${dirMode} and files to ${fileMode}: ${plural(summary.folders, 'folder', 'folders')}, ${plural(summary.files, 'file', 'files')}.`, 'success');
        } else {
          toast(`Folders set to ${dirMode} and files to ${fileMode} as superuser.`, 'success');
        }
      } else {
        try {
          await api.setPermissions(connectionId, entry.path, mode);
        } catch (err) {
          if (!canSudo(connectionId) || !isPermissionError(err) || !(await sudoChmod(connectionId, [entry.path], mode))) throw err;
        }
      }
      onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  const choosePreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    if (tree) {
      setDirMode(p.folders);
      setFileMode(p.files);
    } else setMode(isDir ? p.folders : p.files);
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="perm-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !saving && onClose()} />
      <div className="relative w-full max-w-lg bg-surface-1 border border-border text-text-primary rounded-xl shadow-2xl overflow-hidden text-left">
        <div className="flex items-start gap-3 px-5 pt-4 pb-3">
          <span className="w-9 h-9 shrink-0 rounded-lg bg-brand-500/10 text-brand-500 inline-flex items-center justify-center">
            <ShieldCheck size={17} />
          </span>
          <div className="flex-1 min-w-0">
            <h2 id="perm-title" className="text-[14px] font-semibold">Permissions</h2>
            <p className="text-[12px] text-text-muted truncate" title={entry.path}>
              {entry.name} · now {current}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <div className="px-5 pb-4 space-y-4">
          {isDir && (
            <div role="radiogroup" aria-label="What to change" className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-surface-2 border border-border">
              {[
                { on: false, label: 'This folder only' },
                { on: true, label: 'Folder and everything inside' },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  role="radio"
                  aria-checked={inside === o.on}
                  onClick={() => setInside(o.on)}
                  className={`h-7 rounded-md text-[12px] font-medium border-none cursor-pointer ${
                    inside === o.on ? 'bg-surface-1 text-text-primary shadow-sm' : 'bg-transparent text-text-muted hover:text-text-primary'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Common choices">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => choosePreset(p.id)}
                title={p.detail}
                aria-pressed={preset?.id === p.id}
                className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium border cursor-pointer ${
                  preset?.id === p.id
                    ? 'bg-brand-500/12 border-brand-500/50 text-text-primary'
                    : 'bg-transparent border-border text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                }`}
              >
                {p.label}{' '}
                <span className="text-text-muted tabular-nums">{tree ? `${p.folders} · ${p.files}` : isDir ? p.folders : p.files}</span>
              </button>
            ))}
          </div>
          {preset && <p className="-mt-2 text-[11.5px] text-text-muted">{preset.detail}</p>}

          {tree ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <ModeEditor icon={<Folder size={13} />} title="Folders" isDir mode={dirMode} onChange={setDirMode} />
              <ModeEditor icon={<FileIcon size={13} />} title="Files" mode={fileMode} onChange={setFileMode} />
            </div>
          ) : (
            <ModeEditor icon={isDir ? <Folder size={13} /> : <FileIcon size={13} />} title={isDir ? 'This folder' : 'This file'} isDir={isDir} mode={mode} onChange={setMode} wide />
          )}

          {tree && (
            <p className="text-[11.5px] text-text-muted">
              Every folder and file inside gets these, also ones with other permissions now. Links are left as they are.
            </p>
          )}
          {lockOut && (
            <p className="flex items-start gap-1.5 text-[11.5px] text-amber-600 dark:text-amber-400">
              <AlertTriangle size={13} className="shrink-0 mt-0.5" /> Without “open” for the owner, folders cannot be opened, not even by you.
            </p>
          )}
          {error && <p className="text-[12px] text-accent-red break-words whitespace-pre-wrap max-h-28 overflow-y-auto">{error}</p>}
        </div>

        <div className="px-5 py-3 bg-surface-2 border-t border-border flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-8 px-3 rounded-md text-[12px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void apply()}
            disabled={saving || !valid}
            className="h-8 px-3.5 rounded-md text-[12px] font-semibold bg-brand-600 hover:bg-brand-500 text-white border-none cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            {tree ? 'Apply to everything inside' : 'Apply'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Who may read, change and open/run, as a small grid, with the number beside it. */
function ModeEditor({
  icon,
  title,
  isDir = false,
  mode,
  onChange,
  wide = false,
}: {
  icon: React.ReactNode;
  title: string;
  isDir?: boolean;
  mode: string;
  onChange: (mode: string) => void;
  wide?: boolean;
}) {
  const columns: { id: Can; label: string }[] = [
    { id: 'read', label: 'Read' },
    { id: 'write', label: 'Change' },
    { id: 'run', label: isDir ? 'Open' : 'Run' },
  ];
  return (
    <div className="rounded-lg border border-border bg-surface-0 p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-text-primary">
          <span className="text-text-muted">{icon}</span>
          {title}
        </span>
        <input
          aria-label={`${title}: mode as a number`}
          value={mode}
          maxLength={3}
          inputMode="numeric"
          onChange={(e) => onChange(e.target.value.replace(/[^0-7]/g, '').slice(0, 3))}
          className={`w-14 h-7 text-center rounded-md border bg-surface-1 font-mono text-[12.5px] focus:outline-none focus:border-brand-500 ${
            isMode(mode) ? 'border-border text-text-primary' : 'border-accent-red text-accent-red'
          }`}
        />
      </div>
      <table className="w-full text-[11.5px]">
        <thead>
          <tr className="text-text-muted">
            <th className="text-left font-normal pb-1" />
            {columns.map((c) => (
              <th key={c.id} className="font-normal pb-1 w-14">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WHO.map((w) => (
            <tr key={w.id}>
              <td className="py-1 text-text-secondary">{w.label}</td>
              {columns.map((c) => (
                <td key={c.id} className="text-center">
                  <input
                    type="checkbox"
                    aria-label={`${w.label} may ${c.label.toLowerCase()} (${title.toLowerCase()})`}
                    checked={isMode(mode) && has(mode, w.id, c.id)}
                    disabled={!isMode(mode)}
                    onChange={() => onChange(toggle(mode, w.id, c.id))}
                    className="h-3.5 w-3.5 accent-[var(--color-brand-500)] cursor-pointer"
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {wide && isMode(mode) && <p className="mt-2 text-[11px] text-text-muted">{describe(mode, isDir)}</p>}
    </div>
  );
}
