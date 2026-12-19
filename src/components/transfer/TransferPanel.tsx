/**
 * The bottom panel: Transfers | Sync | Logs | Console | SSH.
 *
 * The header carries what is about all transfers: how fast they go now (a
 * small live graph), the speed limit, and a ⋯ menu (import and export the
 * queue, the audit log, clearing the history).
 */
import { useEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  ChevronDown,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Gauge,
  WifiOff,
  ArrowLeftRight,
  FolderSync,
  ScrollText,
  Terminal,
  Server,
  FolderInput,
  FolderOutput,
  FileText,
  Trash2,
  ArrowLeft,
  ArrowRight,
  RotateCcw,
} from 'lucide-react';
import { loadPanelOrder, moveTo, savePanelOrder } from '../../lib/panelTabOrder';
import { useTransferStore } from '../../stores/transferStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import * as api from '../../lib/tauri-api';
import { formatSpeed } from '../../lib/formatters';
import { useToastStore } from '../../stores/toastStore';
import { MessageLogPanel } from '../layout/MessageLogPanel';
import { TerminalPanel } from '../layout/TerminalPanel';
import { SshTerminalPanel } from '../layout/SshTerminalPanel';
import { ContextMenu, type MenuItem } from '../layout/sidebar/ContextMenu';
import { SyncTab } from './SyncTab';
import { TransfersView, countByGroup, transferItems } from './TransfersView';
import { Select } from '../ui/Select';

export type PanelView = 'transfers' | 'sync' | 'logs' | 'terminal' | 'ssh';

const SPEED_LIMITS = [
  { label: 'No limit', value: 0 },
  { label: '100 KB/s', value: 100 * 1024 },
  { label: '500 KB/s', value: 500 * 1024 },
  { label: '1 MB/s', value: 1024 * 1024 },
  { label: '5 MB/s', value: 5 * 1024 * 1024 },
  { label: '10 MB/s', value: 10 * 1024 * 1024 },
  { label: '25 MB/s', value: 25 * 1024 * 1024 },
  { label: '50 MB/s', value: 50 * 1024 * 1024 },
];

const VIEWS: { id: PanelView; label: string; icon: typeof Gauge; title: string }[] = [
  { id: 'transfers', label: 'Transfers', icon: ArrowLeftRight, title: 'Running, waiting, failed and finished transfers' },
  { id: 'sync', label: 'Sync', icon: FolderSync, title: 'Compare and sync two folders' },
  { id: 'logs', label: 'Logs', icon: ScrollText, title: 'What FilePilot said to the servers' },
  { id: 'terminal', label: 'Console', icon: Terminal, title: 'A command line on this computer' },
  { id: 'ssh', label: 'SSH', icon: Server, title: 'A command line on the server' },
];

interface TransferPanelProps {
  /** Controlled open/collapsed state (the layout shrinks the panel to its
   *  header when collapsed). */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

export function TransferPanel({ expanded: expandedProp, onExpandedChange }: TransferPanelProps = {}) {
  const [expandedState, setExpandedState] = useState(true);
  const expanded = expandedProp ?? expandedState;
  const setExpanded = (v: boolean) => {
    setExpandedState(v);
    onExpandedChange?.(v);
  };
  const [view, setView] = useState<PanelView>('transfers');
  // The tabs in the order the user dragged them to (saved).
  const [order, setOrder] = useState<PanelView[]>(() => loadPanelOrder(VIEWS.map((v) => v.id)));
  const reorder = (next: PanelView[]) => {
    setOrder(next);
    savePanelOrder(next);
  };
  const tabRefs = useRef<Partial<Record<PanelView, HTMLButtonElement | null>>>({});
  /** A tab being dragged: where it started, and where it would land (an index in `order`, or its length for the end). */
  const [drag, setDrag] = useState<{ id: PanelView; startX: number; active: boolean; to: number } | null>(null);
  const dragged = useRef(false);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; id: PanelView } | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const showMessageLog = useFileSystemStore((s) => s.showMessageLog);
  const showTransferPanel = useFileSystemStore((s) => s.showTransferPanel);
  useEffect(() => {
    if (showMessageLog) setView('logs');
    else if (showTransferPanel && view === 'logs') setView('transfers');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMessageLog, showTransferPanel]);

  const transfers = useTransferStore((s) => s.transfers);
  const history = useTransferStore((s) => s.history);
  const offline = useTransferStore((s) => s.offlineQueue);
  const isOnline = useTransferStore((s) => s.isOnline);
  const globalSpeedLimit = useTransferStore((s) => s.globalSpeedLimit);
  const setGlobalLimit = useTransferStore((s) => s.setGlobalLimit);
  const counts = countByGroup(transferItems(transfers, history, offline));

  const open = (v: PanelView) => {
    setView(v);
    if (!expanded) setExpanded(true);
  };

