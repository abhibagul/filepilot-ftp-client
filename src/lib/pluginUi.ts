/**
 * What plugin commands show while they run: a question before they start
 * (ctx.ask), progress with Stop (ctx.progress) and a result window at the end
 * (a command returning a title, figures or details). The plugin describes
 * them; FilePilot draws them in its own look, so a plugin cannot imitate a
 * dialog of the app.
 */
import { create } from 'zustand';
import * as api from './tauri-api';
import { cleanChoices, type SettingChoice } from './pluginSettings';

// ── Asking before a command runs ──────────────────────────────────────────

export type AskFieldType = 'text' | 'textarea' | 'number' | 'select' | 'toggle';

export interface AskField {
  key: string;
  label: string;
  type: AskFieldType;
  default?: string | number | boolean;
  options?: SettingChoice[];
  help?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  required?: boolean;
}

export interface AskForm {
  title: string;
  message?: string;
  /** The button's words ("Resize"). */
  submit: string;
  fields: AskField[];
  /** Fill in what was chosen last time (by this name). */
  remember?: string;
}

export type AskValues = Record<string, string | number | boolean>;

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The form a plugin asked for, checked: at most 20 fields of the known kinds. */
export function cleanAskForm(raw: unknown): AskForm {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const fields: AskField[] = [];
  for (const f of Array.isArray(r.fields) ? r.fields.slice(0, 20) : []) {
    if (!f || typeof f !== 'object') continue;
    const x = f as Record<string, unknown>;
    const key = str(x.key, 64);
    if (!key || !/^[A-Za-z0-9._-]+$/.test(key) || fields.some((y) => y.key === key)) continue;
    const type: AskFieldType = (['text', 'textarea', 'number', 'select', 'toggle'] as const).includes(x.type as AskFieldType) ? (x.type as AskFieldType) : 'text';
    const d = x.default;
    fields.push({
      key,
      label: str(x.label, 120) ?? key,
      type,
      default: typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean' ? d : undefined,
      options: type === 'select' ? cleanChoices(x.options) : undefined,
      help: str(x.help, 300),
      placeholder: str(x.placeholder, 200),
      min: num(x.min),
      max: num(x.max),
      required: x.required === true || undefined,
    });
  }
  const remember = str(r.remember, 64);
  return {
    title: str(r.title, 120) ?? 'Before it starts',
    message: str(r.message, 600),
    submit: str(r.submit, 40) ?? 'Continue',
    fields,
    remember: remember && /^[A-Za-z0-9._-]+$/.test(remember) ? remember : undefined,
  };
}

/** The values to start with: remembered ones (when still valid), else the defaults. */
export function startValues(form: AskForm, remembered: AskValues | null): AskValues {
  const out: AskValues = {};
  for (const f of form.fields) {
    const r = remembered?.[f.key];
    const okRemembered =
      r !== undefined &&
      (f.type === 'toggle' ? typeof r === 'boolean' : f.type === 'number' ? typeof r === 'number' : typeof r === 'string') &&
      (f.type !== 'select' || (f.options ?? []).some((o) => o.value === r));
    if (okRemembered) out[f.key] = r!;
    else if (f.default !== undefined) out[f.key] = f.type === 'number' ? Number(f.default) : f.type === 'toggle' ? !!f.default : String(f.default);
    else out[f.key] = f.type === 'toggle' ? false : f.type === 'number' ? '' : f.type === 'select' ? (f.options?.[0]?.value ?? '') : '';
  }
  return out;
}

/** What is wrong with the values (field key → message); empty when they can be sent. */
export function askProblems(form: AskForm, values: AskValues): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const f of form.fields) {
    const v = values[f.key];
    if (f.type === 'number') {
      if (v === '' || v === undefined) {
        if (f.required) problems[f.key] = 'Needed';
        continue;
      }
      const n = Number(v);
      if (!Number.isFinite(n)) problems[f.key] = 'A number';
      else if (f.min !== undefined && n < f.min) problems[f.key] = `At least ${f.min}`;
      else if (f.max !== undefined && n > f.max) problems[f.key] = `At most ${f.max}`;
    } else if (f.required && f.type !== 'toggle' && !String(v ?? '').trim()) {
      problems[f.key] = 'Needed';
    }
  }
  return problems;
}

/** The values as the plugin gets them: numbers as numbers, toggles as true or false. */
export function finalValues(form: AskForm, values: AskValues): AskValues {
  const out: AskValues = {};
  for (const f of form.fields) {
    const v = values[f.key];
    out[f.key] = f.type === 'number' ? (v === '' || v === undefined ? '' : Number(v)) : f.type === 'toggle' ? !!v : String(v ?? '');
  }
  return out;
}

// ── Results ───────────────────────────────────────────────────────────────

export type ResultStatus = 'ok' | 'warn' | 'error';

export interface PluginOutcome {
  message?: string;
  title?: string;
  status?: ResultStatus;
  stats?: { label: string; value: string }[];
  details?: { text: string; status?: ResultStatus }[];
  link?: { label: string; url: string };
}

