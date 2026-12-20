/**
 * Runs a workflow one step at a time. Block workflows run here, in the app
 * (no user code); the "Run JavaScript" step and code workflows run in the
 * sandboxed worker. Every step gets a result; a test run changes nothing.
 */
import { createApi, type AutomationContext, type RunChange } from '../macroSandbox';
import { useConnectionStore } from '../../stores/connectionStore';
import { isProduction } from '../connectionMeta';
import { fillTokens } from './tokens';
import { changedPlaces, stepDef, StopRun, type Names, type StepContext, type StepsOutcome } from './catalog';
import type { Location, Step, StepResult, StepStatus, Workflow, WorkflowRun } from './types';

export interface SeenStore {
  has(stepId: string, key: string): boolean;
  add(stepId: string, keys: string[]): void;
}

export interface EngineOptions {
  testRun?: boolean;
  /** What started it (event triggers); `fp.event` in code. */
  event?: AutomationContext | null;
  /** Answers to the workflow's inputs: {input.key}. */
  inputs?: Record<string, string>;
  /** Run by hand: "Ask me" steps may ask. */
  interactive?: boolean;
  /** What started it, in words. */
  triggerLabel?: string;
  signal?: AbortSignal;
  /** Called as steps finish, with the run so far. */
  onUpdate?: (run: WorkflowRun) => void;
  /** Other workflows, for "Run another workflow". */
  getWorkflow?: (id: string) => Workflow | undefined;
  seen?: SeenStore;
  ask?: (question: string) => Promise<boolean>;
  now?: () => Date;
  /** Whether a place is a production server (default: the saved connection's setting). */
  isProductionPlace?: (where: string) => boolean;
  /** Runs inside "Run another workflow" (stops loops). */
  depth?: number;
  /** The run's id, when the caller needs it before the run ends. */
  runId?: string;
}

const ORDER: StepStatus[] = ['skipped', 'ok', 'stopped', 'problems', 'failed'];
const worst = (a: StepStatus, b: StepStatus): StepStatus => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

const memorySeen = (): SeenStore => {
  const m = new Map<string, Set<string>>();
  return {
    has: (id, key) => m.get(id)?.has(key) ?? false,
    add: (id, keys) => {
      const set = m.get(id) ?? new Set();
      keys.forEach((k) => set.add(k));
      m.set(id, set);
    },
  };
};

/** How names read in sentences, from the saved connections and workflows. */
export function makeNames(getWorkflow?: (id: string) => Workflow | undefined): Names {
  return {
    connection(id: string) {
      if (id === 'local') return 'this computer';
      if (id === 'trigger') return "the trigger's server";
      if (id === 'active') return 'the server in front';
      return useConnectionStore.getState().profiles.find((p) => p.id === id)?.name ?? 'a deleted connection';
    },
    workflow(id: string) {
      return getWorkflow?.(id)?.name ?? 'a deleted workflow';
    },
  };
}

function defaultIsProduction(where: string): boolean {
  const store = useConnectionStore.getState();
  if (where === 'local') return false;
  const profileId = store.sessions[where]?.profileId ?? where;
  const profile = store.profiles.find((p) => p.id === profileId);
  return profile ? isProduction(profile) : false;
}

const time = (d: Date) => d.toTimeString().slice(0, 8);

export const newRunId = (at = new Date()) => `run-${at.getTime()}-${Math.random().toString(36).slice(2, 8)}`;

