import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ChevronUp,
  ChevronDown,
  ArrowUpCircle,
  ArrowDownCircle,
  CheckCircle2,
  XCircle,
  Clock,
  Trash2,
  Pause,
  Play,
  X,
  Gauge,
  FolderInput,
  FolderOutput,
  Calendar,
  Wifi,
  WifiOff,
  FileText,
  Terminal,
  Maximize2,
  Minimize2,
  Server,
  FolderSync
} from 'lucide-react';
import { useTransferStore } from '../../stores/transferStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import * as api from '../../lib/tauri-api';
import { formatBytes, formatSpeed, formatEta } from '../../lib/formatters';
import { useToastStore } from '../../stores/toastStore';
import type { TransferProgress } from '../../types/transfer';
import { SchedulerTab } from './SchedulerTab';
import { MessageLogPanel } from '../layout/MessageLogPanel';
import { TerminalPanel } from '../layout/TerminalPanel';
import { SshTerminalPanel } from '../layout/SshTerminalPanel';
import { SyncTab } from './SyncTab';
import { TransferReportModal } from './TransferReportModal';
import { createPortal } from 'react-dom';
import { Select } from '../ui/Select';

type TabType = 'logs' | 'queued' | 'failed' | 'successful' | 'scheduler' | 'offline' | 'analytics' | 'terminal' | 'ssh' | 'sync';

