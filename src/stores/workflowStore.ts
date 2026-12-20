/**
 * Workflows: the saved ones, their run history, the runs going on now, and
 * what starts them (by hand, a schedule, an event). The engine is in
 * lib/workflows/engine.ts.
 */
import { create } from 'zustand';
import { saveDurable } from '../lib/durableStorage';
import { runWorkflow, makeNames, type SeenStore } from '../lib/workflows/engine';
import { parseCron, minuteOf, lastDueBetween } from '../lib/workflows/cron';
import { triggerMatches, describeTrigger, describeEvent } from '../lib/workflows/triggers';
import type { Workflow, WorkflowRun } from '../lib/workflows/types';
import type { AutomationContext } from '../lib/macroSandbox';
import { useAlertStore } from './alertStore';
import { useModalStore } from './modalStore';
import { notifyDesktop } from '../lib/notifications';
import * as api from '../lib/tauri-api';
import { resolveConnection } from '../lib/macroSandbox';
import { itemVars } from '../lib/workflows/tokens';
import {
  checkEveryMs,
  checkFolder,
  markStarted,
  putBack,
  watchSignature,
  LOCAL_CHECK_MS,
  type FolderTrigger,
  type Listed,
  type WatchMemory,
  type WatchPending,
} from '../lib/workflows/folderWatch';
import { useConnectionStore } from './connectionStore';

const WORKFLOWS_KEY = 'filepilot_workflows';
const RUNS_KEY = 'filepilot_workflow_runs';
const SEEN_KEY = 'filepilot_workflow_seen';
const SCHEDULE_KEY = 'filepilot_workflow_schedule';
const FOLDERS_KEY = 'filepilot_workflow_folders';

/** Runs kept per workflow, and log lines kept per run. */
const KEEP_RUNS = 30;
const KEEP_LOG = 300;
/** Files remembered per "For each … only new ones" step. */
const KEEP_SEEN = 5000;

export interface RunRequest {
  testRun?: boolean;
  inputs?: Record<string, string>;
  event?: AutomationContext | null;
  triggerLabel?: string;
  /** A person started it (questions may be asked). */
  interactive?: boolean;
  /** The run's id, when the caller needs it before the run ends. */
  runId?: string;
}