  const exportAudit = async () => {
    if (history.length === 0) {
      useToastStore.getState().addToast('No finished transfers to export yet.', 'info', 3000);
      return;
    }
    try {
      const saved = await api.exportTransferAuditLog(
        history.map((h) => ({ id: h.id, source_path: h.source_path, dest_path: h.dest_path, is_upload: h.is_upload, total_bytes: h.total_bytes || null, status: h.status, error: h.error || null })),
      );
      if (saved) useToastStore.getState().addToast('Transfer audit log exported.', 'success', 3000);
    } catch (err) {
      useToastStore.getState().addToast(`Could not export the audit log: ${err}`, 'error', 5000);
    }
  };

  const menuItems: MenuItem[] = [
    { kind: 'item', label: 'Import queue…', icon: <FolderInput size={12} />, onSelect: () => void useTransferStore.getState().importQueue() },
    { kind: 'item', label: 'Export queue…', icon: <FolderOutput size={12} />, onSelect: () => void useTransferStore.getState().exportQueue() },
    { kind: 'separator' },
    { kind: 'item', label: 'Export audit log…', icon: <FileText size={12} />, hint: 'Markdown', onSelect: () => void exportAudit() },
    { kind: 'item', label: 'Clear the history', icon: <Trash2 size={12} />, danger: true, disabled: history.length === 0, onSelect: () => useTransferStore.getState().clearHistory() },
  ];

  const running = counts.active;

  return (
    <div
      role="region"
      aria-label="Transfers and logs"
      data-region="Transfers panel"
      className={`@container bg-surface-1 border-t border-border select-none flex flex-col overflow-hidden transition-all duration-150 ${
        isMaximized ? 'fixed inset-0 z-[80]' : expanded ? 'shrink-0 h-full w-full' : 'shrink-0 w-full'
      }`}
    >
      {/* Header: the views, then what is about all transfers */}
      <div className="flex items-stretch h-10 bg-surface-2 border-b border-border shrink-0">
        {/* Boxy tabs: the one open is the panel's colour, with a green line under it */}
        <div role="tablist" aria-label="Bottom panel" className="flex items-stretch min-w-0 overflow-x-auto scrollbar-none">
          {order.map((id, index) => {
            const v = VIEWS.find((x) => x.id === id)!;
            const on = expanded && view === v.id;
            const Icon = v.icon;
            const lifting = drag?.active && drag.id === v.id;
            // Where the dragged tab would land: a green line before this tab (or after the last).
            const dropBefore = drag?.active && drag.to === index && drag.id !== v.id && order[index - 1] !== drag.id;
            const dropAfter = drag?.active && index === order.length - 1 && drag.to === order.length && drag.id !== v.id;
            return (
              <button
                key={v.id}
                ref={(el) => {
                  tabRefs.current[v.id] = el;
                }}
                type="button"
                role="tab"
                aria-selected={on}
                title={`${v.title} (drag to move)`}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  dragged.current = false;
                  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                  setDrag({ id: v.id, startX: e.clientX, active: false, to: index });
                }}
                onPointerMove={(e) => {
                  if (!drag || drag.id !== v.id) return;
                  if (!drag.active && Math.abs(e.clientX - drag.startX) < 5) return;
                  // The first tab whose middle is right of the pointer: it lands before that one.
                  let to = order.length;
                  for (let i = 0; i < order.length; i++) {
                    const r = tabRefs.current[order[i]]?.getBoundingClientRect();
                    if (r && e.clientX < r.left + r.width / 2) {
                      to = i;
                      break;
                    }
                  }
                  setDrag({ ...drag, active: true, to });
                }}
                onPointerUp={() => {
                  if (drag?.active) {
                    dragged.current = true;
                    const from = order.indexOf(drag.id);
                    if (drag.to !== from && drag.to !== from + 1) reorder(moveTo(order, from, drag.to));
                  }
                  setDrag(null);
                }}
                onPointerCancel={() => setDrag(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabMenu({ x: e.clientX, y: e.clientY, id: v.id });
                }}
                onClick={() => {
                  // The end of a drag is not a click.
                  if (dragged.current) {
                    dragged.current = false;
                    return;
                  }
                  if (on) setExpanded(false);
                  else open(v.id);
                }}
                className={`relative h-full px-3 @3xl:px-4 inline-flex items-center gap-1.5 text-xs cursor-pointer border-0 border-r border-r-border border-b-2 transition-colors whitespace-nowrap ${lifting ? 'opacity-50 cursor-grabbing' : ''} ${
                  on
                    ? 'bg-surface-1 text-text-primary font-semibold border-b-brand-500'
                    : 'bg-transparent text-text-secondary border-b-transparent hover:bg-surface-hover hover:text-text-primary font-medium'
                }`}
              >
                <Icon size={12} className={on ? 'text-brand-500' : ''} />
                <span className="hidden @2xl:inline">{v.label}</span>
                {v.id === 'transfers' && running > 0 && (
                  <span className="min-w-[16px] h-4 px-1 rounded-full bg-brand-500 text-white text-[10px] font-bold tabular-nums inline-flex items-center justify-center">{running}</span>
                )}
                {v.id === 'transfers' && counts.failed > 0 && (
                  <span className="w-1.5 h-1.5 rounded-full bg-accent-red" aria-label={`${counts.failed} failed`} />
                )}
                {dropBefore && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-[3px] -ml-[2px] rounded-full bg-brand-500" />}
                {dropAfter && <span aria-hidden className="absolute right-0 top-1.5 bottom-1.5 w-[3px] -mr-[2px] rounded-full bg-brand-500" />}
              </button>
            );
          })}
        </div>

