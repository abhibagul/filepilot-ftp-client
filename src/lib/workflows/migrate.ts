/**
 * Macros, automations, scheduled jobs and SSH macros become workflows (once,
 * at the first start with workflows). Nothing here changes the old data: the
 * caller keeps it and marks it as moved, so it can be brought back.
 */
import type { MacroScript } from '../../stores/macroStore';
import type { AutomationRule } from '../../stores/automationStore';
import type { SyncJob } from '../tauri-api';
import type { Step, Workflow } from './types';

export interface SshMacro {
  id: string;
  label: string;
  command: string;
  category?: string;
}

export interface OldThings {
  macros: MacroScript[];
  rules: AutomationRule[];
  jobs: SyncJob[];
  sshMacros: SshMacro[];
  /** SSH macros FilePilot comes with: not moved (they stay in the terminal). */
  sshDefaults?: SshMacro[];
}

export interface Migration {
  workflows: Workflow[];
  /** What moved, for the one-time note. */
  summary: { macros: number; automations: number; jobs: number; sshMacros: number };
}

let seq = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const step = (kind: string, params: Record<string, unknown>, extra: Partial<Step> = {}): Step => ({
  id: newId('s'),
  kind,
  params,
  enabled: true,
  onError: 'stop',
  ...extra,
});

/**
 * Turn the old things into workflows. `existing` are the workflows there
 * already: anything moved before (same `migratedFrom`) is not moved again.
 */
export function migrateToWorkflows(old: OldThings, existing: Workflow[], now = new Date()): Migration {
  const at = now.toISOString();
  const done = new Set(existing.filter((w) => w.migratedFrom).map((w) => `${w.migratedFrom!.kind}:${w.migratedFrom!.id}`));
  const workflows: Workflow[] = [];
  const summary = { macros: 0, automations: 0, jobs: 0, sshMacros: 0 };
  const base = (name: string, migratedFrom: Workflow['migratedFrom']): Omit<Workflow, 'trigger' | 'mode' | 'steps'> => ({
    id: newId('wf'),
    name,
    enabled: true,
    // They could change production servers before: keep working as they did.
    allowProduction: true,
    migratedFrom,
    createdAt: at,
    updatedAt: at,
  });

  // Macros: code workflows run by hand. Automations that ran a macro point here.
  const macroWorkflow = new Map<string, string>();
  for (const w of existing) if (w.migratedFrom?.kind === 'macro') macroWorkflow.set(w.migratedFrom.id, w.id);
  for (const m of old.macros) {
    if (done.has(`macro:${m.id}`)) continue;
    const wf: Workflow = { ...base(m.name || 'Script', { kind: 'macro', id: m.id }), trigger: { type: 'manual' }, mode: 'code', steps: [], code: m.code };
    macroWorkflow.set(m.id, wf.id);
    workflows.push(wf);
    summary.macros++;
  }

  // Automations: the event becomes the trigger, the action the step.
  for (const r of old.rules) {
    if (done.has(`automation:${r.id}`)) continue;
    const a = r.action;
    let s: Step;
    if (a.type === 'run_script') {
      const target = macroWorkflow.get(a.scriptId);
      s = target ? step('run-workflow', { workflowId: target }) : step('log', { message: 'The script of this automation was deleted' });
    } else if (a.type === 'webhook') {
      s = step('webhook', { url: a.url, message: a.message || r.name });
    } else {
      s = step('toast', { message: a.message || r.name, type: r.event === 'transfer_failed' ? 'error' : 'info' });
    }
    workflows.push({
      ...base(r.name || 'Automation', { kind: 'automation', id: r.id }),
      enabled: r.enabled,
      trigger: {
        type: 'event',
        event: r.event,
        profileId: r.profileId ?? null,
        filePattern: r.filePattern,
        jobId: r.jobId ?? null,
        jobStatus: r.jobStatus,
      },
      mode: 'blocks',
      steps: [s],
    });
    summary.automations++;
  }

  // Scheduled jobs: the schedule becomes the trigger, the copy a Sync step.
  for (const j of old.jobs) {
    if (done.has(`job:${j.id}`)) continue;
    let exclude: string[] = [];
    try {
      exclude = (JSON.parse(j.options || '{}').exclude as string[] | undefined) ?? [];
    } catch {
      // Default options.
    }
    workflows.push({
      ...base(j.name || 'Scheduled job', { kind: 'job', id: j.id }),
      enabled: !!j.enabled,
      // The scheduler ran a missed job at the next start; so do workflows.
      trigger: { type: 'schedule', cron: j.schedule, runMissed: true },
      mode: 'blocks',
      steps: [
        step('sync', {
          from: { connection: j.source_profile || 'local', path: j.source_path },
          to: { connection: j.dest_profile || 'local', path: j.dest_path },
          exclude: exclude.join(', '),
        }),
      ],
    });
    summary.jobs++;
  }

  // SSH macros you made: run by hand on the server in front, and shown in the
  // SSH terminal. The ones FilePilot comes with stay as they are.
  const defaults = new Set((old.sshDefaults ?? []).map((d) => `${d.label}\n${d.command}`));
  for (const m of old.sshMacros) {
    if (done.has(`ssh-macro:${m.id}`) || defaults.has(`${m.label}\n${m.command}`)) continue;
    workflows.push({
      ...base(m.label || 'SSH commands', { kind: 'ssh-macro', id: m.id }),
      description: m.category && m.category !== 'Custom' ? m.category : undefined,
      trigger: { type: 'manual', inTerminal: true },
      mode: 'blocks',
      steps: [step('ssh', { server: 'active', commands: m.command })],
    });
    summary.sshMacros++;
  }

  return { workflows, summary };
}