const STATUSES: ResultStatus[] = ['ok', 'warn', 'error'];

/** What a step or command reported, cleaned (worker messages are only data). */
export function cleanOutcome(raw: unknown): PluginOutcome {
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'string') return { message: raw.slice(0, 1000) };
  const r = raw as Record<string, unknown>;
  const link = r.link && typeof r.link === 'object' ? (r.link as Record<string, unknown>) : null;
  const url = link && typeof link.url === 'string' && /^https:\/\/\S+$/i.test(link.url) ? link.url : undefined;
  return {
    message: str(r.message, 1000),
    title: str(r.title, 120),
    status: STATUSES.includes(r.status as ResultStatus) ? (r.status as ResultStatus) : undefined,
    stats: Array.isArray(r.stats)
      ? r.stats
          .slice(0, 8)
          .filter((s) => s && typeof s === 'object')
          .map((s) => ({ label: String((s as any).label ?? '').slice(0, 60), value: String((s as any).value ?? '').slice(0, 40) }))
          .filter((s) => s.label || s.value)
      : undefined,
    details: Array.isArray(r.details)
      ? r.details.slice(0, 500).map((d) =>
          d && typeof d === 'object'
            ? { text: String((d as any).text ?? '').slice(0, 400), status: STATUSES.includes((d as any).status) ? ((d as any).status as ResultStatus) : undefined }
            : { text: String(d).slice(0, 400) },
        )
      : undefined,
    link: url ? { label: str(link!.label, 60) ?? 'Open', url } : undefined,
  };
}

/** A result worth a window (more than one line of text). */
export const isRich = (o: PluginOutcome) => !!(o.title || o.stats?.length || o.details?.length || o.link);

// ── The store the dialogs and progress cards draw from ────────────────────

export interface PluginRun {
  id: string;
  pluginId: string;
  pluginName: string;
  title: string;
  done: number;
  total: number;
  text: string;
  stopped: boolean;
}

interface PluginUiState {
  ask: { pluginId: string; pluginName: string; form: AskForm; values: AskValues; resolve: (v: AskValues | null) => void } | null;
  runs: PluginRun[];
  result: (PluginOutcome & { pluginId: string; pluginName: string; heading: string }) | null;
  stopRun: (id: string) => void;
  closeResult: () => void;
}

export const usePluginUi = create<PluginUiState>((set, get) => ({
  ask: null,
  runs: [],
  result: null,
  stopRun: (id) => set({ runs: get().runs.map((r) => (r.id === id ? { ...r, stopped: true, text: 'Stopping…' } : r)) }),
  closeResult: () => set({ result: null }),
}));

const rememberKey = (pluginId: string, name: string) => `plugin:${pluginId}:ask:${name}`;

/** Ask the person; resolves with the values, or null when they cancel. One question at a time. */
export async function askPerson(pluginId: string, pluginName: string, rawForm: unknown): Promise<AskValues | null> {
  const form = cleanAskForm(rawForm);
  if (usePluginUi.getState().ask) throw new Error('Another question is open');
  let remembered: AskValues | null = null;
  if (form.remember) {
    try {
      remembered = JSON.parse((await api.getSetting(rememberKey(pluginId, form.remember))) || 'null');
    } catch {
      remembered = null;
    }
  }
  const answer = await new Promise<AskValues | null>((resolve) =>
    usePluginUi.setState({ ask: { pluginId, pluginName, form, values: startValues(form, remembered), resolve } }),
  );
  usePluginUi.setState({ ask: null });
  if (answer && form.remember) void api.saveSetting(rememberKey(pluginId, form.remember), JSON.stringify(answer)).catch(() => {});
  return answer;
}

export function startRun(run: Omit<PluginRun, 'done' | 'total' | 'text' | 'stopped'>) {
  usePluginUi.setState((s) => ({ runs: [...s.runs.filter((r) => r.id !== run.id), { ...run, done: 0, total: 0, text: '', stopped: false }] }));
}

/** Progress of a run; false once the person pressed Stop. */
export function reportProgress(id: string, done: unknown, total: unknown, text: unknown): boolean {
  const run = usePluginUi.getState().runs.find((r) => r.id === id);
  if (!run) return true;
  if (run.stopped) return false;
  const d = Math.max(0, Number(done) || 0);
  const t = Math.max(0, Number(total) || 0);
  usePluginUi.setState((s) => ({
    runs: s.runs.map((r) => (r.id === id ? { ...r, done: t ? Math.min(d, t) : d, total: t, text: String(text ?? '').slice(0, 200) } : r)),
  }));
  return true;
}

export const runStopped = (id: string) => !!usePluginUi.getState().runs.find((r) => r.id === id)?.stopped;

export function endRun(id: string) {
  usePluginUi.setState((s) => ({ runs: s.runs.filter((r) => r.id !== id) }));
}

export function showResult(pluginId: string, pluginName: string, heading: string, outcome: PluginOutcome) {
  usePluginUi.setState({ result: { ...outcome, pluginId, pluginName, heading } });
}
