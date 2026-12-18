// Scheduled jobs: copy new and changed files between folders on a schedule.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  CalendarClock,
  Play,
  Pause,
  Trash2,
  Plus,
  Pencil,
  Square,
  X,
  ArrowRight,
  FolderOpen,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
  Info,
  RefreshCw,
} from 'lucide-react';
import * as api from '../../lib/tauri-api';
import type { SyncJob, SyncJobInput, SyncJobFinished, SyncConflictRecord } from '../../lib/tauri-api';
import { MovedToWorkflows, movedToWorkflows } from '../workflows/MovedToWorkflows';
import { useConnectionStore } from '../../stores/connectionStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import {
  DAY_SHORT,
  DEFAULT_SPEC,
  HOUR_INTERVALS,
  MINUTE_INTERVALS,
  describeSchedule,
  formatAgo,
  formatDuration,
  formatWhen,
  fromCron,
  toCron,
  type Frequency,
  type ScheduleSpec,
} from '../../lib/schedule';
import { formatBytes } from '../../lib/formatters';
import { FolderPicker } from '../layout/FolderPicker';
import { Select } from '../ui/Select';

const inputCls =
  'h-8 px-2.5 bg-surface-1 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
const btnCls =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer disabled:opacity-50';
const iconBtn =
  'p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-40';

