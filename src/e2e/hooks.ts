// Test hooks for the end-to-end tests (scripts/e2e/run.mjs). Only built with
// `vite build --mode e2e` (see main.tsx): normal builds do not contain them.
//
// The test drives the real app through WebDriver and calls
// window.__filepilotTest.call(name, args), which resolves with JSON.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useConnectionStore } from '../stores/connectionStore';
import { usePluginStore } from '../stores/pluginStore';
import { useWorkflowStore } from '../stores/workflowStore';
import { createApi, resolveConnection } from '../lib/macroSandbox';
import { runPluginCommand, type CommandFile } from '../lib/pluginBridge';
import { stepDef } from '../lib/workflows/catalog';
import { saveSetting, getUnresolvedConflicts, binDelete, binList, binRestore, binErase } from '../lib/tauri-api';
import { runWorkflow } from '../lib/workflows/engine';
import { RECIPES, workflowFromRecipe } from '../lib/workflows/recipes';
import type { Workflow, WorkflowRun } from '../lib/workflows/types';
import type { ConnectionProfile } from '../types/connection';
import { downloadPacked } from '../lib/packedDownload';

const log: string[] = [];
// Questions from AI agents (the approval dialog shows them too).
const agentQuestions: unknown[] = [];
void listen('mcp-approval', (e) => {
  agentQuestions.push(e.payload);
});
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

  /** Install a plugin from a folder; resolves once its workflow steps are registered. */
  installPlugin: async (folder: string, pluginId: string, steps: string[]) => {
    await usePluginStore.getState().installPlugin(folder);
    const deadline = Date.now() + 30_000;
    while (steps.some((s) => !stepDef(`plugin:${pluginId}/${s}`))) {
      if (Date.now() > deadline) throw new Error(`The steps of ${pluginId} did not appear`);
      await new Promise((r) => setTimeout(r, 200));
    }
    return true;
  },

  /** Save an app setting (e.g. a plugin's SSH consent, as "Allow" does). */
  setSetting: async (key: string, value: string) => {
    await saveSetting(key, value);
    return true;
  },

  /** A plugin's right-click command on files of a saved connection (by name or id). */
  pluginCommand: async (pluginId: string, commandId: string, files: CommandFile[], connection: string) => {
    const id = await resolveConnection(connection);
    return (await runPluginCommand(pluginId, commandId, files, id === 'local' ? null : id)) ?? null;
  },

  /** Save a workflow, as the editor does (its trigger then works). */
  saveWorkflow: (wf: Workflow) => {
    useWorkflowStore.getState().save(wf);
    return true;
  },

  /** Delete a saved workflow. */
  removeWorkflow: (id: string) => {
    useWorkflowStore.getState().remove(id);
    return true;
  },

  /** The finished runs of a saved workflow, newest first. */
  runs: (id: string): WorkflowRun[] => useWorkflowStore.getState().runs[id] ?? [],

  /** Unresolved sync conflicts (of all syncs). */
  conflicts: () => getUnresolvedConflicts(),

  /** Questions AI agents asked since the last time (see McpApprovalDialog). */
  agentQuestions: () => agentQuestions.splice(0, agentQuestions.length),

  /** Answer an agent's question as the dialog's buttons do: "once", "session" or "deny". */
  answerAgent: (id: string, answer: string) => invoke('mcp_answer', { id, answer }),

  /** What the fp calls logged since the last time. */
  takeLog: () => log.splice(0, log.length),

  /**
   * The bin: "delete" (paths: moved to the bin, each with what happened;
   * nothing is asked, as the app's Delete would before erasing what could not
   * be moved), "list", "restore" (ids), "erase" (ids).
   */
  bin: async (connection: string, action: string, args: unknown[] = []) => {
    const id = await resolveConnection(connection);
    if (action === 'delete') return binDelete(id, args as string[], 30);
    if (action === 'list') return binList(id);
    if (action === 'restore') return binRestore(id, args as string[]);
    if (action === 'erase') return binErase(id, args.length ? (args as string[]) : undefined);
    throw new Error(`No bin action ${action}`);
  },

  /**
   * What SSH servers offer since 0.5.0: "idNames" (owner and group names),
   * "findChanged" (root, minutes), "createLink" (target, link, replace) and
   * "downloadPacked" (server folder, local folder; resolves when unpacked).
   */
  server: async (connection: string, action: string, args: unknown[] = []) => {
    const id = await resolveConnection(connection);
    if (action === 'idNames') return invoke('id_names', { connectionId: id });
    if (action === 'findChanged') return invoke('find_changed', { connectionId: id, root: args[0], minutes: args[1] });
    if (action === 'createLink') return invoke('create_symlink', { connectionId: id, target: args[0], link: args[1], replace: !!args[2] });
    // true: the server copied it itself; false: it cannot (the app transfers instead).
    if (action === 'copyWithin') return invoke('copy_within', { connectionId: id, from: args[0], to: args[1] });
    if (action === 'chmodTree') return invoke('chmod_tree', { connectionId: id, path: args[0], dirMode: args[1], fileMode: args[2] });
    if (action === 'downloadPacked') {
      const [path, localDir] = args as string[];
      await downloadPacked(id, { name: path.split('/').pop() || path, path }, localDir);
      return true;
    }
    throw new Error(`No server action ${action}`);
  },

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
