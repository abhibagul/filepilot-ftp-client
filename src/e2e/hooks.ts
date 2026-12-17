// Test hooks for the end-to-end tests (scripts/e2e/run.mjs). Only built with
// `vite build --mode e2e` (see main.tsx): normal builds do not contain them.
//
// The test drives the real app through WebDriver and calls
// window.__filepilotTest.call(name, args), which resolves with JSON.
import { useConnectionStore } from '../stores/connectionStore';
import { createApi } from '../lib/macroSandbox';
import { runWorkflow } from '../lib/workflows/engine';
import { RECIPES, workflowFromRecipe } from '../lib/workflows/recipes';
import type { Workflow, WorkflowRun } from '../lib/workflows/types';
import type { ConnectionProfile } from '../types/connection';

const log: string[] = [];
const fp = createApi((line) => log.push(line), false) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;

type Call = (...args: never[]) => unknown;

const calls: Record<string, Call> = {
  /** True once saved connections are loaded. */
  ready: () => useConnectionStore.getState().profilesLoaded,

  /** Save (or replace, by name) a connection; returns its id. */
  saveProfile: async (profile: Omit<ConnectionProfile, 'id' | 'tags'>, password: string) => {
    const store = useConnectionStore.getState();
    const old = store.profiles.find((p) => p.name === profile.name);
    if (old) await store.deleteProfile(old.id);
    const id = crypto.randomUUID();
    await store.saveProfile({ ...profile, id, tags: [] }, password);
    const saved = useConnectionStore.getState().profiles.find((p) => p.name === profile.name);
    if (!saved) throw new Error(`The connection ${profile.name} was not saved`);
    return saved.id;
  },

  /** A call of the workflow code API: fp(name, args). */
  fp: async (name: string, args: unknown[]) => {
    const f = fp[name];
    if (typeof f !== 'function') throw new Error(`No fp.${name}`);
    return (await f(...args)) ?? null;
  },

  /** A workflow from a recipe of the gallery, with these answers. */
  recipe: (id: string, answers: Record<string, string>, name: string) => {
    const recipe = RECIPES.find((r) => r.id === id);
    if (!recipe) throw new Error(`No recipe ${id}`);
    return workflowFromRecipe(recipe, answers, name);
  },

  /**
   * Run a workflow: unattended as a schedule would, or "by hand" with `answer`
   * as the reply to every "Ask me" step.
   */
  run: async (
    wf: Workflow,
    options: { testRun?: boolean; inputs?: Record<string, string>; answer?: boolean } = {}
  ): Promise<WorkflowRun> =>
    runWorkflow(wf, {
      testRun: options.testRun,
      inputs: options.inputs,
      interactive: options.answer !== undefined,
      ask: async () => options.answer ?? false,
      triggerLabel: 'End-to-end test',
    }),

  /** What the fp calls logged since the last time. */
  takeLog: () => log.splice(0, log.length),

  /** Close every open connection. */
  disconnectAll: async () => {
    const store = useConnectionStore.getState();
    for (const id of Object.keys(store.sessions)) await store.disconnect(id).catch(() => {});
    return true;
  },
};

declare global {
  interface Window {
    __filepilotTest?: { call(name: string, args?: unknown[]): Promise<unknown> };
  }
}

window.__filepilotTest = {
  async call(name, args = []) {
    const f = calls[name];
    if (!f) throw new Error(`No test call ${name}`);
    return (f as (...a: unknown[]) => unknown)(...args);
  },
};