export function SchedulerTab() {
  // Once jobs are workflows, the old ones are kept here (paused) for their
  // conflicts and in case one is needed again.
  const moved = movedToWorkflows();
  const confirm = useModalStore((s) => s.confirm);
  const toast = useToastStore((s) => s.addToast);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [running, setRunning] = useState<Record<string, string>>({});
  const [conflicts, setConflicts] = useState<SyncConflictRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SyncJob | 'new' | null>(null);
  const [reviewing, setReviewing] = useState<SyncJob | null>(null);
  const [, setTick] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const [list, run, conf] = await Promise.all([
        api.listSyncJobs(),
        api.runningSyncJobs().catch(() => ({})),
        api.getUnresolvedConflicts().catch(() => []),
      ]);
      setJobs(list);
      setRunning(run);
      setConflicts(conf);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Jobs start in the background on their schedule: keep the list current.
    const poll = setInterval(() => void refresh(), 5000);
    // Relative times ("in 5 min") move on.
    const clock = setInterval(() => setTick((t) => t + 1), 30000);
    let unlisten: (() => void) | undefined;
    listen<SyncJobFinished>('sync-job-finished', () => void refresh())
      .then((u) => (unlisten = u))
      .catch(() => {});
    return () => {
      clearInterval(poll);
      clearInterval(clock);
      unlisten?.();
    };
  }, [refresh]);

  const conflictsByJob = useMemo(() => {
    const m: Record<string, SyncConflictRecord[]> = {};
    for (const c of conflicts) (m[c.job_id] ||= []).push(c);
    return m;
  }, [conflicts]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok, 'success', 2500);
    } catch (e) {
      toast(String(e), 'error');
    }
    void refresh();
  };

  return (
    <div className="flex flex-col h-full overflow-hidden p-3 gap-3 text-left">
      {moved && <MovedToWorkflows what="Scheduled jobs" only="schedule" />}
      <div className="flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
            <CalendarClock size={14} className="text-brand-400" /> {moved ? 'Old scheduled jobs (paused)' : 'Scheduled jobs'}
          </div>
          <p className="text-[11px] text-text-muted truncate">
            Copy new and changed files between folders on a schedule, while FilePilot is running. A run missed while it
            was closed happens once at the next start.
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button type="button" onClick={() => void refresh()} className={iconBtn} title="Refresh" aria-label="Refresh">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="inline-flex items-center gap-1 h-7 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer"
          >
            <Plus size={13} /> New job
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-2 rounded-md bg-accent-red/10 border border-accent-red/30 text-xs text-accent-red">
          <AlertTriangle size={13} className="shrink-0 mt-0.5" /> {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-2 min-h-0">
        {loading && jobs.length === 0 ? (
          <div className="flex items-center justify-center py-10 text-xs text-text-muted">
            <Loader2 size={14} className="animate-spin mr-1.5" /> Loading…
          </div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center gap-2">
            <CalendarClock size={28} className="text-text-muted opacity-40" />
            <p className="text-xs text-text-primary font-medium">No scheduled jobs yet</p>
            <p className="text-[11px] text-text-muted max-w-sm">
              For example, back up a folder on this computer to your server every night, or copy new files from one
              server to another every hour.
            </p>
            <button type="button" onClick={() => setEditing('new')} className={btnCls}>
              <Plus size={12} /> Create a job
            </button>
          </div>
        ) : (
          jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              running={!!running[job.id]}
              conflicts={conflictsByJob[job.id]?.length ?? 0}
              onRun={() => act(() => api.runSyncJobNow(job.id), `Started “${job.name}”. Follow it under Transfers.`)}
              onCancel={() => act(() => api.cancelSyncJob(job.id))}
              onToggle={() => act(() => api.toggleSyncJob(job.id, job.enabled === 0))}
              onEdit={() => setEditing(job)}
              onReview={() => setReviewing(job)}
              onDelete={async () => {
                if (!(await confirm('Delete job', `Delete the job “${job.name}”? Files already copied are not touched.`))) return;
                void act(() => api.deleteSyncJob(job.id), 'Job deleted.');
              }}
            />
          ))
        )}
      </div>

      {editing && (
        <JobEditor
          job={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {reviewing && (
        <ConflictReview
          job={reviewing}
          conflicts={conflictsByJob[reviewing.id] ?? []}
          onClose={() => setReviewing(null)}
          onChanged={() => void refresh()}
        />
      )}
    </div>
  );
}

function useEndpointName() {
  const profiles = useConnectionStore((s) => s.profiles);
  return (profileId?: string | null) => {
    if (!profileId) return { name: 'This computer', missing: false };
    const p = profiles.find((x) => x.id === profileId);
    return p ? { name: p.name, missing: false } : { name: 'Deleted connection', missing: true };
  };
}

function JobCard({
  job,
  running,
  conflicts,
  onRun,
  onCancel,
  onToggle,
  onEdit,
  onReview,
  onDelete,
}: {
  job: SyncJob;
  running: boolean;
  conflicts: number;
  onRun: () => void;
  onCancel: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onReview: () => void;
  onDelete: () => void;
}) {
  const endpoint = useEndpointName();
  const src = endpoint(job.source_profile);
  const dst = endpoint(job.dest_profile);
  const enabled = job.enabled === 1;
  const [next, setNext] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      setNext(null);
      return;
    }
    api
      .previewSchedule(job.schedule, 1)
      .then((r) => !cancelled && setNext(r[0] ?? null))
      .catch(() => !cancelled && setNext(null));
    return () => {
      cancelled = true;
    };
  }, [job.schedule, enabled, job.last_run]);

  const status = job.last_status;
  const StatusIcon = status === 'success' ? CheckCircle2 : status === 'cancelled' ? Square : status ? XCircle : Clock;
  const statusTone =
    status === 'success' ? 'text-accent-green' : status === 'partial' ? 'text-accent-amber' : status === 'failed' ? 'text-accent-red' : 'text-text-muted';

  return (
    <div className={`rounded-lg border border-border bg-surface-2 px-3 py-2.5 ${enabled ? '' : 'opacity-70'}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-text-primary truncate">{job.name}</span>
            {running ? (
              <span className="inline-flex items-center gap-1 px-1.5 rounded-full bg-brand-500/15 text-brand-400 text-[11px] font-medium">
                <Loader2 size={10} className="animate-spin" /> Running
              </span>
            ) : !enabled ? (
              <span className="px-1.5 rounded-full bg-surface-3 text-text-muted text-[11px] font-medium">Paused</span>
            ) : null}
            <span className="text-[11px] text-text-secondary">{describeSchedule(job.schedule)}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-text-secondary min-w-0">
            <span className={`shrink-0 font-medium ${src.missing ? 'text-accent-red' : 'text-text-primary'}`}>{src.name}</span>
            <span className="font-mono truncate" title={job.source_path}>
              {job.source_path}
            </span>
            <ArrowRight size={11} className="shrink-0 text-text-muted" />
            <span className={`shrink-0 font-medium ${dst.missing ? 'text-accent-red' : 'text-text-primary'}`}>{dst.name}</span>
            <span className="font-mono truncate" title={job.dest_path}>
              {job.dest_path}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-text-muted flex-wrap">
            <span className={`inline-flex items-center gap-1 min-w-0 ${statusTone}`} title={job.last_message ?? undefined}>
              <StatusIcon size={11} className="shrink-0" />
              {job.last_run ? (
                <span className="truncate max-w-[480px]">
                  {formatAgo(job.last_run)}
                  {job.last_message ? ` · ${job.last_message}` : ''}
                  {job.last_duration_ms ? ` · ${formatDuration(job.last_duration_ms)}` : ''}
                </span>
              ) : (
                <span>Not run yet</span>
              )}
            </span>
            {enabled && next && !running && <span>Next: {formatWhen(next)}</span>}
            {conflicts > 0 && (
              <button
                type="button"
                onClick={onReview}
                className="inline-flex items-center gap-1 text-accent-amber hover:underline bg-transparent border-none cursor-pointer p-0 text-[11px]"
              >
                <AlertTriangle size={11} /> {conflicts} conflict{conflicts !== 1 ? 's' : ''} — review
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {running ? (
            <button type="button" onClick={onCancel} className={`${iconBtn} hover:text-accent-red`} title="Stop this run" aria-label="Stop this run">
              <Square size={13} />
            </button>
          ) : (
            <button type="button" onClick={onRun} className={`${iconBtn} hover:text-accent-green`} title="Run now" aria-label="Run now">
              <Play size={13} />
            </button>
          )}
          <button type="button" onClick={onEdit} className={iconBtn} title="Edit" aria-label="Edit">
            <Pencil size={13} />
          </button>
          <button
            type="button"
            onClick={onToggle}
            className={iconBtn}
            title={enabled ? 'Pause the schedule' : 'Resume the schedule'}
            aria-label={enabled ? 'Pause the schedule' : 'Resume the schedule'}
          >
            {enabled ? <Pause size={13} /> : <CalendarClock size={13} />}
          </button>
          <button type="button" onClick={onDelete} className={`${iconBtn} hover:text-accent-red`} title="Delete" aria-label="Delete">
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Editor ───────────────────────────────────────────────────────────────

function JobEditor({ job, onClose, onSaved }: { job: SyncJob | null; onClose: () => void; onSaved: () => void }) {
  const profiles = useConnectionStore((s) => s.profiles);
  const initialOptions = job ? api.jobOptions(job) : api.DEFAULT_JOB_OPTIONS;
  const [name, setName] = useState(job?.name ?? '');
  const [srcProfile, setSrcProfile] = useState<string>(job?.source_profile ?? '');
  const [srcPath, setSrcPath] = useState(job?.source_path ?? '');
  const [dstProfile, setDstProfile] = useState<string>(job?.dest_profile ?? (job ? '' : profiles[0]?.id ?? ''));
  const [dstPath, setDstPath] = useState(job?.dest_path ?? '');
  const [spec, setSpec] = useState<ScheduleSpec>(job ? fromCron(job.schedule) : DEFAULT_SPEC);
  const [skipUnchanged, setSkipUnchanged] = useState(initialOptions.skip_unchanged);
  const [concurrency, setConcurrency] = useState(initialOptions.concurrency);
  const [exclude, setExclude] = useState(initialOptions.exclude.join(', '));
  const [nextRuns, setNextRuns] = useState<string[]>([]);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [picker, setPicker] = useState<{ side: 'src' | 'dst'; connectionId: string | null } | null>(null);
  const [connecting, setConnecting] = useState<'src' | 'dst' | null>(null);
  const opened = useRef<Set<string>>(new Set());

  const cron = toCron(spec);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      api
        .previewSchedule(cron, 3)
        .then((r) => {
          if (cancelled) return;
          setNextRuns(r);
          setScheduleError(null);
        })
        .catch((e) => {
          if (cancelled) return;
          setNextRuns([]);
          setScheduleError(String(e));
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [cron]);

  const close = () => {
    for (const id of opened.current) useConnectionStore.getState().disconnect(id).catch(() => {});
    onClose();
  };

  const browse = async (side: 'src' | 'dst') => {
    const profileId = side === 'src' ? srcProfile : dstProfile;
    if (!profileId) return setPicker({ side, connectionId: null });
    const profile = profiles.find((p) => p.id === profileId);
    if (!profile) return setError('That connection no longer exists.');
    setConnecting(side);
    setError(null);
    try {
      const { connectionId, opened: isNew } = await useConnectionStore.getState().connectInBackground(profile);
      if (isNew) opened.current.add(connectionId);
      setPicker({ side, connectionId });
    } catch (e) {
      setError(`Could not connect to ${profile.name}: ${e}`);
    } finally {
      setConnecting(null);
    }
  };

  const save = async () => {
    setError(null);
    if (scheduleError) return setError(scheduleError);
    const input: SyncJobInput = {
      name: name.trim() || `${srcPath.split(/[/\\]/).filter(Boolean).pop() || 'Folder'} backup`,
      source_profile: srcProfile || null,
      source_path: srcPath.trim(),
      dest_profile: dstProfile || null,
      dest_path: dstPath.trim(),
      schedule: cron,
      options: {
        skip_unchanged: skipUnchanged,
        concurrency,
        exclude: exclude
          .split(/[,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      },
    };
    setSaving(true);
    try {
      if (job) await api.updateSyncJob(job.id, input);
      else await api.createSyncJob(input);
      for (const id of opened.current) useConnectionStore.getState().disconnect(id).catch(() => {});
      onSaved();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const endpointRow = (side: 'src' | 'dst') => {
    const profile = side === 'src' ? srcProfile : dstProfile;
    const setProfile = side === 'src' ? setSrcProfile : setDstProfile;
    const path = side === 'src' ? srcPath : dstPath;
    const setPath = side === 'src' ? setSrcPath : setDstPath;
    return (
      <div className="flex gap-2">
        <div className="w-44 shrink-0">
          <Select
            value={profile}
            onChange={(v) => {
              setProfile(v);
              setPath('');
            }}
            aria-label={side === 'src' ? 'Copy from' : 'Copy to'}
            options={[
              { value: '', label: 'This computer' },
              ...profiles.map((p) => ({ value: p.id, label: p.name, group: 'Saved connections' })),
              ...(profile && !profiles.some((p) => p.id === profile) ? [{ value: profile, label: 'Deleted connection' }] : []),
            ]}
          />
        </div>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={profile ? '/path/on/server' : 'C:\\Users\\me\\Documents'}
          aria-label={side === 'src' ? 'Source folder' : 'Destination folder'}
          className={`${inputCls} flex-1 min-w-0 font-mono`}
        />
        <button type="button" onClick={() => browse(side)} disabled={connecting !== null} className={`${btnCls} h-8`}>
          {connecting === side ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />} Browse
        </button>
      </div>
    );
  };

  const setFrequency = (frequency: Frequency) =>
    setSpec((s) => ({
      ...s,
      frequency,
      every: frequency === 'minutes' ? 15 : frequency === 'hourly' ? 1 : s.every,
      cron: frequency === 'custom' ? toCron(s) : s.cron,
    }));

  const numberSelect = (value: number, onChange: (n: number) => void, options: number[], label: (n: number) => string, aria: string) => (
    <Select value={value} onChange={onChange} size="sm" fullWidth={false} aria-label={aria} options={options.map((n) => ({ value: n, label: label(n) }))} />
  );
  const range = (n: number, start = 0) => Array.from({ length: n }, (_, i) => i + start);
  const two = (n: number) => String(n).padStart(2, '0');
  const timeInputs = (
    <span className="inline-flex items-center gap-1">
      at
      {numberSelect(spec.hour, (hour) => setSpec((s) => ({ ...s, hour })), range(24), two, 'Hour')}
      :
      {numberSelect(spec.minute, (minute) => setSpec((s) => ({ ...s, minute })), range(60), two, 'Minute')}
    </span>
  );

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={close} />
      <div className="relative w-full max-w-2xl max-h-[90vh] flex flex-col rounded-xl border border-border bg-surface-1 shadow-2xl text-left">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <h3 className="text-sm font-semibold text-text-primary">{job ? 'Edit job' : 'New scheduled job'}</h3>
          <button type="button" onClick={close} aria-label="Close" className={iconBtn}>
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <label className="block space-y-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nightly website backup" className={`${inputCls} w-full`} />
          </label>

          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Copy from</span>
            {endpointRow('src')}
          </div>
          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Copy to</span>
            {endpointRow('dst')}
            <p className="text-[11px] text-text-muted">
              The contents of the source folder go into this folder. Files are never deleted from the destination; a file
              it already has is overwritten only when the source copy changed (the old copy is kept in FilePilot’s backups).
            </p>
          </div>

          <div className="space-y-2 pt-3 border-t border-border">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">When</span>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['minutes', 'Every few minutes'],
                  ['hourly', 'Hourly'],
                  ['daily', 'Daily'],
                  ['weekly', 'Weekly'],
                  ['monthly', 'Monthly'],
                  ['custom', 'Custom (cron)'],
                ] as [Frequency, string][]
              ).map(([f, label]) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFrequency(f)}
                  className={`h-7 px-2.5 rounded-md text-xs border cursor-pointer ${
                    spec.frequency === f
                      ? 'bg-brand-500/15 border-brand-500 text-brand-400 font-semibold'
                      : 'bg-surface-1 border-border text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-wrap text-xs text-text-secondary">
              {spec.frequency === 'minutes' && (
                <>
                  Every
                  {numberSelect(spec.every, (every) => setSpec((s) => ({ ...s, every })), MINUTE_INTERVALS, (n) => String(n), 'Minutes')}
                  minutes
                </>
              )}
              {spec.frequency === 'hourly' && (
                <>
                  Every
                  {numberSelect(spec.every, (every) => setSpec((s) => ({ ...s, every })), HOUR_INTERVALS, (n) => String(n), 'Hours')}
                  hour(s) at minute
                  {numberSelect(spec.minute, (minute) => setSpec((s) => ({ ...s, minute })), range(60), two, 'Minute')}
                </>
              )}
              {spec.frequency === 'daily' && <>Every day {timeInputs}</>}
              {spec.frequency === 'weekly' && (
                <>
                  <span className="inline-flex gap-1">
                    {DAY_SHORT.map((d, i) => {
                      const on = spec.days.includes(i);
                      return (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setSpec((s) => ({ ...s, days: on ? s.days.filter((x) => x !== i) : [...s.days, i] }))
                          }
                          className={`h-7 w-10 rounded-md text-xs border cursor-pointer ${
                            on ? 'bg-brand-500 border-brand-500 text-white font-semibold' : 'bg-surface-1 border-border text-text-secondary'
                          }`}
                        >
                          {d}
                        </button>
                      );
                    })}
                  </span>
                  {timeInputs}
                </>
              )}
              {spec.frequency === 'monthly' && (
                <>
                  On day
                  {numberSelect(spec.dayOfMonth, (dayOfMonth) => setSpec((s) => ({ ...s, dayOfMonth })), range(31, 1), String, 'Day of month')}
                  {timeInputs}
                </>
              )}
              {spec.frequency === 'custom' && (
                <span className="flex items-center gap-2 w-full">
                  <input
                    value={spec.cron}
                    onChange={(e) => setSpec((s) => ({ ...s, cron: e.target.value }))}
                    placeholder="0 2 * * 1-5"
                    aria-label="Cron expression"
                    className={`${inputCls} w-48 font-mono`}
                  />
                  <span className="text-[11px] text-text-muted">minute hour day-of-month month day-of-week (0 = Sunday)</span>
                </span>
              )}
            </div>
            {scheduleError ? (
              <p className="text-[11px] text-accent-red">{scheduleError}</p>
            ) : nextRuns.length > 0 ? (
              <p className="text-[11px] text-text-muted">
                {describeSchedule(cron)} · next runs: {nextRuns.map((r) => formatWhen(r)).join(', ')}
              </p>
            ) : null}
          </div>

          <div className="space-y-2 pt-3 border-t border-border">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Options</span>
            <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
              <input type="checkbox" checked={skipUnchanged} onChange={(e) => setSkipUnchanged(e.target.checked)} className="accent-[#00b857] mt-0.5" />
              <span>
                Only copy new and changed files
                <span className="block text-[11px] text-text-muted">Files the destination already has (same size, not older) are left alone.</span>
              </span>
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-text-primary">Leave out</span>
              <input
                value={exclude}
                onChange={(e) => setExclude(e.target.value)}
                placeholder="node_modules, .git, *.tmp, ~$*"
                className={`${inputCls} w-full font-mono`}
              />
              <span className="block text-[11px] text-text-muted">
                Names or patterns, separated by commas. <code>*.log</code> matches any .log file; <code>/build</code> only the
                build folder at the top.
              </span>
            </label>
            <label className="flex items-center gap-2 text-xs text-text-primary">
              Files at once
              <Select
                value={concurrency}
                onChange={setConcurrency}
                size="sm"
                fullWidth={false}
                aria-label="Files at once"
                options={[1, 2, 4, 8].map((n) => ({ value: n, label: String(n) }))}
              />
            </label>
          </div>

          {error && (
            <div className="flex gap-1.5 text-xs text-accent-red">
              <Info size={13} className="shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
          <button type="button" onClick={close} className={`${btnCls} h-8 px-3`}>
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            {job ? 'Save changes' : 'Create job'}
          </button>
        </div>
      </div>

      {picker && (
        <FolderPicker
          connectionId={picker.connectionId}
          initialPath={picker.side === 'src' ? srcPath : dstPath}
          title={picker.side === 'src' ? 'Choose the folder to copy' : 'Choose the destination folder'}
          onPick={(p) => {
            if (picker.side === 'src') setSrcPath(p);
            else setDstPath(p);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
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