        <div className="flex-1 min-w-0 flex items-center gap-2 pl-2 pr-2">
        {!isOnline && (
          <span className="inline-flex items-center gap-1 h-6 px-2 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap" title="Transfers wait and start when the network is back">
            <WifiOff size={11} /> Offline<span className="hidden @3xl:inline"> · {offline.length} waiting</span>
          </span>
        )}

        <div className="flex-1" />

        <SpeedNow />

        <div className="hidden @xl:flex items-center gap-1.5" title="Maximum speed of all transfers together. Applies to running transfers at once.">
          <Gauge size={12} className="text-text-muted" />
          <Select aria-label="Speed limit for all transfers" value={globalSpeedLimit} onChange={setGlobalLimit} size="sm" fullWidth={false} options={SPEED_LIMITS.map((l) => ({ value: l.value, label: l.label }))} />
        </div>

        <button
          type="button"
          aria-label="More"
          title="Import or export the queue, the audit log, clear the history"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({ x: r.right - 200, y: r.bottom + 4 });
          }}
          className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
        >
          <MoreHorizontal size={15} />
        </button>
        {expanded && (
          <button
            type="button"
            onClick={() => setIsMaximized(!isMaximized)}
            aria-label={isMaximized ? 'Restore panel size' : 'Maximize panel'}
            title={isMaximized ? 'Restore panel size' : 'Maximize panel'}
            className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        <button
          type="button"
          aria-label={expanded ? 'Collapse transfer panel' : 'Expand transfer panel'}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
        </div>
      </div>

      {expanded && (
        <div className="flex-1 flex flex-col min-h-0 bg-surface-0/20">
          {view === 'transfers' && <TransfersView />}
          {view === 'sync' && (
            <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
              <SyncTab />
            </div>
          )}
          {view === 'logs' && <MessageLogPanel />}
          {view === 'terminal' && <TerminalPanel />}
          {view === 'ssh' && <SshTerminalPanel />}
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {tabMenu && (
        <ContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
          items={(() => {
            const i = order.indexOf(tabMenu.id);
            const isDefault = order.every((id, n) => id === VIEWS[n].id);
            return [
              { kind: 'item', label: 'Move left', icon: <ArrowLeft size={12} />, disabled: i === 0, onSelect: () => reorder(moveTo(order, i, i - 1)) },
              { kind: 'item', label: 'Move right', icon: <ArrowRight size={12} />, disabled: i === order.length - 1, onSelect: () => reorder(moveTo(order, i, i + 2)) },
              { kind: 'separator' },
              { kind: 'item', label: 'Reset tab order', icon: <RotateCcw size={12} />, disabled: isDefault, onSelect: () => reorder(VIEWS.map((x) => x.id)) },
            ] as MenuItem[];
          })()}
        />
      )}
    </div>
  );
}

/** How fast all transfers go now: a live graph of the last 30 s, and the number. */
function SpeedNow() {
  const speedHistory = useTransferStore((s) => s.speedHistory);
  const active = useTransferStore((s) => s.transfers.size);
  const now = speedHistory.length ? speedHistory[speedHistory.length - 1] : 0;
  const peak = Math.max(0, ...speedHistory);
  const avg = speedHistory.length ? Math.round(speedHistory.reduce((a, b) => a + b, 0) / speedHistory.length) : 0;
  if (!active && !speedHistory.some((v) => v > 0)) return null;

  const W = 72;
  const H = 20;
  const max = Math.max(peak, 1);
  const step = W / Math.max(speedHistory.length - 1, 1);
  const pts = speedHistory.map((v, i) => `${(i * step).toFixed(1)},${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`).join(' ');

  return (
    <div className="hidden @lg:flex items-center gap-2" title={`Now ${formatSpeed(now)} · average ${formatSpeed(avg)} · peak ${formatSpeed(peak)} (last 30 s)`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="overflow-visible">
        {pts && (
          <>
            <polygon points={`0,${H} ${pts} ${W},${H}`} fill="var(--color-brand-500)" fillOpacity={0.12} />
            <polyline points={pts} fill="none" stroke="var(--color-brand-500)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          </>
        )}
      </svg>
      <span className="text-[11.5px] font-semibold text-text-primary tabular-nums whitespace-nowrap">{formatSpeed(now)}</span>
    </div>
  );
}