export async function runWorkflow(wf: Workflow, opts: EngineOptions = {}): Promise<WorkflowRun> {
  const now = opts.now ?? (() => new Date());
  const testRun = !!opts.testRun;
  const signal = opts.signal ?? new AbortController().signal;
  const event = opts.event ?? null;
  const depth = opts.depth ?? 0;
  const seen = opts.seen ?? memorySeen();
  const productionCheck = opts.isProductionPlace ?? defaultIsProduction;
  const names = makeNames(opts.getWorkflow);

  const run: WorkflowRun = {
    id: opts.runId ?? newRunId(now()),
    workflowId: wf.id,
    workflowName: wf.name,
    trigger: opts.triggerLabel ?? 'By hand',
    testRun,
    startedAt: now().toISOString(),
    status: 'running',
    message: testRun ? 'Test run…' : 'Running…',
    steps: [],
    log: [],
  };
  const update = () => opts.onUpdate?.({ ...run, steps: [...run.steps], log: [...run.log] });
  const log = (line: string) => {
    if (run.log.length < 2000) run.log.push(`[${time(now())}] ${line}`);
  };
  // What the run's steps changed on servers, for later steps.
  const changes: RunChange[] = [];
  const fp = createApi(log, testRun, (c) => changes.push(c));

  const rootVars: Record<string, unknown> = {
    ...(event ?? {}),
    event,
    input: opts.inputs ?? {},
    workflow: wf.name,
  };

  log(`${testRun ? 'Test run of' : 'Running'} “${wf.name}” (${run.trigger})`);
  update();

  const runSteps = async (steps: Step[] | undefined, vars: Record<string, unknown>, into?: StepResult[]): Promise<StepsOutcome> => {
    // The top level fills the run's own list, so it shows as it goes.
    const results: StepResult[] = into ?? [];
    let status: StepStatus = 'skipped';
    let previous: StepStatus | null = null;
    let lastMessage: string | undefined;
    for (const step of steps ?? []) {
      if (signal.aborted) throw new StopRun('stopped', 'Stopped');
      const def = stepDef(step.kind);
      const started = now();
      const title = def ? def.summary(step.params, names) : step.kind;
      const result: StepResult = { stepId: step.id, kind: step.kind, title, status: 'ok', startedAt: started.toISOString(), ms: 0 };
      results.push(result);
      if (!step.enabled) {
        result.status = 'skipped';
        result.message = 'Turned off';
        continue;
      }

      const where = (place: Location | string | undefined): string => {
        const connection = typeof place === 'string' ? place : (place?.connection ?? 'local');
        switch (connection) {
          case 'local':
          case '':
            return 'local';
          case 'trigger': {
            const id = event?.connectionId;
            if (!id) throw new Error('This run was not started by a connection or transfer, so there is no "trigger\'s server"');
            return String(id);
          }
          case 'item': {
            const item = vars.item as { connection?: string } | undefined;
            if (!item?.connection) throw new Error('"The file" only works inside a For each step');
            return item.connection;
          }
          case 'active': {
            const active = useConnectionStore.getState().activeConnection?.connection_id;
            if (!active) throw new Error('No server is open in the tab in front');
            return active;
          }
          default:
            return connection;
        }
      };

      const ctx: StepContext = {
        fp,
        testRun,
        interactive: !!opts.interactive,
        vars,
        fill: (text) => fillTokens(text === undefined || text === null ? '' : String(text), vars, now()),
        where,
        log: (line) => log(line),
        event,
        signal,
        workflow: wf,
        previous,
        stepId: step.id,
        step,
        runSteps: (children, extra) => runSteps(children, Object.assign(Object.create(vars), extra ?? {})),
        runWorkflow: async (id) => {
          if (depth >= 5) throw new Error('Workflows run each other too deeply (more than 5 levels)');
          const other = opts.getWorkflow?.(id);
          if (!other) throw new Error('That workflow was deleted');
          const nested = await runWorkflow(other, { ...opts, depth: depth + 1, onUpdate: undefined, runId: undefined, triggerLabel: `From “${wf.name}”` });
          nested.log.forEach((l) => log(`  ${l.replace(/^\[[\d:]+\] /, '')}`));
          return nested;
        },
        seen,
        changed: changes,
        ask: opts.ask ?? (async () => false),
      };

      try {
        if (!def) throw new Error(`Unknown step “${step.kind}” (from a plugin that is not installed?)`);
        // A workflow runs unattended, so production servers need its consent.
        if (def.changes && !wf.allowProduction) {
          for (const place of changedPlaces(step)) {
            let id: string;
            try {
              id = where(place);
            } catch {
              continue;
            }
            if (productionCheck(id)) {
              throw new Error(
                `${names.connection(typeof place === 'string' ? place : place.connection)} is marked as a production server. ` +
                  'Allow this workflow to change production servers in its settings to run this step.'
              );
            }
          }
        }
        const outcome = await def.run(step.params, ctx);
        result.status = outcome?.status ?? 'ok';
        result.message = outcome?.message;
        result.items = outcome?.items;
        result.children = outcome?.children;
        result.sync = outcome?.sync;
      } catch (err) {
        result.ms = now().getTime() - started.getTime();
        if (err instanceof StopRun) {
          result.status = err.status === 'success' ? 'ok' : err.status === 'stopped' ? 'stopped' : 'failed';
          result.message = err.message;
          log(`${title}: ${err.message}`);
          update();
          throw err;
        }
        result.status = 'failed';
        result.message = err instanceof Error ? err.message : String(err);
        log(`✗ ${title}: ${result.message}`);
        update();
        if (step.onError === 'stop') throw new StopRun('failed', `${title}: ${result.message}`);
      }
      result.ms = now().getTime() - started.getTime();
      if (result.status !== 'failed') log(`${result.status === 'ok' ? '✓' : '!'} ${title}${result.message ? ` — ${result.message}` : ''}`);
      status = worst(status, result.status);
      previous = result.status;
      if (result.status !== 'ok' && result.message) lastMessage = result.message;
      update();
    }
    return { results, status, message: lastMessage };
  };

  const steps: Step[] =
    wf.mode === 'code'
      ? [{ id: 'code', kind: 'script', params: { code: wf.code ?? '' }, enabled: true, onError: 'stop' }]
      : wf.steps;

  let stop: StopRun | null = null;
  let outcome: StepsOutcome | null = null;
  try {
    outcome = await runSteps(steps, rootVars, run.steps);
  } catch (err) {
    stop = err instanceof StopRun ? err : new StopRun('failed', err instanceof Error ? err.message : String(err));
  }

  // Problems: steps that failed or had problems, counting an "If" or a
  // "For each" once rather than also for the step inside it that failed.
  const bad = (r: StepResult) => r.status === 'failed' || r.status === 'problems';
  const count = (list: StepResult[]): number =>
    list.reduce((n, r) => n + (bad(r) ? Math.max(1, count(r.children ?? [])) : 0), 0);
  const problems = count(run.steps);

  if (stop?.status === 'failed') {
    run.status = 'failed';
    run.message = `Failed: ${stop.message}`;
  } else if (stop?.status === 'stopped') {
    run.status = 'stopped';
    run.message = stop.message === 'Stopped' ? 'Stopped' : `Stopped: ${stop.message}`;
  } else {
    const n = Math.max(problems, outcome && (outcome.status === 'problems' || outcome.status === 'failed') ? 1 : 0);
    run.status = n ? 'problems' : 'success';
    const done = testRun ? 'Test run finished' : 'Finished';
    run.message = n ? `${done} with ${n} problem${n === 1 ? '' : 's'}` : stop ? `${done}: ${stop.message}` : done;
  }
  run.finishedAt = now().toISOString();
  log(run.message);
  update();
  return run;
}
