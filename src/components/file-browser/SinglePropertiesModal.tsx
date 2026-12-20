/**
 * Properties of one file or folder: what it is, how big, when changed, who
 * may do what with it, and where it is.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Archive, Check, Copy, File, FileCode, FileImage, FileText, Folder, Link2, Loader2, X } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { formatBytes } from '../../lib/formatters';
import { measurePaths } from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useIdNames } from '../../lib/idNames';
import { kindLabel, kindOf, octalOf, permissionWords, type FileKind } from './propertiesView';

interface SinglePropertiesModalProps {
  isOpen: boolean;
  onClose: () => void;
  entry: RemoteEntry;
  pane: 'local' | 'remote';
  connectionId: string | null;
  protocol: string;
}

const ICONS: Record<FileKind, typeof File> = { folder: Folder, link: Link2, image: FileImage, archive: Archive, code: FileCode, text: FileText };

const exact = (bytes: number) => `${formatBytes(bytes)}${bytes >= 1024 ? ` (${bytes.toLocaleString()} bytes)` : ''}`;

/** One line: the label on the left, the value on the right. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3 py-2 border-b border-border/60 last:border-b-0">
      <dt className="text-[12px] text-text-muted">{label}</dt>
      <dd className="m-0 text-[12px] text-text-primary min-w-0">{children}</dd>
    </div>
  );
}

const smallButton =
  'shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded-[6px] border border-border bg-surface-1 text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50 disabled:cursor-default';

export function SinglePropertiesModal({ isOpen, onClose, entry, pane, connectionId, protocol }: SinglePropertiesModalProps) {
  const [checksum, setChecksum] = useState<string | null>(null);
  const [calculating, setCalculating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [folderSize, setFolderSize] = useState<{ files: number; folders: number; bytes: number; complete: boolean } | null>(null);
  const [measuring, setMeasuring] = useState(false);

  const isFolder = entry.entry_type === 'directory';
  // A file on the local disk (the left pane may also be attached to a server).
  const isLocal = !connectionId || connectionId === 'local';
  const host = useConnectionStore((s) => (connectionId && !isLocal ? s.sessions[connectionId]?.info.host : undefined));
  const names = useIdNames(isLocal ? null : connectionId, isOpen && !!(entry.owner || entry.group));

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const kind = kindOf(entry.name, entry.entry_type);
  const Icon = ICONS[kind];
  const octal = octalOf(entry.permissions);
  const words = permissionWords(entry.permissions);
  const who = (id: string | undefined, table?: Record<string, string>) => {
    if (!id) return null;
    const name = table?.[id];
    return name && name !== id ? (
      <>
        {name} <span className="text-text-muted">({id})</span>
      </>
    ) : (
      id
    );
  };
  const owner = who(entry.owner ?? undefined, names?.users);
  const group = who(entry.group ?? undefined, names?.groups);
  const parent = entry.path.replace(/[/\\][^/\\]*$/, '') || entry.path;

  const calculateChecksum = async () => {
    setCalculating(true);
    try {
      setChecksum(await invoke<string>('local_file_sha256', { path: entry.path }));
    } catch (err) {
      setChecksum(`Could not calculate: ${err}`);
    } finally {
      setCalculating(false);
    }
  };

  const measureFolder = async () => {
    if (!connectionId && !isLocal) return;
    setMeasuring(true);
    try {
      setFolderSize(await measurePaths(isLocal ? 'local' : connectionId!, [{ path: entry.path, isDir: true }]));
    } catch {
      setFolderSize(null);
    } finally {
      setMeasuring(false);
    }
  };

  const copyPath = () => {
    void navigator.clipboard.writeText(entry.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="props-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md max-h-[85vh] bg-surface-1 border border-border rounded-[14px] shadow-2xl overflow-hidden animate-fade-in flex flex-col text-left text-text-primary">
        {/* What it is */}
        <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b border-border">
          <div className="w-11 h-11 rounded-[10px] bg-surface-2 border border-border text-text-secondary shrink-0 flex items-center justify-center" aria-hidden>
            <Icon size={20} />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <h3 id="props-title" className="m-0 text-[13.5px] font-bold text-text-primary break-all leading-snug">
              {entry.name}
            </h3>
            <p className="m-0 mt-0.5 text-[12px] text-text-secondary">
              {kindLabel(entry.name, entry.entry_type)}
              {!isFolder && entry.size != null ? ` · ${formatBytes(entry.size)}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="w-7 h-7 -mr-1 rounded-[6px] flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        {/* Details */}
        <div className="px-5 py-2 overflow-y-auto">
          <dl className="m-0">
            {isFolder ? (
              <Row label="Contents">
                {folderSize ? (
                  <span>
                    {exact(folderSize.bytes)}
                    <span className="block text-text-muted text-[11.5px]">
                      {folderSize.complete ? '' : 'At least '}
                      {folderSize.files.toLocaleString()} {folderSize.files === 1 ? 'file' : 'files'} in {folderSize.folders.toLocaleString()}{' '}
                      {folderSize.folders === 1 ? 'folder' : 'folders'}
                      {folderSize.complete ? '' : ' (counting stopped there)'}
                    </span>
                  </span>
                ) : (
                  <button type="button" onClick={() => void measureFolder()} disabled={measuring} className={smallButton}>
                    {measuring ? <Loader2 size={11} className="animate-spin" /> : null}
                    {measuring ? 'Counting…' : 'Calculate size'}
                  </button>
                )}
              </Row>
            ) : (
              <Row label="Size">{entry.size != null ? exact(entry.size) : '—'}</Row>
            )}
            <Row label="Modified">
              {entry.modified ? new Date(entry.modified).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'}
            </Row>
            {entry.permissions && (
              <Row label="Permissions">
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono">{entry.permissions}</span>
                  {octal && <span className="px-1.5 py-px rounded-[4px] bg-surface-2 border border-border font-mono text-[11px] text-text-secondary">{octal}</span>}
                </span>
                {words && <span className="block mt-0.5 text-[11.5px] text-text-muted">{words}</span>}
              </Row>
            )}
            {owner && <Row label="Owner">{owner}</Row>}
            {group && <Row label="Group">{group}</Row>}
            <Row label="On">{isLocal ? 'This computer' : `${protocol}${host ? ` · ${host}` : ''}`}</Row>
            {!isFolder && isLocal && pane === 'local' && (
              <Row label="SHA-256">
                {checksum ? (
                  <span className="font-mono text-[11px] break-all select-all text-text-secondary">{checksum}</span>
                ) : (
                  <button type="button" onClick={() => void calculateChecksum()} disabled={calculating} className={smallButton}>
                    {calculating ? <Loader2 size={11} className="animate-spin" /> : null}
                    {calculating ? 'Calculating…' : 'Calculate'}
                  </button>
                )}
              </Row>
            )}
          </dl>

          {/* Where it is */}
          <div className="mt-2 mb-3 p-3 rounded-[9px] bg-surface-2/70 border border-border">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[12px] text-text-muted">Location</span>
              <button type="button" onClick={copyPath} className={smallButton} title="Copy the full path">
                {copied ? <Check size={11} className="text-brand-600 dark:text-brand-300" /> : <Copy size={11} />}
                {copied ? 'Copied' : 'Copy path'}
              </button>
            </div>
            <p className="m-0 font-mono text-[11.5px] text-text-primary break-all leading-relaxed" title={entry.path}>
              {parent}
              <span className="text-text-muted">{entry.path.slice(parent.length, parent.length + 1)}</span>
              <span className="font-semibold">{entry.path.slice(parent.length + 1)}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end px-5 py-3 border-t border-border bg-surface-2/50">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-[7px] border border-border bg-surface-1 text-text-primary text-[12px] font-semibold cursor-pointer hover:bg-surface-hover transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
