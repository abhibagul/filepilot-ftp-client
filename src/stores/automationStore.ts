/**
 * Automations: "when this happens, do that". Rules are kept on this
 * computer (localStorage). Events come from the rest of the app through
 * `emitAutomationEvent` (a window event, so stores need not import this).
 */
import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';
import { runMacroInSandbox, type AutomationContext } from '../lib/macroSandbox';
import { useMacroStore } from './macroStore';
import { useAlertStore } from './alertStore';
import { useConnectionStore } from './connectionStore';
import type { SyncJobFinished } from '../lib/tauri-api';
import { emitAutomationEvent } from '../lib/automationBus';

export type AutomationEventType =
  | 'app_started'
  | 'connected'
  | 'disconnected'
  | 'upload_completed'
  | 'download_completed'
  | 'transfer_failed'
  | 'job_finished';

export const EVENT_LABELS: Record<AutomationEventType, string> = {
  app_started: 'FilePilot starts',
  connected: 'A connection opens',
  disconnected: 'A connection closes',
  upload_completed: 'An upload finishes',
  download_completed: 'A download finishes',
  transfer_failed: 'A transfer fails',
  job_finished: 'A scheduled job finishes',
};

/** Fields available in messages as {name} and to scripts as fp.event.name. */
export const EVENT_FIELDS: Record<AutomationEventType, string[]> = {
  app_started: ['time'],
  connected: ['server', 'host', 'protocol', 'connectionId', 'time'],
  disconnected: ['server', 'host', 'connectionId', 'time'],
  upload_completed: ['file', 'path', 'localPath', 'remotePath', 'size', 'server', 'connectionId', 'time'],
  download_completed: ['file', 'path', 'localPath', 'remotePath', 'size', 'server', 'connectionId', 'time'],
  transfer_failed: ['file', 'path', 'localPath', 'remotePath', 'error', 'server', 'connectionId', 'time'],
  job_finished: ['job', 'status', 'message', 'conflicts', 'time'],
};

export type AutomationAction =
  | { type: 'run_script'; scriptId: string }
  | { type: 'notify'; message: string }
  | { type: 'webhook'; url: string; message: string };

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  event: AutomationEventType;
  /** Only for this saved connection (connection and transfer events). */
  profileId?: string | null;
  /** Only files whose name matches, e.g. "*.csv" (transfer events). */
  filePattern?: string;
  /** Only this scheduled job (job events). */
  jobId?: string | null;
  /** job events: "any", "success", "problem" (partial/failed). */
  jobStatus?: 'any' | 'success' | 'problem';
  action: AutomationAction;
}

export interface AutomationRun {
  id: string;
  ruleId: string;
  ruleName: string;
  at: string;
  ok: boolean;
  message: string;
}

const RULES_KEY = 'filepilot_automations';
const RUNS_KEY = 'filepilot_automation_runs';

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

