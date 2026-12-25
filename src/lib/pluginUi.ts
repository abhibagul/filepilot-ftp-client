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

export type AskFieldType = 'text' | 'textarea' | 'number' | 'select' | 'toggle' | 'range';

/** A choice of a "select" field; `hint` is a second line (e.g. "1600 px"). */
export interface AskChoice extends SettingChoice {
  hint?: string;
}

export interface AskField {
  key: string;
  label: string;
  type: AskFieldType;
  default?: string | number | boolean;
  options?: AskChoice[];
  help?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  /** For "range" (default 1). */
  step?: number;
  /** After a number, e.g. "px" or "%". */
  unit?: string;
  required?: boolean;
  /** How a "select" looks: a list (default), tiles with hints, or a row of buttons. */
  style?: 'list' | 'cards' | 'buttons';
  /** Half the width, beside another half one. */
  half?: boolean;
  /** Shown only while another field has one of these values. */
  showIf?: { key: string; is: Array<string | number | boolean> };
  /** Under "More options", closed at first. */
  more?: boolean;
}

export interface AskForm {
  title: string;
  message?: string;
  /** Short facts under the title, e.g. the file's name, pixels and size. */
  facts?: string[];
  /** The button's words ("Resize"). */
  submit: string;
  fields: AskField[];
  /** Fill in what was chosen last time (by this name). */
  remember?: string;
}

export type AskValues = Record<string, string | number | boolean>;

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const TYPES: AskFieldType[] = ['text', 'textarea', 'number', 'select', 'toggle', 'range'];
const STYLES = ['list', 'cards', 'buttons'] as const;

function cleanShowIf(raw: unknown): AskField['showIf'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const key = str(r.key, 64);
  const list = (Array.isArray(r.is) ? r.is : [r.is]).filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').slice(0, 20) as Array<string | number | boolean>;
  return key && list.length ? { key, is: list } : undefined;
}

/** The form a plugin asked for, checked: at most 20 fields of the known kinds. */
export function cleanAskForm(raw: unknown): AskForm {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const fields: AskField[] = [];
  for (const f of Array.isArray(r.fields) ? r.fields.slice(0, 20) : []) {
    if (!f || typeof f !== 'object') continue;
    const x = f as Record<string, unknown>;
    const key = str(x.key, 64);
    if (!key || !/^[A-Za-z0-9._-]+$/.test(key) || fields.some((y) => y.key === key)) continue;
    const type: AskFieldType = TYPES.includes(x.type as AskFieldType) ? (x.type as AskFieldType) : 'text';
    const d = x.default;
    const hints = new Map(
      (Array.isArray(x.options) ? x.options : [])
        .filter((o) => o && typeof o === 'object' && typeof (o as any).hint === 'string')
        .map((o) => [String((o as any).value ?? ''), String((o as any).hint).slice(0, 60)] as const),
    );
    const style = STYLES.includes(x.style as (typeof STYLES)[number]) ? (x.style as AskField['style']) : undefined;
    const min = num(x.min);
    const max = num(x.max);
    fields.push({
      key,
      label: str(x.label, 120) ?? key,
      type,
      default: typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean' ? d : undefined,
      options: type === 'select' ? cleanChoices(x.options).map((o) => (hints.get(o.value) ? { ...o, hint: hints.get(o.value) } : o)) : undefined,
      help: str(x.help, 300),
      placeholder: str(x.placeholder, 200),
      // A slider needs both ends.
      min: type === 'range' ? (min ?? 0) : min,
      max: type === 'range' ? (max ?? 100) : max,
      step: type === 'range' ? (num(x.step) && num(x.step)! > 0 ? num(x.step) : 1) : undefined,
      unit: type === 'number' || type === 'range' ? str(x.unit, 8) : undefined,
      required: x.required === true || undefined,
      style: type === 'select' && style !== 'list' ? style : undefined,
      half: x.half === true || undefined,
      showIf: cleanShowIf(x.showIf),
      more: x.more === true || undefined,
    });
  }
  const remember = str(r.remember, 64);
  const facts = Array.isArray(r.facts) ? r.facts.map((v) => str(typeof v === 'number' ? String(v) : v, 80)).filter((v): v is string => !!v).slice(0, 6) : [];
  return {
    title: str(r.title, 120) ?? 'Before it starts',
    message: str(r.message, 600),
    facts: facts.length ? facts : undefined,
    submit: str(r.submit, 40) ?? 'Continue',
    fields,
    remember: remember && /^[A-Za-z0-9._-]+$/.test(remember) ? remember : undefined,
  };
}

