import React, { useEffect, useRef } from 'react';
import { useLogStore, LogEntry } from '../../stores/logStore';

export const MessageLogPanel: React.FC = () => {
  const { logs, clearLogs } = useLogStore();
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs]);

  const getLevelClass = (level: LogEntry['level']) => {
    switch (level) {
      case 'status':
        return 'text-cyan-400 border-cyan-500/20 bg-cyan-950/30';
      case 'command':
        return 'text-emerald-400 border-emerald-500/20 bg-emerald-950/30';
      case 'response':
        return 'text-text-secondary border-border bg-surface-2';
      case 'error':
        return 'text-red-400 border-red-500/20 bg-red-950/30';
      default:
        return 'text-slate-400 border-border bg-surface-0';
    }
  };

  const getLevelPrefix = (level: LogEntry['level']) => {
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

  return (
    <div className="flex flex-col h-full bg-surface-0 text-xs font-mono overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-surface-0 border-b border-border shrink-0 select-none">
        <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">System Message Log</span>
        <button
          onClick={clearLogs}
          className="text-slate-500 hover:text-white transition-colors text-[11px] uppercase font-bold tracking-wider cursor-pointer border-none bg-transparent"
        >
          Clear Log
        </button>
      </div>

      {/* Console scroll area: edge-to-edge */}
      <div className="flex-1 p-4 overflow-y-auto space-y-2 scrollbar-thin select-text text-left">
        {logs.length === 0 ? (
          <div className="text-slate-500 italic select-none text-[11px]">No active log messages. Connect to a server to see commands.</div>
        ) : (
          logs.map((log, index) => (
            <div key={index} className="flex items-center gap-3.5 leading-relaxed text-[11px]">
              <span className="text-slate-400 select-none font-bold text-[11px] shrink-0 font-mono">
                [{new Date(log.timestamp).toLocaleTimeString()}]
              </span>
              <span className={`text-[11px] font-extrabold tracking-wider px-1.5 py-0.5 rounded border ${getLevelClass(log.level)} shrink-0`}>
                {getLevelPrefix(log.level)}
              </span>
              <span className="text-text-primary whitespace-pre-wrap font-mono flex-1">{log.message}</span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
