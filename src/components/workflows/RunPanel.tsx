import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Ban, Loader2, MinusCircle, ChevronRight, Trash2 } from 'lucide-react';
import type { RunStatus, StepResult, StepStatus, WorkflowRun } from '../../lib/workflows/types';
import { formatAgo, formatDuration } from '../../lib/schedule';
import { getUnresolvedConflicts, type SyncConflictRecord } from '../../lib/tauri-api';
import { ConflictReview } from './ConflictReview';

/** "3 conflicts — review" under a Sync folders step, while it has unresolved ones. */
function SyncConflicts({ sync, name }: { sync: NonNullable<StepResult['sync']>; name: string }) {
  const [conflicts, setConflicts] = useState<SyncConflictRecord[]>([]);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    getUnresolvedConflicts()
      .then((all) => setConflicts(all.filter((c) => c.job_id === sync.jobId)))
      .catch(() => setConflicts([]));
  }, [sync.jobId]);
  useEffect(load, [load]);
  if (conflicts.length === 0) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="ml-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-accent-amber bg-transparent border-none cursor-pointer p-0 hover:underline"
      >
        <AlertTriangle size={11} aria-hidden /> {conflicts.length} conflict{conflicts.length === 1 ? '' : 's'} — review
      </button>
      {open && (
        <ConflictReview
          job={{ name, source_profile: sync.sourceProfile, dest_profile: sync.destProfile }}
          conflicts={conflicts}
          onClose={() => setOpen(false)}
          onChanged={load}
        />
      )}
    </>
  );
}

const RUN_LOOK: Record<RunStatus, { icon: typeof CheckCircle2; cls: string; label: string }> = {
  running: { icon: Loader2, cls: 'text-brand-500', label: 'Running' },
  success: { icon: CheckCircle2, cls: 'text-accent-green', label: 'Finished' },
  problems: { icon: AlertTriangle, cls: 'text-amber-500', label: 'Finished with problems' },
  failed: { icon: XCircle, cls: 'text-accent-red', label: 'Failed' },
  stopped: { icon: Ban, cls: 'text-text-muted', label: 'Stopped' },
};

const STEP_LOOK: Record<StepStatus, { icon: typeof CheckCircle2; cls: string }> = {
  ok: { icon: CheckCircle2, cls: 'text-accent-green' },
  problems: { icon: AlertTriangle, cls: 'text-amber-500' },
  failed: { icon: XCircle, cls: 'text-accent-red' },
  stopped: { icon: Ban, cls: 'text-text-muted' },
  skipped: { icon: MinusCircle, cls: 'text-text-muted' },
};

export function RunStatusIcon({ status, size = 14 }: { status: RunStatus; size?: number }) {
  const look = RUN_LOOK[status];
  const Icon = look.icon;
  return <Icon size={size} className={`shrink-0 ${look.cls} ${status === 'running' ? 'animate-spin' : ''}`} aria-label={look.label} />;
}