interface WorkflowState {
  workflows: Workflow[];
  /** Past runs by workflow id, newest first. */
  runs: Record<string, WorkflowRun[]>;
  /** Runs going on now, by workflow id. */
  live: Record<string, WorkflowRun>;
  load: () => void;
  save: (wf: Workflow) => void;
  /** Add workflows (e.g. moved from macros); returns them. */
  addMany: (list: Workflow[]) => void;
  remove: (id: string) => void;
  duplicate: (id: string) => Workflow | null;
  setEnabled: (id: string, enabled: boolean) => void;
  run: (id: string, request?: RunRequest) => Promise<WorkflowRun>;
  stop: (id: string) => void;
  clearRuns: (id: string) => void;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const controllers = new Map<string, AbortController>();

// Files done by "For each … only new ones", kept between runs.
const seenStore: SeenStore = {
  has(stepId, key) {
    return (read<Record<string, string[]>>(SEEN_KEY, {})[stepId] ?? []).includes(key);
  },
  add(stepId, keys) {
    if (keys.length === 0) return;
    const all = read<Record<string, string[]>>(SEEN_KEY, {});
    const list = [...(all[stepId] ?? []), ...keys];
    all[stepId] = list.slice(Math.max(0, list.length - KEEP_SEEN));
    saveDurable(SEEN_KEY, JSON.stringify(all));
  },
};

const persistWorkflows = (list: Workflow[]) => saveDurable(WORKFLOWS_KEY, JSON.stringify(list));
const persistRuns = (runs: Record<string, WorkflowRun[]>) => saveDurable(RUNS_KEY, JSON.stringify(runs));

const newId = () => `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const useWorkflowStore = create<WorkflowState>((set, get) => ({
  workflows: [],
  runs: {},
  live: {},

  load: () => {
    set({ workflows: read<Workflow[]>(WORKFLOWS_KEY, []), runs: read<Record<string, WorkflowRun[]>>(RUNS_KEY, {}) });
  },

  save: (wf) => {
    const updated = { ...wf, updatedAt: new Date().toISOString() };
    const list = get().workflows.some((w) => w.id === wf.id)
      ? get().workflows.map((w) => (w.id === wf.id ? updated : w))
      : [...get().workflows, updated];
    set({ workflows: list });
    persistWorkflows(list);
  },

  addMany: (more) => {
    const list = [...get().workflows, ...more];
    set({ workflows: list });
    persistWorkflows(list);
  },

  remove: (id) => {
    get().stop(id);
    const list = get().workflows.filter((w) => w.id !== id);
    const runs = { ...get().runs };
    delete runs[id];
    set({ workflows: list, runs });
    persistWorkflows(list);
    persistRuns(runs);
  },

  duplicate: (id) => {
    const wf = get().workflows.find((w) => w.id === id);
    if (!wf) return null;
    const now = new Date().toISOString();
    const copy: Workflow = {
      ...structuredClone(wf),
      id: newId(),
      name: `${wf.name} (copy)`,
      enabled: false,
      migratedFrom: undefined,
      createdAt: now,
      updatedAt: now,
    };
    get().save(copy);
    return copy;
  },

  setEnabled: (id, enabled) => {
    const wf = get().workflows.find((w) => w.id === id);
    if (wf) get().save({ ...wf, enabled });
  },

  run: async (id, request = {}) => {
    const wf = get().workflows.find((w) => w.id === id);
    if (!wf) throw new Error('This workflow no longer exists');
    if (get().live[id]) throw new Error(`“${wf.name}” is already running`);
    const controller = new AbortController();
    controllers.set(id, controller);
    const setLive = (run: WorkflowRun) => set((s) => ({ live: { ...s.live, [id]: run } }));

    let run: WorkflowRun;
    try {
      run = await runWorkflow(wf, {
        testRun: request.testRun,
        inputs: request.inputs,
        event: request.event ?? null,
        triggerLabel: request.triggerLabel,
        interactive: request.interactive,
        runId: request.runId,
        signal: controller.signal,
        onUpdate: setLive,
        getWorkflow: (other) => get().workflows.find((w) => w.id === other),
        seen: seenStore,
        ask: (question) => useModalStore.getState().confirm(wf.name, question, { confirmLabel: 'Yes, go on' }),
      });
    } finally {
      controllers.delete(id);
      set((s) => {
        const live = { ...s.live };
        delete live[id];
        return { live };
      });
    }

    const kept = { ...run, log: run.log.slice(-KEEP_LOG) };
    const runs = { ...get().runs, [id]: [kept, ...(get().runs[id] ?? [])].slice(0, KEEP_RUNS) };
    set({ runs });
    persistRuns(runs);

    // Unattended runs say when something went wrong.
    if (!request.interactive && !run.testRun && (run.status === 'failed' || run.status === 'problems')) {
      useAlertStore.getState().addAlert(`Workflow “${wf.name}”: ${run.message}`, 'error');
      void notifyDesktop('jobs', `Workflow “${wf.name}”`, run.message);
    }
    return run;
  },

  stop: (id) => {
    controllers.get(id)?.abort();
  },

  clearRuns: (id) => {
    const runs = { ...get().runs };
    delete runs[id];
    set({ runs });
    persistRuns(runs);
  },
}));

// ── What starts workflows ─────────────────────────────────────────────────

/** Last scheduled minute each workflow ran for (ISO), to run each minute once. */
function scheduleMarks(): Record<string, string> {
  return read<Record<string, string>>(SCHEDULE_KEY, {});
}
function markScheduled(id: string, minute: Date) {
  const marks = scheduleMarks();
  marks[id] = minute.toISOString();
  saveDurable(SCHEDULE_KEY, JSON.stringify(marks));
}

/** Workflows whose schedule is due at this minute (not yet run for it). */
export function dueWorkflows(workflows: Workflow[], minute: Date, marks: Record<string, string>): Workflow[] {
  return workflows.filter((wf) => {
    if (!wf.enabled || wf.trigger.type !== 'schedule') return false;
    if (marks[wf.id] === minute.toISOString()) return false;
    try {
      return parseCron(wf.trigger.cron).matches(minute);
    } catch {
      return false;
    }
  });
}

/** Scheduled workflows that missed a run while FilePilot was closed. */
export function missedWorkflows(workflows: Workflow[], now: Date, marks: Record<string, string>): { wf: Workflow; missed: Date }[] {
  const out: { wf: Workflow; missed: Date }[] = [];
  for (const wf of workflows) {
    if (!wf.enabled || wf.trigger.type !== 'schedule') continue;
    const since = new Date(marks[wf.id] ?? wf.updatedAt ?? wf.createdAt);
    if (Number.isNaN(since.getTime())) continue;
    try {
      // Up to the minute before now: this minute is the normal tick's.
      const missed = lastDueBetween(parseCron(wf.trigger.cron), since, new Date(minuteOf(now).getTime() - 60_000));
      if (missed) out.push({ wf, missed });
    } catch {
      // A broken schedule never runs.
    }
  }
  return out;
}

let started = false;

/** Start schedules and event triggers (once per app). */
export function startWorkflows() {
  if (started) return;
  started = true;
  const store = useWorkflowStore.getState();
  store.load();
  const names = () => makeNames((id) => useWorkflowStore.getState().workflows.find((w) => w.id === id));

  const start = (wf: Workflow, request: RunRequest) => {
    if (useWorkflowStore.getState().live[wf.id]) return;
    useWorkflowStore
      .getState()
      .run(wf.id, request)
      .catch((err) => console.warn(`Workflow “${wf.name}” could not start:`, err));
  };

  // Missed while closed: once, if the workflow asks for it.
  setTimeout(() => {
    const now = new Date();
    for (const { wf, missed } of missedWorkflows(useWorkflowStore.getState().workflows, now, scheduleMarks())) {
      markScheduled(wf.id, minuteOf(now));
      if (wf.trigger.type === 'schedule' && wf.trigger.runMissed) {
        start(wf, { triggerLabel: `Missed run of ${missed.toLocaleString()}` });
      }
    }
  }, 5000);

  // The schedule clock.
  setInterval(() => {
    if (schedulesPaused()) return;
    const minute = minuteOf(new Date());
    const { workflows } = useWorkflowStore.getState();
    for (const wf of dueWorkflows(workflows, minute, scheduleMarks())) {
      markScheduled(wf.id, minute);
      start(wf, { triggerLabel: describeTrigger(wf.trigger, names()) });
    }
  }, 20_000);

  // "When files appear in a folder": list each folder as often as it asks.
  const pending = new Map<string, WatchPending>();
  const lastCheck = new Map<string, number>();
  const checking = new Set<string>();
  const failures = new Map<string, number>();
  const checkOne = async (wf: Workflow & { trigger: FolderTrigger }) => {
    const t = wf.trigger;
    if (!t.folder.path.trim()) return;
    checking.add(wf.id);
    lastCheck.set(wf.id, Date.now());
    try {
      const local = t.folder.connection === 'local';
      const connId = local ? 'local' : await resolveConnection(t.folder.connection);
      const listing = local ? await api.listLocalDirectory(t.folder.path) : await api.listDirectory(connId, t.folder.path);
      failures.delete(wf.id);
      const entries: Listed[] = listing.entries.map((e) => ({
        name: e.name,
        path: e.path,
        size: e.size ?? undefined,
        modified: e.modified ?? null,
        isDir: e.entry_type === 'directory',
      }));
      const memories = read<Record<string, WatchMemory>>(FOLDERS_KEY, {});
      const result = checkFolder(memories[wf.id], watchSignature(t), pending.get(wf.id) ?? {}, entries, t.pattern);
      let memory = result.memory;
      let waiting = result.pending;
      const server = local ? null : (useConnectionStore.getState().profiles.find((p) => p.id === t.folder.connection)?.name ?? null);
      for (const f of result.ready) {
        const current = useWorkflowStore.getState().workflows.find((w) => w.id === wf.id);
        if (!current?.enabled || useWorkflowStore.getState().live[wf.id]) {
          waiting = putBack(waiting, f);
          continue;
        }
        memory = markStarted(memory, f.path);
        const event: AutomationContext = {
          type: 'file_appeared',
          file: f.name,
          path: f.path,
          folder: t.folder.path,
          size: f.size ?? 0,
          server,
          connectionId: local ? undefined : connId,
          item: { ...itemVars(f), connection: connId },
        };
        await useWorkflowStore
          .getState()
          .run(wf.id, { event, triggerLabel: `A file appeared: ${f.name}` })
          .catch((err) => console.warn(`Workflow “${wf.name}” could not start:`, err));
      }
      saveDurable(FOLDERS_KEY, JSON.stringify({ ...read<Record<string, WatchMemory>>(FOLDERS_KEY, {}), [wf.id]: memory }));
      pending.set(wf.id, waiting);
    } catch (err) {
      // Say so once when a folder can't be checked (deleted, server offline…).
      const n = (failures.get(wf.id) ?? 0) + 1;
      failures.set(wf.id, n);
      if (n === 3) {
        useAlertStore
          .getState()
          .addAlert(`Workflow “${wf.name}” cannot check ${t.folder.path}: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      checking.delete(wf.id);
    }
  };
  setInterval(() => {
    if (schedulesPaused()) return;
    const now = Date.now();
    for (const wf of useWorkflowStore.getState().workflows) {
      if (!wf.enabled || wf.trigger.type !== 'folder' || checking.has(wf.id)) continue;
      if (now - (lastCheck.get(wf.id) ?? 0) < checkEveryMs(wf.trigger) - 1000) continue;
      void checkOne(wf as Workflow & { trigger: FolderTrigger });
    }
  }, LOCAL_CHECK_MS / 3);

  // Events (with the server named), from the automation bus.
  window.addEventListener('filepilot:workflow-event', (e) => {
    const event = (e as CustomEvent<AutomationContext>).detail;
    for (const wf of useWorkflowStore.getState().workflows) {
      if (triggerMatches(wf, event)) start(wf, { event, triggerLabel: describeEvent(event) });
    }
  });
}

/** Scheduled and folder-watching workflows held back (from the tray, or Settings). Remembered. */
const PAUSED_KEY = 'filepilot_schedules_paused';
export function schedulesPaused(): boolean {
  return typeof localStorage !== 'undefined' && localStorage.getItem(PAUSED_KEY) === 'true';
}
export function setSchedulesPaused(paused: boolean): void {
  if (paused) localStorage.setItem(PAUSED_KEY, 'true');
  else localStorage.removeItem(PAUSED_KEY);
}

/** Workflows that run by themselves (on a schedule, or when files appear): what the background is for. */
export function automaticWorkflowCount(): number {
  return useWorkflowStore.getState().workflows.filter((w) => w.enabled && (w.trigger.type === 'schedule' || w.trigger.type === 'folder')).length;
}
