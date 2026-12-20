import React, { useEffect, useRef } from 'react';
import { useLogStore, LogEntry } from '../../stores/logStore';

const levelClass = (level: LogEntry['level']) => {
  switch (level) {
    // Readable on both themes: a deep tint on light, a bright one on dark.
    case 'status':
      return 'text-cyan-700 bg-cyan-500/10 border-cyan-600/20 dark:text-cyan-300 dark:border-cyan-400/20';
    case 'command':
      return 'text-emerald-700 bg-emerald-500/10 border-emerald-600/20 dark:text-emerald-300 dark:border-emerald-400/20';
    case 'response':
      return 'text-text-secondary bg-surface-2 border-border';
    case 'error':
      return 'text-red-700 bg-red-500/10 border-red-600/20 dark:text-red-300 dark:border-red-400/20';
    default:
      return 'text-text-muted bg-surface-2 border-border';
  }
};

const levelPrefix = (level: LogEntry['level']) => {
  switch (level) {
    case 'status':
      return 'STATUS';
    case 'command':
      return 'COMMAND';
    case 'response':
      return 'RESPONSE';
    case 'error':
      return 'ERROR';
    default:
      return 'LOG';
  }
};

/** One message; drawn once (rows are keyed by their number, so new messages leave the others alone). */
const LogRow = React.memo(function LogRow({ log }: { log: LogEntry }) {
  return (
    <div className="flex items-baseline gap-3 leading-relaxed text-[11px]">
      <span className="text-text-muted select-none text-[11px] shrink-0 font-mono tabular-nums">
        {new Date(log.timestamp).toLocaleTimeString()}
      </span>
      {/* A square-cornered box, one width for every label, so the messages line up */}
      <span className={`w-[78px] text-center text-[11px] font-extrabold tracking-wider px-1.5 py-0.5 rounded-[3px] border ${levelClass(log.level)} shrink-0`}>
        {levelPrefix(log.level)}
      </span>
      <span className={`whitespace-pre-wrap font-mono flex-1 min-w-0 break-words ${log.level === 'error' ? 'text-accent-red' : 'text-text-primary'}`}>{log.message}</span>
    </div>
  );
});

export const MessageLogPanel: React.FC = () => {
  const logs = useLogStore((s) => s.logs);
  const clearLogs = useLogStore((s) => s.clearLogs);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs]);

  return (
    <div className="flex flex-col h-full bg-surface-0 text-xs font-mono overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-surface-0 border-b border-border shrink-0 select-none">
        <span className="text-[11px] font-bold text-text-muted uppercase tracking-widest">System Message Log</span>
        <button
          onClick={clearLogs}
          className="text-text-muted hover:text-text-primary transition-colors text-[11px] uppercase font-bold tracking-wider cursor-pointer border-none bg-transparent"
        >
          Clear Log
        </button>
      </div>

      {/* Console scroll area: edge-to-edge */}
      <div className="flex-1 px-4 py-3 overflow-y-auto space-y-1.5 scrollbar-thin select-text text-left">
        {logs.length === 0 ? (
          <div className="text-text-muted italic select-none text-[11px]">No active log messages. Connect to a server to see commands.</div>
        ) : (
          logs.map((log, index) => <LogRow key={log.seq ?? `i${index}`} log={log} />)
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
