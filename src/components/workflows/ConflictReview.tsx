/** Review the conflicts of a sync (a workflow's "Sync folders" step): files changed on both sides. */
import { useState } from 'react';
import { X } from 'lucide-react';
import * as api from '../../lib/tauri-api';
import type { SyncJob, SyncConflictRecord } from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes } from '../../lib/formatters';

const btnCls =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer disabled:opacity-50';
const iconBtn =
  'p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-40';

function useEndpointName() {
  const profiles = useConnectionStore((s) => s.profiles);
  return (profileId?: string | null) => {
    if (!profileId) return { name: 'This computer', missing: false };
    const p = profiles.find((x) => x.id === profileId);
    return p ? { name: p.name, missing: false } : { name: 'Deleted connection', missing: true };
  };
}

// ── Conflicts ────────────────────────────────────────────────────────────

/** The conflicts of one sync (a scheduled job's, or a workflow's "Sync folders"). */
export function ConflictReview({
  job,
  conflicts,
  onClose,
  onChanged,
}: {
  job: Pick<SyncJob, 'name' | 'source_profile' | 'dest_profile'>;
  conflicts: SyncConflictRecord[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToastStore((s) => s.addToast);
  const endpoint = useEndpointName();
  const [busy, setBusy] = useState(false);
  const srcName = endpoint(job.source_profile).name;
  const dstName = endpoint(job.dest_profile).name;

  const resolve = async (items: SyncConflictRecord[], resolution: 'source' | 'dest') => {
    setBusy(true);
    let failed = 0;
    for (const c of items) {
      try {
        await api.resolveSyncConflict(c.id, resolution);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    if (failed) toast(`${failed} conflict(s) could not be resolved.`, 'error');
    onChanged();
    if (items.length === conflicts.length) onClose();
  };

  const side = (size?: number | null, mtime?: string | null) => (
    <span className="text-text-muted">
      {size != null ? formatBytes(size) : '—'}
      {mtime ? ` · ${new Date(mtime).toLocaleString()}` : ''}
    </span>
  );

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-3xl max-h-[85vh] flex flex-col rounded-xl border border-border bg-surface-1 shadow-2xl text-left">
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-border">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">Conflicts in “{job.name}”</h3>
            <p className="text-xs text-text-muted">
              These files changed on both sides since the last run, so the job left them alone. Choose which copy to keep;
              it is applied on the next run.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={iconBtn}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-border">
          {conflicts.length === 0 ? (
            <p className="p-5 text-xs text-text-muted">No conflicts left.</p>
          ) : (
            conflicts.map((c) => (
              <div key={c.id} className="px-5 py-2.5 text-xs flex items-center gap-3">
                <div className="flex-1 min-w-0 space-y-0.5">
                  <div className="font-mono text-text-primary truncate" title={c.file_path}>
                    {c.file_path}
                  </div>
                  <div className="text-[11px]">
                    <span className="text-text-secondary">{srcName}: </span>
                    {side(c.local_size, c.local_mtime)}
                  </div>
                  <div className="text-[11px]">
                    <span className="text-text-secondary">{dstName}: </span>
                    {side(c.remote_size, c.remote_mtime)}
                  </div>
                </div>
                <button type="button" disabled={busy} onClick={() => resolve([c], 'source')} className={btnCls}>
                  Use {srcName}’s copy
                </button>
                <button type="button" disabled={busy} onClick={() => resolve([c], 'dest')} className={btnCls}>
                  Keep {dstName}’s copy
                </button>
              </div>
            ))
          )}
        </div>
        {conflicts.length > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
            <span className="text-[11px] text-text-muted mr-auto">For all {conflicts.length}:</span>
            <button type="button" disabled={busy} onClick={() => resolve(conflicts, 'source')} className={btnCls}>
              Use the source copies
            </button>
            <button type="button" disabled={busy} onClick={() => resolve(conflicts, 'dest')} className={btnCls}>
              Keep the destination copies
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
