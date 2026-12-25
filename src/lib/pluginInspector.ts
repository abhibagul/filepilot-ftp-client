/**
 * The inspector on a plugin's page (FilePilot 0.9.1): each call the plugin makes to FilePilot, and each thing
 * FilePilot asks of it (a panel drawn, an action, a step, an event), with how long it took and how it ended.
 * Recorded for plugins being developed, and for any plugin while its inspector is open; the last 500 each.
 * Secrets never show: a secret's value is written as ••••.
 */
import { create } from 'zustand';

export type InspectKind = 'call' | 'ctx' | 'panel' | 'step' | 'command' | 'event' | 'connection' | 'other';

export interface InspectEntry {
  seq: number;
  /** When it started (ms since 1970). */
  at: number;
  kind: InspectKind;
  name: string;
  /** Its arguments in one short line. */
  summary: string;
  /** Its arguments in full (JSON, cut at 4 KB). */
  args: string;
  ms: number | null;
  ok: boolean | null;
  error?: string;
  /** Its answer in one short line. */
  result?: string;
  /** Where in the plugin's code (the inspector open). */
  where?: string[];
}

interface InspectorState {
  entries: Record<string, InspectEntry[]>;
  /** Plugins whose inspector is open. */
  open: Record<string, number>;
  paused: Record<string, boolean>;
  clear: (pluginId: string) => void;
  setPaused: (pluginId: string, paused: boolean) => void;
}

export const useInspector = create<InspectorState>((set) => ({
  entries: {},
  open: {},
  paused: {},
  clear: (pluginId) => set((s) => ({ entries: { ...s.entries, [pluginId]: [] } })),
  setPaused: (pluginId, paused) => set((s) => ({ paused: { ...s.paused, [pluginId]: paused } })),
}));

const KEEP = 500;
let seq = 0;
/** Plugins being developed: always recorded. */
const developing = new Set<string>();
export const markDeveloping = (pluginId: string, on: boolean) => (on ? developing.add(pluginId) : developing.delete(pluginId));

export const recording = (pluginId: string) => (developing.has(pluginId) || !!useInspector.getState().open[pluginId]) && !useInspector.getState().paused[pluginId];

const SECRET_CALLS = new Set(['getSecret', 'saveSecret', 'ctx.secret']);

/** Arguments as text: bytes counted, secrets hidden, long text cut. */
export function describeArgs(name: string, args: unknown): string {
  try {
    const text = JSON.stringify(args, (_k, v) => {
      if (v instanceof Uint8Array) return `‹${v.length.toLocaleString('en')} bytes›`;
      if (typeof v === 'string' && v.length > 300) return `${v.slice(0, 300)}… (${v.length.toLocaleString('en')} characters)`;
      return v;
    });
    if (name === 'saveSecret' && Array.isArray(args)) return JSON.stringify([args[0], '••••']);
    return (text ?? '').slice(0, 4000);
  } catch {
    return '…';
  }
}

const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Runs `work`, and records it if the plugin is recorded. */
export async function timed<T>(pluginId: string, kind: InspectKind, name: string, args: unknown, work: () => Promise<T>, where?: string[]): Promise<T> {
  if (!recording(pluginId)) return work();
  const argText = describeArgs(name, args);
  const entry: InspectEntry = { seq: ++seq, at: Date.now(), kind, name, summary: short(argText.replace(/^\[|\]$/g, '')), args: argText, ms: null, ok: null, where };
  push(pluginId, entry);
  const t0 = performance.now();
  try {
    const value = await work();
    finish(pluginId, entry.seq, { ms: Math.round(performance.now() - t0), ok: true, result: SECRET_CALLS.has(name) ? '••••' : short(describeArgs(name, value ?? null), 300) });
    return value;
  } catch (err) {
    finish(pluginId, entry.seq, { ms: Math.round(performance.now() - t0), ok: false, error: String((err as Error)?.message ?? err).slice(0, 2000) });
    throw err;
  }
}

function push(pluginId: string, entry: InspectEntry) {
  useInspector.setState((s) => ({ entries: { ...s.entries, [pluginId]: [...(s.entries[pluginId] ?? []), entry].slice(-KEEP) } }));
}
function finish(pluginId: string, at: number, more: Partial<InspectEntry>) {
  useInspector.setState((s) => ({ entries: { ...s.entries, [pluginId]: (s.entries[pluginId] ?? []).map((e) => (e.seq === at ? { ...e, ...more } : e)) } }));
}

/** What FilePilot asks of a plugin, by kind. */
export function requestKind(method: string): InspectKind {
  if (method.startsWith('panel_') || method.startsWith('folder_view_')) return 'panel';
  if (method === 'step_run') return 'step';
  if (method === 'command_run' || method === 'preview_render') return 'command';
  if (method === 'app_event' || method === 'decorate' || method.startsWith('uploads')) return 'event';
  if (['connect', 'disconnect', 'list_dir', 'read_file', 'write_file_start', 'write_chunk', 'stat', 'mkdir', 'rmdir', 'delete_file', 'rename', 'connection_action'].includes(method)) return 'connection';
  return 'other';
}
