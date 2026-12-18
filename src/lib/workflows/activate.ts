/**
 * Starting workflows with the app: the first time, macros, automations,
 * scheduled jobs and SSH macros become workflows (the old ones are kept and
 * stop running on their own), then schedules and triggers start.
 */
import { saveDurable } from '../durableStorage';
import * as api from '../tauri-api';
import { useMacroStore } from '../../stores/macroStore';
import { useAutomationStore, AUTOMATIONS_MOVED_KEY } from '../../stores/automationStore';
import { useWorkflowStore, startWorkflows } from '../../stores/workflowStore';
import { useAlertStore } from '../../stores/alertStore';
import { DEFAULT_MACROS } from '../../components/layout/ssh/terminalHelpers';
import { migrateToWorkflows, type SshMacro } from './migrate';
import { startAgentBridge } from './agentBridge';

export const MOVED_KEY = 'filepilot_workflows_moved' as const;

/** Built-in macro examples: not moved (the workflow gallery has better ones). */
const isTemplate = (id: string) => id.startsWith('tpl-');

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

let activated = false;

export async function activateWorkflows(): Promise<void> {
  if (activated) return;
  activated = true;
  // Loads the saved workflows too.
  startWorkflows();
  // AI agents may run them (Settings → AI agents).
  startAgentBridge();
  if (localStorage.getItem(MOVED_KEY)) return;

  try {
    useMacroStore.getState().loadScripts();
    const macros = useMacroStore.getState().scripts.filter((m) => !isTemplate(m.id));
    const rules = useAutomationStore.getState().rules;
    const jobs = await api.listSyncJobs().catch(() => []);
    const sshMacros = readJson<SshMacro[]>('filepilot_ssh_macros', []).filter((m) => m && m.id);

    const store = useWorkflowStore.getState();
    const { workflows, summary } = migrateToWorkflows({ macros, rules, jobs, sshMacros, sshDefaults: DEFAULT_MACROS as SshMacro[] }, store.workflows);
    store.addMany(workflows);

    // The old scheduler and automations stop running them (they stay saved).
    for (const job of jobs) {
      if (job.enabled) await api.toggleSyncJob(job.id, false).catch((e) => console.warn('Could not pause job', job.name, e));
    }
    saveDurable(AUTOMATIONS_MOVED_KEY, 'true');
    saveDurable(MOVED_KEY, JSON.stringify({ at: new Date().toISOString(), ...summary, pausedJobs: jobs.filter((j) => j.enabled).map((j) => j.id) }));

    const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
    const parts = [
      summary.macros && count(summary.macros, 'macro', 'macros'),
      summary.automations && count(summary.automations, 'automation', 'automations'),
      summary.jobs && count(summary.jobs, 'scheduled job', 'scheduled jobs'),
      summary.sshMacros && count(summary.sshMacros, 'SSH macro', 'SSH macros'),
    ].filter(Boolean) as string[];
    if (parts.length) {
      const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
      const total = summary.macros + summary.automations + summary.jobs + summary.sshMacros;
      useAlertStore
        .getState()
        .addAlert(
          `Your ${list} ${total === 1 ? 'is' : 'are'} now ${total === 1 ? 'a workflow' : 'workflows'}: find them in the sidebar under Workflows. They work as before, and you can now also build workflows with blocks, try them with a test run and see every run.`,
          'info'
        );
    }
  } catch (err) {
    console.error('Could not move to workflows:', err);
  }
}
