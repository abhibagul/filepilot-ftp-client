// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../durableStorage', () => ({ saveDurable: (k: string, v: string) => localStorage.setItem(k, v) }));
vi.mock('../notifications', () => ({ notifyDesktop: vi.fn(async () => {}) }));

import { useWorkflowStore } from '../../stores/workflowStore';
import { newStep, workflowConnections } from './catalog';
import { handleAgentRequest, trimForAgent } from './agentBridge';
import type { Step, Workflow, WorkflowRun } from './types';

let seq = 0;
function step(kind: string, params: Record<string, unknown> = {}): Step {
  const s = newStep(kind, `s${++seq}`);
  return { ...s, params: { ...s.params, ...params } };
}
function workflow(id: string, steps: Step[]): Workflow {
  return {
    id,
    name: `Workflow ${id}`,
    enabled: true,
    trigger: { type: 'manual' },
    mode: 'blocks',
    steps,
    inputs: [{ key: 'who', label: 'Who?', type: 'text', default: 'nobody' }],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('workflows run for AI agents', () => {
  beforeEach(() => {
    localStorage.clear();
    useWorkflowStore.setState({
      workflows: [workflow('quick', [step('log', { message: 'Hello {input.who}' })]), workflow('slow', [step('wait', { seconds: 1 })])],
      runs: {},
      live: {},
    });
  });

  it('runs a workflow and answers when it ends', async () => {
    const reply = await handleAgentRequest({ id: 'r1', action: 'run', workflowId: 'quick', inputs: { who: 'Claude' }, waitMs: 5000, client: 'Test agent' });
    expect(reply.ok).toBe(true);
    expect(reply.run?.status).toBe('success');
    expect(reply.run?.workflowId).toBe('quick');
    expect(reply.run?.trigger).toBe('Asked by Test agent');
    expect(reply.run?.log.some((l) => l.includes('Hello Claude'))).toBe(true);
    // In the history like any run.
    expect(useWorkflowStore.getState().runs.quick?.[0].id).toBe(reply.run?.id);
  });

  it('answers while a long run goes on, and waits for it when asked', async () => {
    const started = await handleAgentRequest({ id: 'r1', action: 'run', workflowId: 'slow', waitMs: 0 });
    expect(started.ok).toBe(true);
    expect(started.run?.status).toBe('running');

    // One at a time.
    const again = await handleAgentRequest({ id: 'r2', action: 'run', workflowId: 'slow', waitMs: 0 });
    expect(again).toMatchObject({ ok: false });
    expect(again.error).toContain('already running');

    const done = await handleAgentRequest({ id: 'r3', action: 'get', runId: started.run!.id, waitMs: 5000 });
    expect(done.run?.status).toBe('success');
    // A workflow's latest run.
    const latest = await handleAgentRequest({ id: 'r4', action: 'get', workflowId: 'slow' });
    expect(latest.run?.id).toBe(started.run!.id);
  });

  it('keeps the run id the agent was given, and stops the run when asked', async () => {
    const started = await handleAgentRequest({ id: 'r1', action: 'run', workflowId: 'slow', runId: 'run-from-agent', waitMs: 0 });
    expect(started.run?.id).toBe('run-from-agent');
    expect(started.run?.status).toBe('running');
    const stopped = await handleAgentRequest({ id: 'r2', action: 'stop', runId: 'run-from-agent' });
    expect(stopped.run?.status).toBe('stopped');
    expect(useWorkflowStore.getState().live.slow).toBeUndefined();
    // Stopping a run that ended says how it ended.
    expect((await handleAgentRequest({ id: 'r3', action: 'stop', runId: 'run-from-agent' })).run?.status).toBe('stopped');
  });

  it('test runs change nothing and say so', async () => {
    const reply = await handleAgentRequest({ id: 'r1', action: 'run', workflowId: 'slow', testRun: true, waitMs: 5000 });
    expect(reply.run?.testRun).toBe(true);
    expect(reply.run?.steps[0].message).toBe('Would wait 1 s');
  });

  it('refuses what does not exist', async () => {
    expect((await handleAgentRequest({ id: 'r1', action: 'run', workflowId: 'gone' })).error).toContain('no longer exists');
    expect((await handleAgentRequest({ id: 'r2', action: 'get', runId: 'run-x' })).ok).toBe(false);
  });

  it('keeps what it sends small', () => {
    const run = {
      id: 'run-1',
      workflowId: 'w',
      workflowName: 'W',
      trigger: 'By hand',
      testRun: false,
      startedAt: '',
      status: 'problems',
      message: '',
      log: Array.from({ length: 300 }, (_, i) => `line ${i}`),
      steps: [
        {
          stepId: 's',
          kind: 'for-each',
          title: 'For each',
          status: 'problems',
          startedAt: '',
          ms: 0,
          items: Array.from({ length: 200 }, (_, i) => ({ label: `f${i}`, status: i % 50 === 0 ? 'failed' : 'ok' })),
        },
      ],
    } as WorkflowRun;
    const small = trimForAgent(run);
    expect(small.log).toHaveLength(40);
    expect(small.steps[0].itemCount).toBe(200);
    expect(small.steps[0].items?.map((i) => i.label)).toEqual(['f0', 'f50', 'f100', 'f150']);
  });

  it('lists the connections a workflow works on, for the approval dialog', () => {
    const copy = step('copy', { from: { connection: 'local', path: '/a' }, to: { connection: 'p-shop', path: '/b' } });
    const off = { ...step('delete', { target: { connection: 'p-off', path: '/x' } }), enabled: false };
    const loop = { ...step('for-each'), children: [step('ssh', { server: 'p-ssh', command: 'ls' })] };
    const wf = workflow('w', [copy, off, loop]);
    expect(workflowConnections(wf)).toEqual(['local', 'p-shop', 'p-ssh']);
    // Code can use any connection.
    expect(workflowConnections(workflow('w', [step('script', { code: 'x' })]))).toBeNull();
    expect(workflowConnections({ ...wf, mode: 'code' })).toBeNull();
  });
});