const SPEED_LIMITS = [
  { label: 'No Limit', value: 0 },
  { label: '100 KB/s', value: 100 * 1024 },
  { label: '500 KB/s', value: 500 * 1024 },
  { label: '1 MB/s', value: 1024 * 1024 },
  { label: '5 MB/s', value: 5 * 1024 * 1024 },
  { label: '10 MB/s', value: 10 * 1024 * 1024 },
  { label: '25 MB/s', value: 25 * 1024 * 1024 },
  { label: '50 MB/s', value: 50 * 1024 * 1024 },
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
  const [activeTab, setActiveTab] = useState<TabType>('queued');
  const tabsRef = useRef<HTMLDivElement>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  // Keep the chosen tab in view when the tab row is wider than the panel.
  useEffect(() => {
    const el = tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab, expanded]);

  const showMessageLog = useFileSystemStore((s) => s.showMessageLog);
  const showTransferPanel = useFileSystemStore((s) => s.showTransferPanel);

  useEffect(() => {
    if (showMessageLog) {
      setActiveTab('logs');
    } else if (showTransferPanel && activeTab === 'logs') {
      setActiveTab('queued');
    }
  }, [showMessageLog, showTransferPanel]);
  const transfers = useTransferStore((s) => s.transfers);
  const history = useTransferStore((s) => s.history);
  const successfulCount = useTransferStore((s) => s.successfulCount);
  const failedCount = useTransferStore((s) => s.failedCount);
  const clearHistory = useTransferStore((s) => s.clearHistory);
  const globalSpeedLimit = useTransferStore((s) => s.globalSpeedLimit);
  const setGlobalLimit = useTransferStore((s) => s.setGlobalLimit);
  const exportQueue = useTransferStore((s) => s.exportQueue);
  const importQueue = useTransferStore((s) => s.importQueue);

  // Offline queue store states
  const offlineQueue = useTransferStore((s) => s.offlineQueue);
  const isOnline = useTransferStore((s) => s.isOnline);
  const removeFromOfflineQueue = useTransferStore((s) => s.removeFromOfflineQueue);

  const activeTransfers = Array.from(transfers.values());
  const failedTransfers = history.filter((t) => t.status === 'failed' || t.status === 'cancelled');
  const successfulTransfers = history.filter((t) => t.status === 'completed');

  const [unresolvedConflictsCount, setUnresolvedConflictsCount] = useState(0);

  useEffect(() => {
    const fetchConflicts = async () => {
      try {
        const list = await invoke<any[]>('get_unresolved_conflicts');
        setUnresolvedConflictsCount(list.length);
      } catch (e) {
        console.error('Failed to get unresolved conflicts:', e);
      }
    };
    fetchConflicts();
    const interval = setInterval(fetchConflicts, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleExportAudit = async () => {
    const mappedHistory = history.map((h) => ({
      id: h.id,
      source_path: h.source_path,
      dest_path: h.dest_path,
      is_upload: h.is_upload,
      total_bytes: h.total_bytes || null,
      status: h.status,
      error: h.error || null,
    }));
    
    if (mappedHistory.length === 0) {
      useToastStore.getState().addToast('No transfer history to export.', 'info', 3000);
      return;
    }
    
    try {
      const saved = await api.exportTransferAuditLog(mappedHistory);
      if (saved) {
        useToastStore.getState().addToast('Transfer audit log exported.', 'success', 3000);
      }
    } catch (err) {
      useToastStore.getState().addToast('Failed to export audit log: ' + err, 'error', 5000);
    }
  };

  return (
    <div role="region" aria-label="Transfers and logs" data-region="Transfers panel" className={`@container bg-surface-1 border-t border-border select-none flex flex-col overflow-hidden transition-all duration-150 ${
      isMaximized 
        ? 'fixed inset-0 z-[80]' 
        : expanded ? 'shrink-0 h-full w-full' : 'shrink-0 w-full'
    }`}>
      {/* Toggle header */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-surface-1 border-b border-border shrink-0">
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
        >
          <span className="text-xs font-semibold text-text-primary whitespace-nowrap">Transfers & Queue</span>
          {activeTransfers.length > 0 && (
            <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full bg-brand-600/20 text-brand-400 text-[11px] font-semibold animate-pulse">
              {activeTransfers.length} active
            </span>
          )}
          {offlineQueue.length > 0 && (
            <span className="inline-block whitespace-nowrap px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-500 text-[11px] font-semibold">
              {offlineQueue.length}<span className="hidden @3xl:inline"> offline</span> pending
            </span>
          )}

          {/* Network status badge */}
          <div className="flex items-center gap-1 ml-1">
            {isOnline ? (
              <span className="flex items-center gap-1 text-[11px] font-semibold text-accent-green bg-accent-green/15 px-1.5 py-0.5 rounded">
                <Wifi size={10} />
                <span className="hidden @3xl:inline">Online</span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-500 bg-amber-500/15 px-1.5 py-0.5 rounded animate-pulse">
                <WifiOff size={10} />
                <span className="whitespace-nowrap">Offline<span className="hidden @3xl:inline"> Mode (Queueing)</span></span>
              </span>
            )}
          </div>
        </button>
        <div className="flex items-center gap-2 @3xl:gap-4 shrink-0">
          {/* Queue Import/Export */}
          {expanded && (
            <div className="flex items-center gap-2">
              <button
                onClick={importQueue}
                title="Import Queue from XML"
                aria-label="Import queue"
                className="flex items-center gap-1 px-1.5 @4xl:px-2 py-1 @4xl:py-0.5 rounded bg-surface-3 hover:bg-surface-hover border border-border text-text-secondary hover:text-text-primary text-[11px] font-semibold cursor-pointer"
              >
                <FolderInput size={11} />
                <span className="hidden @4xl:inline whitespace-nowrap">Import Queue</span>
              </button>
              <button
                onClick={exportQueue}
                title="Export Queue to XML"
                aria-label="Export queue"
                className="flex items-center gap-1 px-1.5 @4xl:px-2 py-1 @4xl:py-0.5 rounded bg-surface-3 hover:bg-surface-hover border border-border text-text-secondary hover:text-text-primary text-[11px] font-semibold cursor-pointer"
              >
                <FolderOutput size={11} />
                <span className="hidden @4xl:inline whitespace-nowrap">Export Queue</span>
              </button>
            </div>
          )}

          {/* Global Speed Limiter Dropdown */}
          {expanded && (
            <div
              className="flex items-center gap-1.5 text-xs"
              title="Maximum speed of all transfers together (scheduled jobs included). Applies to running transfers at once."
            >
              <Gauge size={12} className="text-text-muted" />
              <span className="hidden @3xl:inline text-[11px] text-text-secondary font-semibold whitespace-nowrap">Speed limit:</span>
              <Select
                aria-label="Speed limit for all transfers"
                value={globalSpeedLimit}
                onChange={setGlobalLimit}
                size="sm"
                fullWidth={false}
                options={SPEED_LIMITS.map((lim) => ({ value: lim.value, label: lim.label }))}
              />
            </div>
          )}

          {history.length > 0 && expanded && (
            <div className="flex items-center gap-2">
              <button
                onClick={handleExportAudit}
                className="flex items-center gap-1 text-[11px] text-text-muted hover:text-brand-400 font-semibold cursor-pointer border-none bg-transparent"
                title="Save the transfer history as a Markdown table"
                aria-label="Export audit log"
              >
                <FileText size={11} />
                <span className="hidden @5xl:inline whitespace-nowrap">Export Audit Log</span>
              </button>
              <div className="w-px h-3 bg-border" />
              <button
                onClick={clearHistory}
                className="flex items-center gap-1 text-[11px] text-text-muted hover:text-accent-red font-semibold cursor-pointer border-none bg-transparent"
                title="Clear the transfer history"
                aria-label="Clear history"
              >
                <Trash2 size={11} />
                <span className="hidden @5xl:inline whitespace-nowrap">Clear History</span>
              </button>
            </div>
          )}
          {expanded && (
            <button
              onClick={() => setIsMaximized(!isMaximized)}
              className="text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer mr-2.5"
              title={isMaximized ? "Restore panel size" : "Maximize panel to fullscreen"}
            >
              {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
          <button aria-label={expanded ? 'Collapse transfer panel' : 'Expand transfer panel'} aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        </div>
      </div>

      {/* Tabs and transfer list */}
      {expanded && (
        <div className="flex flex-col flex-1 min-h-0">
          {/* Tabs bar */}
          <div
            ref={tabsRef}
            role="tablist"
            aria-label="Transfer panel"
            onWheel={(e) => {
              // A mouse wheel scrolls the tab row sideways when it does not fit.
              const el = e.currentTarget;
              if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
            }}
            className="flex bg-surface-2 border-b border-border shrink-0 text-xs overflow-x-auto scrollbar-thin"
          >
            <button
              onClick={() => setActiveTab('logs')}
              role="tab"
              aria-selected={activeTab === 'logs'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'logs'
                  ? 'bg-surface-1 text-[#00b857] border-b-2 border-b-[#00b857]'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span title="System message log">Logs</span>
            </button>
            <button
              onClick={() => setActiveTab('terminal')}
              role="tab"
              aria-selected={activeTab === 'terminal'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'terminal'
                  ? 'bg-surface-1 text-[#00ff66] border-b-2 border-b-[#00ff66]'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <Terminal size={11} className="hidden @4xl:block shrink-0" />
              <span title="Local command console">Console</span>
            </button>
            <button
              onClick={() => setActiveTab('ssh')}
              role="tab"
              aria-selected={activeTab === 'ssh'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'ssh'
                  ? 'bg-surface-1 text-cyan-400 border-b-2 border-b-cyan-400'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <Server size={11} className="hidden @4xl:block shrink-0" />
              <span title="SSH remote shell">SSH</span>
            </button>
            <button
              onClick={() => setActiveTab('queued')}
              role="tab"
              aria-selected={activeTab === 'queued'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'queued'
                  ? 'bg-surface-1 text-text-primary border-b-2 border-b-brand-500'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span title="Queued and active transfers">Queue</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                activeTab === 'queued'
                  ? 'bg-brand-600/20 text-brand-400'
                  : 'bg-surface-3 text-text-muted border border-border/80'
              }`}>
                {activeTransfers.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab('offline')}
              role="tab"
              aria-selected={activeTab === 'offline'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'offline'
                  ? 'bg-surface-1 text-amber-600 border-b-2 border-b-amber-500'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span title="Transfers waiting for the network">Offline</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                activeTab === 'offline'
                  ? 'bg-amber-500/20 text-amber-600'
                  : 'bg-surface-3 text-text-muted border border-border/80'
              }`}>
                {offlineQueue.length}
              </span>
            </button>
            <button
              onClick={() => setActiveTab('failed')}
              role="tab"
              aria-selected={activeTab === 'failed'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'failed'
                  ? 'bg-surface-1 text-accent-red border-b-2 border-b-accent-red'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span title="Failed transfers">Failed</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                activeTab === 'failed'
                  ? 'bg-red-500/20 text-accent-red'
                  : 'bg-surface-3 text-text-muted border border-border/80'
              }`}>
                {failedCount}
              </span>
            </button>
            <button
              onClick={() => setActiveTab('successful')}
              role="tab"
              aria-selected={activeTab === 'successful'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium cursor-pointer border-none transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === 'successful'
                  ? 'bg-surface-1 text-accent-green border-b-2 border-b-accent-green'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span title="Completed transfers">Done</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                activeTab === 'successful'
                  ? 'bg-emerald-500/20 text-accent-green'
                  : 'bg-surface-3 text-text-muted border border-border/80'
              }`}>
                {successfulCount}
              </span>
            </button>
            <button
              onClick={() => setActiveTab('scheduler')}
              role="tab"
              aria-selected={activeTab === 'scheduler'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium flex items-center gap-1 cursor-pointer border-none transition-colors whitespace-nowrap ${
                activeTab === 'scheduler'
                  ? 'bg-surface-1 text-brand-450 border-b-2 border-b-brand-500'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <Calendar size={11} className="hidden @4xl:block shrink-0" />
              <span title="Scheduled jobs">Scheduler</span>
              {unresolvedConflictsCount > 0 && (
                <span
                  title={`${unresolvedConflictsCount} conflict(s) in scheduled jobs to review`}
                  className="ml-1 px-1.5 py-0.5 text-[11px] font-bold text-white bg-amber-500 rounded-full min-w-[14px] text-center inline-block"
                >
                  {unresolvedConflictsCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('sync')}
              role="tab"
              aria-selected={activeTab === 'sync'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium flex items-center gap-1 cursor-pointer border-none transition-colors whitespace-nowrap ${
                activeTab === 'sync'
                  ? 'bg-surface-1 text-[#00b857] border-b-2 border-b-[#00b857]'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <FolderSync size={11} className="hidden @4xl:block shrink-0" />
              <span title="Compare and sync folders">Folder Sync</span>
            </button>
            <button
              onClick={() => setActiveTab('analytics')}
              role="tab"
              aria-selected={activeTab === 'analytics'}
              className={`px-2 @3xl:px-3 py-2 border-r border-border font-medium flex items-center gap-1 cursor-pointer border-none transition-colors whitespace-nowrap ${
                activeTab === 'analytics'
                  ? 'bg-surface-1 text-brand-400 border-b-2 border-b-brand-500'
                  : 'text-text-secondary bg-transparent hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <Gauge size={11} className="hidden @4xl:block shrink-0" />
              <span title="Transfer speed analytics">Speed</span>
            </button>
          </div>

          {/* List panel */}
          <div
            // Scrolls with the arrow keys once focused.
            tabIndex={activeTab !== 'terminal' && activeTab !== 'ssh' ? 0 : undefined}
            aria-label={activeTab !== 'terminal' && activeTab !== 'ssh' ? 'Panel content' : undefined}
            role={activeTab !== 'terminal' && activeTab !== 'ssh' ? 'region' : undefined}
            className={`flex-1 flex flex-col min-h-0 bg-surface-0/20 ${activeTab !== 'terminal' && activeTab !== 'ssh' ? 'overflow-y-auto scrollbar-thin' : ''}`}
          >
            {activeTab === 'logs' && (
              <MessageLogPanel />
            )}

            {activeTab === 'terminal' && (
              <TerminalPanel />
            )}

            {activeTab === 'ssh' && (
              <SshTerminalPanel />
            )}

            {activeTab === 'sync' && (
              <SyncTab />
            )}

            {activeTab === 'queued' && (
              activeTransfers.length === 0 ? (
                <EmptyStateMessage message="No active or queued transfers" />
              ) : (
                activeTransfers.map((t) => <TransferRow key={t.id} transfer={t} />)
              )
            )}

            {activeTab === 'offline' && (
              offlineQueue.length === 0 ? (
                <EmptyStateMessage message="No offline pending transfers queued" />
              ) : (
                offlineQueue.map((item) => (
                  <OfflineRow key={item.id} item={item} onRemove={removeFromOfflineQueue} />
                ))
              )
            )}

            {activeTab === 'failed' && (
              failedTransfers.length === 0 ? (
                <EmptyStateMessage message="No failed transfers" />
              ) : (
                failedTransfers.map((t) => <TransferRow key={t.id} transfer={t} />)
              )
            )}

            {activeTab === 'successful' && (
              successfulTransfers.length === 0 ? (
                <EmptyStateMessage message="No successful transfers" />
              ) : (
                successfulTransfers.map((t) => <TransferRow key={t.id} transfer={t} />)
              )
            )}

            {activeTab === 'scheduler' && (
              <SchedulerTab />
            )}

            {activeTab === 'analytics' && (
              <SpeedAnalyticsView />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SpeedAnalyticsView() {
  const speedHistory = useTransferStore((s) => s.speedHistory);
  
  const peakSpeed = Math.max(...speedHistory, 0);
  const avgSpeed = speedHistory.length > 0
    ? Math.round(speedHistory.reduce((a, b) => a + b, 0) / speedHistory.length)
    : 0;
  const currentSpeed = speedHistory.length > 0 ? speedHistory[speedHistory.length - 1] : 0;

  // Render SVG path
  const width = 500;
  const height = 100;
  const maxVal = Math.max(peakSpeed, 1024 * 1024); // at least 1MB/s scale

  let points = '';
  if (speedHistory.length > 0) {
    const step = width / Math.max(speedHistory.length - 1, 1);
    points = speedHistory
      .map((val, i) => {
        const x = i * step;
        const y = height - (val / maxVal) * (height - 10) - 5;
        return `${x},${y}`;
      })
      .join(' ');
  }

  const pathD = points ? `M ${points}` : '';
  const areaD = points ? `M 0,${height} L ${points} L ${width},${height} Z` : '';

  return (
    <div className="p-4 space-y-4 text-left select-text">
      {/* Stats Cards */}
      <div className="grid grid-cols-3 gap-3">
        <div className="p-2.5 rounded-lg border border-border bg-surface-2">
          <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block">Current Speed</span>
          <span className="text-sm font-bold text-brand-400 font-mono mt-0.5 block">{formatSpeed(currentSpeed)}</span>
        </div>
        <div className="p-2.5 rounded-lg border border-border bg-surface-2">
          <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block">Average Speed</span>
          <span className="text-sm font-bold text-text-primary font-mono mt-0.5 block">{formatSpeed(avgSpeed)}</span>
        </div>
        <div className="p-2.5 rounded-lg border border-border bg-surface-2">
          <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block">Peak Speed</span>
          <span className="text-sm font-bold text-accent-green font-mono mt-0.5 block">{formatSpeed(peakSpeed)}</span>
        </div>
      </div>

      {/* SVG Chart */}
      <div className="p-3 rounded-lg border border-border bg-surface-2 flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px] font-bold text-text-muted uppercase tracking-wider select-none">
          <span>Real-time Speed History (30s)</span>
          <span className="font-mono text-text-secondary">Scale: {formatSpeed(maxVal)}</span>
        </div>
        
        <div className="h-28 bg-surface-3 rounded border border-border/40 relative overflow-hidden flex items-end">
          {speedHistory.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center text-[11px] text-text-muted font-sans italic select-none">
              Start a file transfer to see real-time performance analytics.
            </div>
          ) : (
            <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-24 overflow-visible">
              {/* Area under curve */}
              {areaD && <path d={areaD} fill="#00b857" fillOpacity="0.08" />}
              
              {/* Line curve */}
              {pathD && (
                <path
                  d={pathD}
                  fill="none"
                  stroke="#00b857"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyStateMessage({ message }: { message: string }) {
  return (
    <div className="flex items-center justify-center h-full py-8 text-xs text-text-muted select-none">
      <Clock size={14} className="mr-1.5 opacity-40" />
      {message}
    </div>
  );
}

function OfflineRow({ item, onRemove }: { item: any; onRemove: (id: string) => void }) {
  return (
    <div className="flex items-center gap-4 px-4 py-2 hover:bg-surface-hover transition-colors border-b border-border/40 text-xs select-text">
      {/* Direction icon */}
      <div className="shrink-0" title={item.is_upload ? "Upload" : "Download"}>
        {item.is_upload ? (
          <ArrowUpCircle size={15} className="text-brand-400" />
        ) : (
          <ArrowDownCircle size={15} className="text-accent-cyan" />
        )}
      </div>

      {/* Path details */}
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="truncate text-text-primary font-semibold leading-tight">{item.file_name}</span>
        <span className="truncate text-[11px] text-text-muted mt-0.5 leading-tight">
          {item.local_path} &rarr; {item.remote_path}
        </span>
      </div>

      {/* Sync Badge */}
      <div className="w-48 shrink-0 flex flex-col gap-1 items-end">
        <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-500 font-semibold text-[11px] uppercase tracking-wider">
          Offline Pending
        </span>
      </div>

      {/* Speed & ETA */}
      <div className="w-24 shrink-0 flex flex-col items-end">
        <span className="font-semibold text-text-primary leading-tight text-amber-500">
          Sync Queue
        </span>
        <span className="text-[11px] text-text-muted mt-0.5 leading-tight">
          On Reconnect
        </span>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={() => onRemove(item.id)}
          title="Remove from offline queue"
          className="p-1 rounded hover:bg-accent-red/20 text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer flex items-center justify-center"
        >
          <X size={11} />
        </button>
      </div>
    </div>
  );
}

function TransferRow({ transfer }: { transfer: TransferProgress }) {
  const fileName = transfer.source_path.split(/[/\\]/).pop() || transfer.source_path;
  const percentage = transfer.total_bytes
    ? Math.min(100, Math.round((transfer.transferred_bytes / transfer.total_bytes) * 100))
    : 0;

  const pauseTransfer = useTransferStore((s) => s.pauseTransfer);
  const resumeTransfer = useTransferStore((s) => s.resumeTransfer);
  const cancelTransfer = useTransferStore((s) => s.cancelTransfer);

  const isTransferActive = transfer.status === 'inprogress' || transfer.status === 'queued' || transfer.status === 'paused';
  const report = useTransferStore((s) => s.reports[transfer.id]);
  const [showReport, setShowReport] = useState(false);

  return (
    <div className="flex items-center gap-4 px-4 py-2 hover:bg-surface-hover transition-colors border-b border-border/40 text-xs select-text">
      {/* Direction icon */}
      <div className="shrink-0" title={transfer.is_upload ? "Upload" : "Download"}>
        {transfer.is_upload ? (
          <ArrowUpCircle size={15} className="text-brand-400" />
        ) : (
          <ArrowDownCircle size={15} className="text-accent-cyan" />
        )}
      </div>

      {/* Path details */}
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="truncate text-text-primary font-semibold leading-tight">{fileName}</span>
        <span className="truncate text-[11px] text-text-muted mt-0.5 leading-tight">
          {transfer.source_path} &rarr; {transfer.dest_path}
        </span>
      </div>

      {/* Transfer size and progress bar */}
      <div className="w-48 shrink-0 flex flex-col gap-1.5 items-end">
        <div className="flex items-center gap-2 text-[11px] text-text-secondary font-medium">
          <span>{formatBytes(transfer.transferred_bytes)}</span>
          {transfer.total_bytes != null && transfer.total_bytes > 0 && (
            <>
              <span className="text-text-muted">/</span>
              <span>{formatBytes(transfer.total_bytes)}</span>
            </>
          )}
        </div>
        {(transfer.status === 'inprogress' || transfer.status === 'paused') && (
          <div className="w-full h-1 bg-surface-3 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                transfer.status === 'paused'
                  ? 'bg-text-muted'
                  : 'bg-[#00b857]'
              }`}
              style={{ width: `${percentage}%` }}
            />
          </div>
        )}
      </div>

      {/* Speed & ETA */}
      <div className="w-24 shrink-0 flex flex-col items-end">
        <span className="font-semibold text-text-primary leading-tight">
          {transfer.status === 'inprogress' ? formatSpeed(transfer.speed_bps) : transfer.status === 'paused' ? 'Paused' : '—'}
        </span>
        {transfer.status === 'inprogress' && transfer.eta_seconds !== null && (
          <span className="text-[11px] text-text-muted mt-0.5 leading-tight">
            ETA: {formatEta(transfer.eta_seconds)}
          </span>
        )}
      </div>

      {/* Action buttons (Pause/Resume, Cancel) */}
      {isTransferActive && (
        <div className="flex items-center gap-1 shrink-0">
          {transfer.status === 'paused' ? (
            <button
              onClick={() => resumeTransfer(transfer.id)}
              title="Resume transfer"
              className="p-1 rounded hover:bg-brand-600/20 text-brand-400 hover:text-brand-300 transition-colors border-none bg-transparent cursor-pointer flex items-center justify-center"
            >
              <Play size={11} fill="currentColor" />
            </button>
          ) : (
            <button
              onClick={() => pauseTransfer(transfer.id)}
              title="Pause transfer"
              className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer flex items-center justify-center"
            >
              <Pause size={11} fill="currentColor" />
            </button>
          )}
          <button
            onClick={() => cancelTransfer(transfer.id)}
            title="Cancel transfer"
            className="p-1 rounded hover:bg-accent-red/20 text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer flex items-center justify-center"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* Folder transfers: what was copied, skipped or failed */}
      {!isTransferActive && report && (
        <button
          type="button"
          onClick={() => setShowReport(true)}
          className="shrink-0 px-2 h-6 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-surface-hover bg-transparent cursor-pointer"
          title="Show what was copied, skipped and failed"
        >
          Report{report.failed.length ? ` (${report.failed.length} failed)` : ''}
        </button>
      )}
      {showReport && report &&
        createPortal(
          <TransferReportModal
            report={report}
            title={`${transfer.source_path} → ${transfer.dest_path}`}
            onClose={() => setShowReport(false)}
          />,
          document.body
        )}

      {/* Status indicator */}
      {!isTransferActive && (
        <div className="w-20 shrink-0 flex justify-end items-center gap-1.5">
          {transfer.status === 'completed' && (
            <>
              <span className="text-[11px] text-accent-green font-semibold">Completed</span>
              <CheckCircle2 size={14} className="text-accent-green shrink-0" />
            </>
          )}
          {(transfer.status === 'failed' || transfer.status === 'cancelled') && (
            <>
              <span className="text-[11px] text-accent-red font-semibold truncate max-w-[80px]" title={transfer.error || 'Failed'}>
                {transfer.status === 'cancelled' ? 'Cancelled' : 'Failed'}
              </span>
              <XCircle size={14} className="text-accent-red shrink-0" />
            </>
          )}
        </div>
      )}
    </div>
  );
}