function ResultRow({ r, depth, name }: { r: StepResult; depth: number; name: string }) {
  const [open, setOpen] = useState(r.status === 'failed' || r.status === 'problems');
  const look = STEP_LOOK[r.status];
  const Icon = look.icon;
  const more = (r.items?.length ?? 0) > 0 || (r.children?.length ?? 0) > 0;
  return (
    <li>
      <div className="flex items-start gap-2 py-1" style={{ paddingLeft: depth * 16 }}>
        {more ? (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-label={open ? 'Hide details' : 'Show details'}
            className="w-4 h-4 mt-0.5 flex items-center justify-center text-text-muted border-none bg-transparent cursor-pointer p-0"
          >
            <ChevronRight size={12} className={`transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
          </button>
        ) : (
          <span className="w-4" aria-hidden />
        )}
        <Icon size={13} className={`shrink-0 mt-0.5 ${look.cls}`} aria-label={r.status} />
        <div className="min-w-0 flex-1">
          <span className="text-xs text-text-primary break-words">{r.title}</span>
          {r.message && <span className={`text-[11px] ml-1.5 break-words ${r.status === 'failed' ? 'text-accent-red' : 'text-text-muted'}`}>— {r.message}</span>}
          {r.sync && <SyncConflicts sync={r.sync} name={name} />}
        </div>
        <span className="text-[10px] text-text-muted shrink-0 tabular-nums">{r.ms >= 1000 ? formatDuration(r.ms) : `${r.ms} ms`}</span>
      </div>
      {open && more && (
        <ul className="list-none p-0 m-0">
          {r.children?.map((c) => <ResultRow key={c.stepId + c.startedAt} r={c} depth={depth + 1} name={name} />)}
          {r.items?.map((it, i) => {
            const L = STEP_LOOK[it.status];
            const I = L.icon;
            return (
              <li key={i} className="flex items-center gap-2 py-0.5" style={{ paddingLeft: (depth + 1) * 16 + 16 }}>
                <I size={12} className={`shrink-0 ${L.cls}`} aria-label={it.status} />
                <span className="text-[11px] text-text-secondary truncate">{it.label}</span>
                {it.message && <span className="text-[11px] text-text-muted truncate">— {it.message}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

type Tab = 'steps' | 'log' | 'history';

export function RunPanel({
  live,
  runs,
  onClearHistory,
}: {
  live: WorkflowRun | undefined;
  runs: WorkflowRun[];
  onClearHistory: () => void;
}) {
  const [tab, setTab] = useState<Tab>('steps');
  const [picked, setPicked] = useState<string | null>(null);
  const shown = live ?? runs.find((r) => r.id === picked) ?? runs[0];
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (live) setPicked(null);
  }, [live]);
  useEffect(() => {
    if (tab === 'log' && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [tab, shown?.log.length]);

  const tabs: [Tab, string][] = [
    ['steps', 'Steps'],
    ['log', 'Log'],
    ['history', `History${runs.length ? ` (${runs.length})` : ''}`],
  ];

  return (
    <section aria-label="Runs" className="h-full flex flex-col min-h-0 bg-surface-1">
      <div className="flex items-center gap-3 px-4 h-10 border-b border-border shrink-0">
        {shown ? (
          <div className="flex items-center gap-2 min-w-0 flex-1" role="status" aria-live="polite">
            <RunStatusIcon status={shown.status} />
            <span className="text-xs font-semibold text-text-primary truncate">
              {shown.testRun && <span className="text-text-muted font-normal">Test run · </span>}
              {shown.message}
            </span>
            <span className="text-[11px] text-text-muted shrink-0 hidden md:inline">
              {shown.trigger} · {formatAgo(shown.startedAt)}
              {shown.finishedAt && ` · ${formatDuration(new Date(shown.finishedAt).getTime() - new Date(shown.startedAt).getTime())}`}
            </span>
          </div>
        ) : (
          <span className="text-xs text-text-muted flex-1">Not run yet. Try a test run: it shows what would happen without changing anything.</span>
        )}
        <div role="tablist" aria-label="Run details" className="flex gap-0.5 shrink-0">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-7 px-2.5 rounded-md text-[11px] font-semibold border-none cursor-pointer ${tab === id ? 'bg-surface-hover text-text-primary' : 'bg-transparent text-text-muted hover:text-text-primary'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel">
        {tab === 'steps' &&
          (shown ? (
            <ul className="list-none m-0 px-3 py-2">
              {shown.steps.map((r) => (
                <ResultRow key={r.stepId + r.startedAt} r={r} depth={0} name={shown.workflowName} />
              ))}
            </ul>
          ) : null)}
        {tab === 'log' && (
          <pre ref={logRef} className="m-0 p-3 text-[11px] leading-relaxed font-mono text-text-secondary whitespace-pre-wrap break-words h-full overflow-y-auto">
            {shown?.log.join('\n') || 'Nothing logged yet.'}
          </pre>
        )}
        {tab === 'history' && (
          <div className="py-1">
            {runs.length === 0 ? (
              <p className="px-4 py-3 text-xs text-text-muted">No runs yet.</p>
            ) : (
              <>
                <ul className="list-none m-0 p-0">
                  {runs.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setPicked(r.id);
                          setTab('steps');
                        }}
                        className={`w-full flex items-center gap-2 px-4 py-1.5 text-left border-none cursor-pointer ${shown?.id === r.id ? 'bg-surface-hover' : 'bg-transparent hover:bg-surface-hover'}`}
                      >
                        <RunStatusIcon status={r.status} size={13} />
                        <span className="text-xs text-text-primary truncate flex-1">
                          {r.testRun && <span className="text-text-muted">Test · </span>}
                          {r.message}
                        </span>
                        <span className="text-[11px] text-text-muted shrink-0">{r.trigger}</span>
                        <span className="text-[11px] text-text-muted shrink-0 w-20 text-right">{formatAgo(r.startedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" onClick={onClearHistory} className="mx-4 my-2 h-7 px-2.5 rounded-md text-[11px] text-text-muted hover:text-accent-red flex items-center gap-1 border-none bg-transparent cursor-pointer">
                  <Trash2 size={12} aria-hidden /> Clear history
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