interface AutomationState {
  rules: AutomationRule[];
  runs: AutomationRun[];
  saveRule: (rule: AutomationRule) => void;
  deleteRule: (id: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  clearRuns: () => void;
  /** Run a rule's action now with a sample event (the "Test" button). */
  testRule: (rule: AutomationRule) => Promise<void>;
}

export const useAutomationStore = create<AutomationState>((set, get) => ({
  rules: load<AutomationRule[]>(RULES_KEY, []),
  runs: load<AutomationRun[]>(RUNS_KEY, []),
  saveRule: (rule) => {
    const exists = get().rules.some((r) => r.id === rule.id);
    const rules = exists ? get().rules.map((r) => (r.id === rule.id ? rule : r)) : [...get().rules, rule];
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    set({ rules });
  },
  deleteRule: (id) => {
    const rules = get().rules.filter((r) => r.id !== id);
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    set({ rules });
  },
  setEnabled: (id, enabled) => {
    const rules = get().rules.map((r) => (r.id === id ? { ...r, enabled } : r));
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    set({ rules });
  },
  clearRuns: () => {
    localStorage.removeItem(RUNS_KEY);
    set({ runs: [] });
  },
  testRule: (rule) => runRule(rule, sampleEvent(rule.event)),
}));

function recordRun(rule: AutomationRule, ok: boolean, message: string) {
  const run: AutomationRun = {
    id: crypto.randomUUID(),
    ruleId: rule.id,
    ruleName: rule.name,
    at: new Date().toISOString(),
    ok,
    message,
  };
  const runs = [run, ...useAutomationStore.getState().runs].slice(0, 100);
  localStorage.setItem(RUNS_KEY, JSON.stringify(runs));
  useAutomationStore.setState({ runs });
}

/** Replace {field} placeholders with event values. */
export function fillTemplate(template: string, event: AutomationContext): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = event[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function ruleMatches(rule: AutomationRule, event: AutomationContext): boolean {
  if (!rule.enabled || rule.event !== event.type) return false;
  if (rule.profileId && event.profileId !== rule.profileId) return false;
  if (rule.filePattern?.trim()) {
    const file = String(event.file ?? '');
    const patterns = rule.filePattern.split(',').map((p) => p.trim()).filter(Boolean);
    if (!patterns.some((p) => wildcardToRegExp(p).test(file))) return false;
  }
  if (rule.event === 'job_finished') {
    if (rule.jobId && event.jobId !== rule.jobId) return false;
    const status = String(event.status ?? '');
    if (rule.jobStatus === 'success' && status !== 'success') return false;
    if (rule.jobStatus === 'problem' && status !== 'partial' && status !== 'failed') return false;
  }
  return true;
}

async function runRule(rule: AutomationRule, event: AutomationContext): Promise<void> {
  const a = rule.action;
  try {
    if (a.type === 'run_script') {
      const script = useMacroStore.getState().scripts.find((s) => s.id === a.scriptId);
      if (!script) throw new Error('The script of this automation was deleted');
      const lines: string[] = [];
      await runMacroInSandbox(script.code, {
        event,
        onLog: (line) => {
          lines.push(line);
          useMacroStore.getState().addLog(`[${rule.name}] ${line}`);
        },
      });
      recordRun(rule, true, lines.length ? lines[lines.length - 1] : `Ran “${script.name}”`);
    } else if (a.type === 'notify') {
      const text = fillTemplate(a.message || rule.name, event);
      useAlertStore.getState().addAlert(text, event.type === 'transfer_failed' ? 'error' : 'info');
      recordRun(rule, true, text);
    } else if (a.type === 'webhook') {
      const text = fillTemplate(a.message || rule.name, event);
      const response = await fetch(a.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, text }),
      });
      if (!response.ok) throw new Error(`Webhook answered ${response.status} ${response.statusText}`);
      recordRun(rule, true, `Sent: ${text}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    recordRun(rule, false, message);
    throw err;
  }
}

function sampleEvent(type: AutomationEventType): AutomationContext {
  const base = { type, time: new Date().toLocaleString(), test: true };
  switch (type) {
    case 'connected':
    case 'disconnected':
      return { ...base, server: 'Example server', host: 'example.com', protocol: 'sftp', connectionId: null };
    case 'upload_completed':
    case 'download_completed':
    case 'transfer_failed':
      return {
        ...base,
        file: 'report.csv',
        path: '/uploads/report.csv',
        localPath: 'C:/Users/me/report.csv',
        remotePath: '/uploads/report.csv',
        size: 1024,
        error: type === 'transfer_failed' ? 'Connection reset (test)' : null,
        server: 'Example server',
        connectionId: null,
      };
    case 'job_finished':
      return { ...base, job: 'Nightly backup', jobId: null, status: 'success', message: '12 files copied (test)', conflicts: 0 };
    default:
      return base;
  }
}

export { emitAutomationEvent };

let started = false;

/** Listen for app events and run matching automations (once per app). */
export function startAutomations() {
  if (started) return;
  started = true;
  migrateOldTriggers();

  window.addEventListener('filepilot:automation', (e) => {
    const event = (e as CustomEvent<AutomationContext>).detail;
    // Name the server for connection and transfer events.
    const names = event.connectionId && !event.server ? serverName(String(event.connectionId)) : null;
    const withTime: AutomationContext = {
      time: new Date().toLocaleString(),
      ...event,
      ...(names ? { server: names.server, profileId: event.profileId ?? names.profileId } : {}),
    };
    for (const rule of useAutomationStore.getState().rules) {
      if (ruleMatches(rule, withTime)) {
        runRule(rule, withTime).catch((err) => console.warn(`Automation "${rule.name}" failed:`, err));
      }
    }
  });

  // Scheduled jobs run in the background (Rust side).
  listen<SyncJobFinished>('sync-job-finished', (e) => {
    const j = e.payload;
    emitAutomationEvent({
      type: 'job_finished',
      job: j.name,
      jobId: j.job_id,
      status: j.status,
      message: j.message,
      conflicts: j.conflicts,
    });
    // Always say when a job had a problem, automation or not.
    if (j.status === 'failed' || j.status === 'partial') {
      useAlertStore.getState().addAlert(`Scheduled job “${j.name}”: ${j.message}`, 'error');
    } else if (j.conflicts > 0) {
      useAlertStore.getState().addAlert(`Scheduled job “${j.name}” left ${j.conflicts} conflict(s) to review.`, 'warning');
    }
  }).catch(() => {});

  setTimeout(() => emitAutomationEvent({ type: 'app_started' }), 1500);
}

/** Scripts used to carry a trigger themselves; turn those into rules. */
function migrateOldTriggers() {
  const map: Record<string, AutomationEventType> = {
    on_startup: 'app_started',
    on_connect: 'connected',
    on_disconnect: 'disconnected',
  };
  const macro = useMacroStore.getState();
  const old = macro.scripts.filter((s) => s.triggerEvent && map[s.triggerEvent]);
  if (old.length === 0) return;
  for (const s of old) {
    useAutomationStore.getState().saveRule({
      id: crypto.randomUUID(),
      name: s.name,
      enabled: true,
      event: map[s.triggerEvent!],
      action: { type: 'run_script', scriptId: s.id },
    });
    macro.saveScript({ ...s, triggerEvent: null });
  }
}

/** The name of the saved connection behind a connection id. */
export function serverName(connectionId?: string | null): { server: string | null; profileId: string | null } {
  if (!connectionId) return { server: null, profileId: null };
  const st = useConnectionStore.getState();
  const s = st.sessions[connectionId];
  const profileId = s?.profileId ?? null;
  const name = st.profiles.find((p) => p.id === profileId)?.name ?? s?.info.host ?? null;
  return { server: name, profileId };
}
