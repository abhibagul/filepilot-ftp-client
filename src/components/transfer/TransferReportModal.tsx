import { X, CheckCircle2, AlertTriangle, Copy, SkipForward, Link2 } from 'lucide-react';
import type { FolderTransferReport } from '../../lib/tauri-api';
import { formatBytes } from '../../lib/formatters';
import { useToastStore } from '../../stores/toastStore';

interface Props {
  report: FolderTransferReport;
  title: string;
  onClose: () => void;
}

/** What a folder transfer copied, skipped and could not copy. */
export function TransferReportModal({ report, title, onClose }: Props) {
  const copyFailures = async () => {
    const text = report.failed.map(([path, err]) => `${path}\t${err}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      useToastStore.getState().addToast('List of failed files copied.', 'success', 2500);
    } catch {
      useToastStore.getState().addToast('Could not copy to the clipboard.', 'error');
    }
  };

  const stat = (label: string, value: string, tone = 'text-text-primary') => (
    <div className="rounded-md border border-border bg-surface-1 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-text-muted">{label}</div>
      <div className={`text-sm font-semibold ${tone}`}>{value}</div>
    </div>
  );

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-border bg-surface-1 shadow-2xl text-left">
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-text-primary">Transfer report</h3>
            <p className="text-xs text-text-muted truncate">{title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {stat('Copied', `${report.copied} file${report.copied !== 1 ? 's' : ''}`, 'text-accent-green')}
            {stat('Unchanged, skipped', String(report.skipped))}
            {stat('Failed', String(report.failed.length), report.failed.length ? 'text-accent-red' : 'text-text-primary')}
            {stat('Data copied', formatBytes(report.bytes_copied))}
          </div>
          {report.server_side_copy && (
            <p className="text-xs text-text-secondary">The server copied the files itself (no data went through this computer).</p>
          )}
          {report.conflicts > 0 && (
            <p className="text-xs text-accent-amber">
              {report.conflicts} file(s) were left out because they changed on both sides. Review them from the workflow's run (Runs, under its Sync folders step).
            </p>
          )}

          {report.failed.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-accent-green">
              <CheckCircle2 size={14} /> All {report.files_total} file(s) are at the destination.
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-accent-red">
                  <AlertTriangle size={13} /> Not copied ({report.failed.length})
                </span>
                <button
                  type="button"
                  onClick={copyFailures}
                  className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer"
                >
                  <Copy size={12} /> Copy list
                </button>
              </div>
              <ul className="rounded-md border border-border divide-y divide-border max-h-64 overflow-y-auto">
                {report.failed.map(([path, err], i) => (
                  <li key={i} className="px-3 py-1.5 text-xs">
                    <div className="font-mono text-text-primary break-all">{path}</div>
                    <div className="text-text-muted break-words">{err}</div>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-text-secondary flex items-center gap-1.5">
                <SkipForward size={12} /> Run the same transfer again with “skip unchanged files” to copy only what is missing.
              </p>
            </div>
          )}

          {(report.excluded ?? 0) > 0 && (
            <p className="text-xs text-text-secondary">{report.excluded} file(s) or folder(s) were left out by the exclude patterns.</p>
          )}

          {report.links_skipped.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary mb-1.5">
                <Link2 size={13} /> Links to folders not followed ({report.links_skipped.length})
              </div>
              <ul className="rounded-md border border-border divide-y divide-border max-h-40 overflow-y-auto">
                {report.links_skipped.map((p) => (
                  <li key={p} className="px-3 py-1.5 text-xs font-mono text-text-secondary break-all">
                    {p}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