/** Whether a field shows with these values (its showIf, if any, holds). */
export function fieldShown(form: AskForm, f: AskField, values: AskValues): boolean {
  if (!f.showIf) return true;
  const other = form.fields.find((x) => x.key === f.showIf!.key);
  if (!other || !fieldShown(form, other, values)) return !other;
  const v = values[other.key];
  return f.showIf.is.some((x) => x === v || String(x) === String(v));
}

/** The values to start with: remembered ones (when still valid), else the defaults. */
export function startValues(form: AskForm, remembered: AskValues | null): AskValues {
  const out: AskValues = {};
  for (const f of form.fields) {
    const r = remembered?.[f.key];
    const okRemembered =
      r !== undefined &&
      (f.type === 'toggle' ? typeof r === 'boolean' : f.type === 'number' || f.type === 'range' ? typeof r === 'number' : typeof r === 'string') &&
      (f.type !== 'select' || (f.options ?? []).some((o) => o.value === r));
    if (okRemembered) out[f.key] = r!;
    else if (f.default !== undefined) out[f.key] = f.type === 'number' || f.type === 'range' ? Number(f.default) : f.type === 'toggle' ? !!f.default : String(f.default);
    else out[f.key] = f.type === 'toggle' ? false : f.type === 'range' ? (f.min ?? 0) : f.type === 'number' ? '' : f.type === 'select' ? (f.options?.[0]?.value ?? '') : '';
  }
  return out;
}

/** What is wrong with the values (field key → message); empty when they can be sent. */
export function askProblems(form: AskForm, values: AskValues): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const f of form.fields) {
    // A hidden field is not filled in: nothing to say about it.
    if (!fieldShown(form, f, values)) continue;
    const v = values[f.key];
    if (f.type === 'number' || f.type === 'range') {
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
    out[f.key] = f.type === 'number' || f.type === 'range' ? (v === '' || v === undefined ? '' : Number(v)) : f.type === 'toggle' ? !!v : String(v ?? '');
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

/** A quick pick (FilePilotAPI.ui.pick): one of a list, found by typing. */
export interface PickItem {
  id: string;
  title: string;
  sub?: string;
  icon?: string;
}
export interface PickRequest {
  pluginId: string;
  pluginName: string;
  placeholder: string;
  items: PickItem[];
  resolve: (id: string | null) => void;
}

/** A plugin's list for a quick pick, cleaned: at most 2,000 items, words as text. */
export function cleanPick(raw: unknown): { placeholder: string; items: PickItem[] } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (v === undefined || v === null ? '' : String(v).slice(0, max));
  const items = (Array.isArray(o.items) ? o.items : [])
    .slice(0, 2000)
    .map((x, i) => {
      const it = (x && typeof x === 'object' ? x : { title: x }) as Record<string, unknown>;
      return { id: str(it.id ?? it.title ?? i, 300), title: str(it.title ?? it.label ?? it.id, 200), sub: it.sub ? str(it.sub, 200) : undefined, icon: it.icon ? str(it.icon, 40) : undefined };
    })
    .filter((x) => x.title);
  return { placeholder: str(o.placeholder, 120) || 'Type to find', items };
}

/** Choose one of a list; null when the person closes it. One at a time. */
export async function pickOne(pluginId: string, pluginName: string, raw: unknown): Promise<string | null> {
  if (usePluginUi.getState().pick || usePluginUi.getState().ask) throw new Error('Another question is open');
  const { placeholder, items } = cleanPick(raw);
  if (!items.length) return null;
  const id = await new Promise<string | null>((resolve) => usePluginUi.setState({ pick: { pluginId, pluginName, placeholder, items, resolve } }));
  usePluginUi.setState({ pick: null });
  return id;
}

interface PluginUiState {
  ask: { pluginId: string; pluginName: string; form: AskForm; values: AskValues; resolve: (v: AskValues | null) => void } | null;
  pick: PickRequest | null;
  runs: PluginRun[];
  result: (PluginOutcome & { pluginId: string; pluginName: string; heading: string }) | null;
  stopRun: (id: string) => void;
  closeResult: () => void;
}

export const usePluginUi = create<PluginUiState>((set, get) => ({
  ask: null,
  pick: null,
  runs: [],
  result: null,
  stopRun: (id) => set({ runs: get().runs.map((r) => (r.id === id ? { ...r, stopped: true, text: 'Stopping…' } : r)) }),
  closeResult: () => set({ result: null }),
}));

const rememberKey = (pluginId: string, name: string) => `plugin:${pluginId}:ask:${name}`;

/** Ask the person; resolves with the values, or null when they cancel. One question at a time. */
export async function askPerson(pluginId: string, pluginName: string, rawForm: unknown): Promise<AskValues | null> {
  const form = cleanAskForm(rawForm);
  if (usePluginUi.getState().ask || usePluginUi.getState().pick) throw new Error('Another question is open');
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
