import { useState } from 'react';
import { FileText, Folder, Calendar, Shield, HardDrive, Hash, Copy, Check, X } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { invoke } from '@tauri-apps/api/core';

interface SinglePropertiesModalProps {
  isOpen: boolean;
  onClose: () => void;
  entry: RemoteEntry;
  pane: 'local' | 'remote';
  connectionId: string | null;
  protocol: string;
}

export function SinglePropertiesModal({
  isOpen,
  onClose,
  entry,
  pane,
  connectionId,
  protocol,
}: SinglePropertiesModalProps) {
  const [checksum, setChecksum] = useState<string>('Click Calculate');
  const [calculating, setCalculating] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const isFolder = entry.entry_type === 'directory';
  // A file on the local disk (the left pane may also be attached to a server).
  const isLocalFile = pane === 'local' && (!connectionId || connectionId === 'local');
  const extension = entry.name.split('.').pop()?.toUpperCase() || 'File';
  const fileType = isFolder ? 'Folder' : `${extension} File`;

  const formatBytes = (bytes?: number) => {
    if (bytes === undefined || bytes === null) return '—';
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i] + ` (${bytes.toLocaleString()} bytes)`;
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  };

  const handleCalculateChecksum = async () => {
    if (isFolder || !isLocalFile) return;
    setCalculating(true);
    try {
      setChecksum(await invoke<string>('local_file_sha256', { path: entry.path }));
    } catch (err: any) {
      setChecksum('Calculation failed: ' + err.toString());
    } finally {
      setCalculating(false);
    }
  };

  const handleCopyPath = () => {
    navigator.clipboard.writeText(entry.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      {/* Modal Box */}
      <div className="relative w-full max-w-sm bg-surface-1 border border-border rounded-xl shadow-2xl overflow-hidden animate-fade-in text-xs flex flex-col text-text-primary">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border/80 bg-surface-0 shrink-0">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-[#00b857]/10 text-[#00b857]">
              {isFolder ? <Folder size={15} /> : <FileText size={15} />}
            </div>
            <span className="font-bold text-text-primary text-xs uppercase tracking-wider">Properties</span>
          </div>
          <button aria-label="Close"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto max-h-[70vh] scrollbar-thin">
          {/* File Name & Type */}
          <div className="flex items-start gap-3 bg-surface-0/40 p-3 rounded-lg border border-border/60">
            <div className="p-3 bg-surface-2 rounded-lg border border-border shrink-0 text-[#00b857] flex items-center justify-center">
              {isFolder ? <Folder size={24} /> : <FileText size={24} />}
            </div>
            <div className="min-w-0 flex-1">
              <span className="font-bold text-text-primary text-[13px] truncate block" title={entry.name}>
                {entry.name}
              </span>
              <span className="text-[11px] text-[#00b857] font-semibold mt-0.5 block">{fileType}</span>
            </div>
          </div>

          {/* Properties Grid */}
          <div className="space-y-3">
            {/* Location */}
            <div className="space-y-1">
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block">Location</span>
              <div className="flex items-center gap-1.5 bg-surface-0 border border-border/80 rounded px-2 py-1.5 min-h-[28px]">
                <HardDrive size={11} className="text-text-muted shrink-0" />
                <span className="font-mono text-[11px] truncate flex-1 text-text-primary" title={entry.path}>
                  {entry.path}
                </span>
                <button
                  onClick={handleCopyPath}
                  className="p-1 hover:bg-surface-hover text-text-secondary hover:text-text-primary rounded border-none bg-transparent cursor-pointer transition-colors"
                  title="Copy path"
                >
                  {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
                </button>
              </div>
            </div>

            {/* Storage Info */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">Size</span>
                <span className="text-[11px] text-text-primary block font-semibold">
                  {isFolder ? '—' : formatBytes(entry.size)}
                </span>
              </div>
              <div>
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">Storage Type</span>
                <span className="text-[11px] text-text-primary block font-semibold uppercase">{protocol}</span>
              </div>
            </div>

            {/* Timestamps */}
            <div>
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">Modified Time</span>
              <div className="flex items-center gap-1.5 text-text-primary font-medium">
                <Calendar size={11} className="text-text-muted" />
                <span>{formatDate(entry.modified)}</span>
              </div>
            </div>

            {/* Permissions / Remote Metadata */}
            <div>
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">Permissions</span>
              <div className="flex items-center gap-1.5 text-text-primary font-medium">
                <Shield size={11} className="text-text-muted" />
                <span className="font-mono">{entry.permissions || '—'}</span>
              </div>
            </div>

            {/* Owner (SFTP/FTP Only) */}
            {pane === 'remote' && entry.owner && (
              <div>
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">Owner</span>
                <span className="text-[11px] text-text-primary block font-mono">{entry.owner}</span>
              </div>
            )}

            {/* MD5 Checksum (Local Files Only) */}
            {isLocalFile && !isFolder && (
              <div>
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider block mb-1">SHA-256 Checksum</span>
                <div className="flex items-center gap-1.5 bg-surface-0 border border-border/80 rounded px-2 py-1.5 font-mono text-[11px] text-text-secondary min-h-[28px] break-all select-all">
                  <Hash size={11} className="text-text-muted shrink-0" />
                  <span className="flex-1 truncate">{checksum}</span>
                  {checksum === 'Click Calculate' && (
                    <button
                      onClick={handleCalculateChecksum}
                      disabled={calculating}
                      className="px-2 py-0.5 bg-[#00b857] hover:bg-[#009b46] disabled:bg-surface-2 text-white font-sans font-bold text-[11px] rounded border-none cursor-pointer transition-all shrink-0"
                    >
                      {calculating ? 'Calculating...' : 'Calculate'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-5 py-4 border-t border-border/85 bg-surface-0 shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold cursor-pointer border-none uppercase transition-all shadow-sm"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
