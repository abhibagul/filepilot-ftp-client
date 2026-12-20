/**
 * Every transfer in one list: running, waiting (also for the network),
 * failed and done, with filters. Each row says where from and where to by
 * name; a failed one shows why, with Retry (and Sudo when it was refused for
 * permission).
 */
import { useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { createPortal } from 'react-dom';
import { ArrowUp, ArrowDown, ArrowLeftRight, Pause, Play, X, RotateCcw, ShieldCheck, CheckCircle2, FileText, WifiOff } from 'lucide-react';
import { useTransferStore, type OfflineTransferItem } from '../../stores/transferStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { formatBytes, formatSpeed, formatEta } from '../../lib/formatters';
import { originOf } from '../../lib/transferOrigins';
import { isPermissionFailure, useSudoStore } from '../../lib/sudoUpload';
import { useSafetyStore } from '../../lib/safety';
import type { TransferProgress } from '../../types/transfer';
import { TransferReportModal } from './TransferReportModal';

export type TransferFilter = 'all' | 'active' | 'waiting' | 'failed' | 'done';

/** One row: a transfer the app knows of, or one waiting for the network. */
export type TransferItem = { kind: 'transfer'; t: TransferProgress } | { kind: 'offline'; item: OfflineTransferItem };

export function groupOf(i: TransferItem): Exclude<TransferFilter, 'all'> {
  if (i.kind === 'offline') return 'waiting';
  switch (i.t.status) {
    case 'inprogress':
    case 'paused':
      return 'active';
    case 'queued':
      return 'waiting';
    case 'completed':
      return 'done';
    default:
      return 'failed';
  }
}

const ORDER: Exclude<TransferFilter, 'all'>[] = ['active', 'waiting', 'failed', 'done'];

/** All rows, running first, then waiting, failed, and done (newest first). */
export function transferItems(transfers: Map<string, TransferProgress>, history: TransferProgress[], offline: OfflineTransferItem[]): TransferItem[] {
  const all: TransferItem[] = [
    ...Array.from(transfers.values()).map((t) => ({ kind: 'transfer' as const, t })),
    ...offline.map((item) => ({ kind: 'offline' as const, item })),
    ...history.map((t) => ({ kind: 'transfer' as const, t })),
  ];
  return all.sort((a, b) => ORDER.indexOf(groupOf(a)) - ORDER.indexOf(groupOf(b)));
}

export function countByGroup(items: TransferItem[]): Record<TransferFilter, number> {
  const c: Record<TransferFilter, number> = { all: items.length, active: 0, waiting: 0, failed: 0, done: 0 };
  for (const i of items) c[groupOf(i)]++;
  return c;
}

const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;
const folderOf = (p: string) => {
  const parts = p.split(/[/\\]/);
  parts.pop();
  return parts.join(p.includes('\\') && !p.includes('/') ? '\\' : '/') || '/';
};

function useServerName() {
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  return (connId: string | null | undefined) => {
    if (!connId) return 'This computer';
    const s = sessions[connId];
    return (s?.profileId && profiles.find((p) => p.id === s.profileId)?.name) || s?.info?.host || 'a server';
  };
}

/** "This computer → Shop", by name, and the folder it goes to. */
function useRoute() {
  const name = useServerName();
  return (i: TransferItem): { from: string; to: string; folder: string } => {
    if (i.kind === 'offline') {
      const server = name(i.item.connection_id);
      return i.item.is_upload
        ? { from: 'This computer', to: server, folder: folderOf(i.item.remote_path) }
        : { from: server, to: 'This computer', folder: folderOf(i.item.local_path) };
    }
    const t = i.t;
    const o = originOf(t.id);
    if (o?.kind === 'migrate') return { from: name(o.srcConnId), to: name(o.destConnId), folder: folderOf(o.destPath) };
    const server = name(t.connection_id);
    return t.is_upload ? { from: 'This computer', to: server, folder: folderOf(t.dest_path) } : { from: server, to: 'This computer', folder: folderOf(t.dest_path) };
  };
}

function ago(ms: number | undefined): string {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

const iconBtn =
  'w-6 h-6 rounded-md flex items-center justify-center border-none bg-transparent cursor-pointer text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors';
const textBtn =
  'h-6 px-2 rounded-md inline-flex items-center gap-1 text-[11px] font-semibold border border-border bg-surface-1 text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors';

const FILTERS: { id: TransferFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Running' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'failed', label: 'Failed' },
  { id: 'done', label: 'Done' },
];

/** Every row's height (h-12). */
const ROW_HEIGHT = 48;
const keyOf = (i: TransferItem) => (i.kind === 'offline' ? `o-${i.item.id}` : i.t.id);

export function TransfersView() {
  const transfers = useTransferStore((s) => s.transfers);
  const history = useTransferStore((s) => s.history);
  const offline = useTransferStore((s) => s.offlineQueue);
  const clearFinished = useTransferStore((s) => s.clearFinished);
  const retry = useTransferStore((s) => s.retryTransfer);
  const [filter, setFilter] = useState<TransferFilter>('all');

  const items = useMemo(() => transferItems(transfers, history, offline), [transfers, history, offline]);
  const counts = useMemo(() => countByGroup(items), [items]);
  const shown = useMemo(() => (filter === 'all' ? items : items.filter((i) => groupOf(i) === filter)), [items, filter]);
  const retryable = items.filter((i) => i.kind === 'transfer' && groupOf(i) === 'failed' && originOf(i.t.id));
  // Thousands of files dropped at once are thousands of rows: only those in
  // view are drawn (every row is ROW_HEIGHT tall).
  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    getItemKey: (i) => keyOf(shown[i]),
  });

  const retryAll = async () => {
    let n = 0;
    for (const i of retryable) if (i.kind === 'transfer' && (await retry(i.t.id).catch(() => false))) n++;
    useToastStore.getState().addToast(`${n} transfer${n === 1 ? '' : 's'} started again`, 'info', 2500);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Filters, and what acts on all */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border bg-surface-1 shrink-0 overflow-x-auto scrollbar-none">
        <div role="radiogroup" aria-label="Show" className="flex items-center gap-1">
          {FILTERS.map((f) => {
            const on = filter === f.id;
            const n = counts[f.id];
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setFilter(f.id)}
                className={`h-6 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer border transition-colors whitespace-nowrap ${
                  on ? 'bg-brand-500/12 border-brand-500/40 text-text-primary' : 'bg-transparent border-transparent text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                }`}
              >
                {f.label}
                <span
                  className={`min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold tabular-nums inline-flex items-center justify-center ${
                    f.id === 'failed' && n > 0 ? 'bg-accent-red/15 text-accent-red' : on ? 'bg-brand-500/20 text-brand-600 dark:text-brand-300' : 'bg-surface-2 text-text-muted'
                  }`}
                >
                  {n}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex-1" />
        {retryable.length > 0 && (filter === 'all' || filter === 'failed') && (
          <button type="button" onClick={() => void retryAll()} className={textBtn}>
            <RotateCcw size={11} /> Retry failed
          </button>
        )}
        {counts.failed > 0 && filter === 'failed' && (
          <button type="button" onClick={() => clearFinished('failed')} className={textBtn}>
            <X size={11} /> Clear failed
          </button>
        )}
        {counts.done > 0 && (filter === 'all' || filter === 'done') && (
          <button type="button" onClick={() => clearFinished('done')} className={textBtn}>
            <CheckCircle2 size={11} /> Clear done
          </button>
        )}
      </div>

      <div ref={listRef} role="list" aria-label="Transfers" className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
        {shown.length === 0 ? (
          <EmptyState filter={filter} />
        ) : (
          <div role="none" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((v) => (
              <div role="none" key={v.key} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${v.start}px)` }}>
                <Row item={shown[v.index]} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyState({ filter }: { filter: TransferFilter }) {
  const text: Record<TransferFilter, [string, string]> = {
    all: ['No transfers yet', 'Drag files between the panes, or onto a tab, to copy them.'],
    active: ['Nothing is running', 'Transfers show here while they copy.'],
    waiting: ['Nothing is waiting', 'Transfers queue here when many start at once, or while you are offline.'],
    failed: ['Nothing failed', 'Failed transfers show here with the reason, ready to retry.'],
    done: ['Nothing finished yet', 'Finished transfers show here.'],
  };
  const [title, sub] = text[filter];
  return (
    <div className="h-full min-h-[120px] flex flex-col items-center justify-center gap-1 text-center px-6 select-none">
      <ArrowLeftRight size={18} className="text-text-muted opacity-60" />
      <p className="m-0 text-xs font-semibold text-text-secondary">{title}</p>
      <p className="m-0 text-[11px] text-text-muted">{sub}</p>
    </div>
  );
}

function Row({ item }: { item: TransferItem }) {
  const route = useRoute()(item);
  const group = groupOf(item);
  const pause = useTransferStore((s) => s.pauseTransfer);
  const resume = useTransferStore((s) => s.resumeTransfer);
  const cancel = useTransferStore((s) => s.cancelTransfer);
  const retry = useTransferStore((s) => s.retryTransfer);
  const removeOffline = useTransferStore((s) => s.removeFromOfflineQueue);
  const report = useTransferStore((s) => (item.kind === 'transfer' ? s.reports[item.t.id] : undefined));
  const [showReport, setShowReport] = useState(false);

  const isUpload = item.kind === 'offline' ? item.item.is_upload : item.t.is_upload;
  const migrate = item.kind === 'transfer' && originOf(item.t.id)?.kind === 'migrate';
  const name = item.kind === 'offline' ? item.item.file_name : baseName(item.t.source_path);
  const t = item.kind === 'transfer' ? item.t : null;
  const total = t?.total_bytes ?? (item.kind === 'offline' ? item.item.total_bytes : undefined);
  const percent = t && total ? Math.min(100, Math.round((t.transferred_bytes / total) * 100)) : 0;
  const sudoOn = useSafetyStore((st) => st.sudo);
  const refused = sudoOn && t ? isPermissionFailure(t) && !!t.connection_id && !!useConnectionStore.getState().sshCredentials(t.connection_id) : false;
  const canRetry = !!t && group === 'failed' && !!originOf(t.id);

  const Icon = migrate ? ArrowLeftRight : isUpload ? ArrowUp : ArrowDown;
  const tint =
    group === 'failed' ? 'bg-accent-red/10 text-accent-red' : group === 'done' ? 'bg-accent-green/10 text-accent-green' : group === 'waiting' ? 'bg-surface-2 text-text-muted' : 'bg-brand-500/12 text-brand-500';

  return (
    <div role="listitem" className="group flex items-center gap-3 px-3 h-12 border-b border-border/60 hover:bg-surface-hover/60 text-xs select-text">
      <span className={`w-7 h-7 rounded-lg shrink-0 flex items-center justify-center ${tint}`} title={migrate ? 'Copy between servers' : isUpload ? 'Upload' : 'Download'}>
        <Icon size={14} />
      </span>

      {/* What, and where from and to */}
      <div className="flex-1 min-w-0">
        <div className="truncate font-semibold text-text-primary leading-tight" title={t ? `${t.source_path} → ${t.dest_path}` : undefined}>
          {name}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-text-muted leading-tight">
          {route.from} <span aria-label="to">→</span> <span className="text-text-secondary">{route.to}</span>
          <span className="font-mono text-[10.5px]"> · {route.folder}</span>
        </div>
      </div>

      {/* How it is going */}
      <div className="w-[min(42%,300px)] shrink-0 flex flex-col items-stretch gap-1">
        {group === 'active' && t && (
          <>
            <div className="flex items-center justify-between text-[11px] tabular-nums">
              <span className="text-text-secondary">
                {t.status === 'paused' ? 'Paused · ' : ''}
                {formatBytes(t.transferred_bytes)}
                {total ? ` of ${formatBytes(total)}` : ''}
              </span>
              <span className="text-text-primary font-semibold">
                {t.status === 'inprogress' ? formatSpeed(t.speed_bps) : ''}
                {t.status === 'inprogress' && t.eta_seconds != null ? <span className="text-text-muted font-normal"> · {formatEta(t.eta_seconds)} left</span> : null}
                {!total ? '' : <span className="text-text-muted font-normal"> · {percent}%</span>}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-surface-3 overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${t.status === 'paused' ? 'bg-text-muted' : 'bg-brand-500'} ${t.status === 'inprogress' ? 'fp-progress-live' : ''}`}
                style={{ width: `${Math.max(2, percent)}%` }}
              />
            </div>
          </>
        )}
        {group === 'waiting' && (
          <span className="text-[11px] text-text-muted inline-flex items-center gap-1.5">
            {item.kind === 'offline' ? (
              <>
                <WifiOff size={11} /> Waits for the network
              </>
            ) : (
              'Waiting to start…'
            )}
            {total ? ` · ${formatBytes(total)}` : ''}
          </span>
        )}
        {group === 'failed' && t && (
          <span className="text-[11px] text-accent-red truncate" title={t.error || undefined}>
            {t.status === 'cancelled' ? 'Cancelled' : t.error || 'Failed'}
          </span>
        )}
        {group === 'done' && t && (
          <span className="text-[11px] text-text-muted tabular-nums">
            {formatBytes(total ?? t.transferred_bytes)}
            {t.finished_at ? ` · ${ago(t.finished_at)}` : ''}
          </span>
        )}
      </div>

      {/* What can be done with it */}
      <div className="w-[132px] shrink-0 flex items-center justify-end gap-1">
        {group === 'active' && t && (
          <>
            {t.status === 'paused' ? (
              <button type="button" onClick={() => resume(t.id)} title="Resume" aria-label={`Resume ${name}`} className={iconBtn}>
                <Play size={12} />
              </button>
            ) : (
              <button type="button" onClick={() => pause(t.id)} title="Pause" aria-label={`Pause ${name}`} className={iconBtn}>
                <Pause size={12} />
              </button>
            )}
            <button type="button" onClick={() => cancel(t.id)} title="Cancel" aria-label={`Cancel ${name}`} className={`${iconBtn} hover:!text-accent-red`}>
              <X size={13} />
            </button>
          </>
        )}
        {group === 'waiting' && (
          <button
            type="button"
            onClick={() => (item.kind === 'offline' ? removeOffline(item.item.id) : t && cancel(t.id))}
            title="Remove"
            aria-label={`Remove ${name}`}
            className={`${iconBtn} hover:!text-accent-red`}
          >
            <X size={13} />
          </button>
        )}
        {refused && group === 'failed' && t && (
          <button
            type="button"
            onClick={() => useSudoStore.getState().offer([{ connectionId: t.connection_id!, localPath: t.source_path, destPath: t.dest_path }])}
            title="Finish this upload as superuser (sudo)"
            className={textBtn}
          >
            <ShieldCheck size={11} /> Sudo
          </button>
        )}
        {canRetry && t && (
          <button
            type="button"
            onClick={() => void retry(t.id).catch((e) => useToastStore.getState().addToast(`Could not start it again: ${e}`, 'error', 6000))}
            title="Start it again"
            className={textBtn}
          >
            <RotateCcw size={11} /> Retry
          </button>
        )}
        {report && group !== 'active' && (
          <button type="button" onClick={() => setShowReport(true)} title="What was copied, skipped and failed" className={textBtn}>
            <FileText size={11} /> Report{report.failed.length ? ` (${report.failed.length})` : ''}
          </button>
        )}
        {group === 'done' && !report && <CheckCircle2 size={14} className="text-accent-green mr-1" aria-label="Done" />}
      </div>

      {showReport && report && t &&
        createPortal(<TransferReportModal report={report} title={`${t.source_path} → ${t.dest_path}`} onClose={() => setShowReport(false)} />, document.body)}
    </div>
  );
}
