/**
 * Workflows for AI agents. An agent's FilePilot process (the MCP server)
 * asks the app through the broker (src-tauri/src/mcp_broker.rs), which
 * checks Settings → AI agents, asks the user when it must, then sends the
 * window an "mcp-workflow" event: run a workflow, or tell how a run went.
 * The window answers with `mcp_workflow_reply`.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useWorkflowStore } from '../../stores/workflowStore';
import { newRunId } from './engine';
import type { StepResult, WorkflowRun } from './types';

export interface AgentRequest {
  id: string;
  action: 'run' | 'get' | 'stop';
  workflowId?: string | null;
  runId?: string | null;
  inputs?: Record<string, string>;
  testRun?: boolean;
  /** How long to wait for the run to end before answering. */
  waitMs?: number;
  /** The agent program, as it introduced itself. */
  client?: string;
}

export interface AgentReply {
  ok: boolean;
  run?: WorkflowRun & { workflowId: string };
  error?: string;
}

const LOG_KEPT = 40;
const ITEMS_KEPT = 10;

/** Item lists cut to their problems, the log to its end (broker messages are small). */
function trimSteps(steps: StepResult[]): StepResult[] {
  return steps.map((s) => ({
    ...s,
    ...(s.items
      ? {
          items: s.items.filter((i) => i.status === 'failed' || i.status === 'problems').slice(0, ITEMS_KEPT),
          itemCount: s.items.length,
        }
      : {}),
    ...(s.children ? { children: trimSteps(s.children) } : {}),
  }));
}

export function trimForAgent(run: WorkflowRun): WorkflowRun {
  return { ...run, steps: trimSteps(run.steps), log: run.log.slice(-LOG_KEPT) };
}

/** A run going on now or in the history: by id, or a workflow's latest. */
function findRun(runId?: string | null, workflowId?: string | null): WorkflowRun | undefined {
  const { live, runs } = useWorkflowStore.getState();
  if (runId) {
    return Object.values(live).find((r) => r.id === runId) ?? Object.values(runs).flat().find((r) => r.id === runId);
  }
  if (workflowId) return live[workflowId] ?? runs[workflowId]?.[0];
  return undefined;
}

const ended = (runId: string) => Object.values(useWorkflowStore.getState().runs).some((list) => list.some((r) => r.id === runId));

/** Until the run is in the history (it ended), at most `ms`; `cancel` stops waiting. */
function waitForEnd(runId: string, ms: number): { done: Promise<void>; cancel: () => void } {
  let cancel = () => {};
  const done = new Promise<void>((resolve) => {
    if (ms <= 0 || ended(runId)) return resolve();
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const unsubscribe = useWorkflowStore.subscribe(() => {
      if (ended(runId)) finish();
    });
    cancel = finish;
  });
  return { done, cancel };
}

async function waitUpTo(runId: string, ms: number) {
  await waitForEnd(runId, ms).done;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function handleAgentRequest(req: AgentRequest): Promise<AgentReply> {
  const waitMs = Math.max(0, req.waitMs ?? 0);
  const store = useWorkflowStore.getState();

  if (req.action === 'run') {
    const wf = store.workflows.find((w) => w.id === req.workflowId);
    if (!wf) return { ok: false, error: 'This workflow no longer exists' };
    if (store.live[wf.id]) return { ok: false, error: `“${wf.name}” is already running; try again when it has finished` };
    // The agent already has the run's id (it may have been waiting for the user).
    const runId = req.runId || newRunId();
    let failed: string | null = null;
    // Not interactive: "Ask me" steps cannot ask, and failures are reported in the app too.
    const running = store
      .run(wf.id, {
        testRun: !!req.testRun,
        inputs: req.inputs ?? {},
        runId,
        triggerLabel: `${req.testRun ? 'Test run asked' : 'Asked'} by ${req.client || 'an AI agent'}`,
      })
      .catch((err) => {
        failed = message(err);
      });
    const wait = waitForEnd(runId, waitMs);
    await Promise.race([running, wait.done]);
    wait.cancel();
    if (failed) return { ok: false, error: failed };
    const run = findRun(runId);
    return run ? { ok: true, run: { ...trimForAgent(run), workflowId: wf.id } } : { ok: false, error: 'The run could not be found' };
  }

  if (req.action === 'get') {
    const run = findRun(req.runId, req.workflowId);
    if (!run) return { ok: false, error: req.runId ? 'No run with this id (only the last 30 runs of each workflow are kept)' : 'This workflow has not run yet' };
    if (run.status === 'running') await waitUpTo(run.id, waitMs);
    const now = findRun(run.id) ?? run;
    return { ok: true, run: { ...trimForAgent(now), workflowId: now.workflowId } };
  }

  if (req.action === 'stop') {
    const run = findRun(req.runId);
    if (!run) return { ok: false, error: 'No run with this id' };
    if (run.status === 'running' && store.live[run.workflowId]?.id === run.id) {
      store.stop(run.workflowId);
      // Steps stop at their next check; a long copy may take a moment.
      await waitUpTo(run.id, 10_000);
    }
    const now = findRun(run.id) ?? run;
    return { ok: true, run: { ...trimForAgent(now), workflowId: now.workflowId } };
  }

  return { ok: false, error: 'Unknown request' };
}

let started = false;

/** Answer agents' workflow requests for as long as the app runs. */
export function startAgentBridge() {
  if (started) return;
  started = true;
  listen<AgentRequest>('mcp-workflow', async (e) => {
    const req = e.payload;
    const reply = await handleAgentRequest(req).catch((err): AgentReply => ({ ok: false, error: message(err) }));
    await invoke('mcp_workflow_reply', { id: req.id, reply }).catch((err) => console.warn('Could not answer the agent:', err));
  }).catch((err) => console.warn('Agents cannot run workflows:', err));
}
