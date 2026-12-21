/**
 * Plugin settings: what a plugin declares (in manifest.json or with
 * FilePilotAPI.registerSetting), checked and tidied, and where the values are
 * kept. Settings of type "password" live in the system keychain (encrypted
 * with the master password when there is one); the others in the settings
 * database under `plugin:<id>:<key>`.
 */
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';

/** "program": a program's path, with Browse (e.g. where PuTTY is when it is not found). */
export type SettingType = 'text' | 'password' | 'number' | 'boolean' | 'select' | 'textarea' | 'program';
const TYPES: SettingType[] = ['text', 'password', 'number', 'boolean', 'select', 'textarea', 'program'];

export interface SettingChoice {
  value: string;
  label: string;
}

export interface RegisteredSetting {
  pluginId: string;
  key: string;
  label: string;
  type: SettingType;
  default?: unknown;
  /** A sentence under the field. */
  help?: string;
  placeholder?: string;
  /** "Create a token" and where (https only). */
  link?: { label: string; url: string };
  /** Must be filled in: the plugin says "Finish setting up" until it is. */
  required?: boolean;
  /** A heading the field goes under (fields of one group stay together). */
  group?: string;
  /** For "select": the choices, or none when the plugin fills them in (dynamicOptions). */
  options?: SettingChoice[];
  /** The plugin gives the choices when the form opens (e.g. your Cloudflare sites). */
  dynamicOptions?: boolean;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined) || undefined;

/** Choices as the plugin gave them, cleaned (at most 500). */
export function cleanChoices(raw: unknown): SettingChoice[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 500)
    .map((o) =>
      typeof o === 'string' ? { value: o, label: o } : o && typeof o === 'object' ? { value: String((o as any).value ?? ''), label: String((o as any).label ?? (o as any).value ?? '') } : null,
    )
    .filter((o): o is SettingChoice => !!o && o.value !== '')
    .map((o) => ({ value: o.value.slice(0, 500), label: o.label.slice(0, 200) }));
}

/** A setting as declared, checked: unknown types become text, links must be https. */
export function normalizeSetting(pluginId: string, raw: Record<string, unknown>): RegisteredSetting | null {
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key || key.length > 64 || !/^[A-Za-z0-9._-]+$/.test(key)) return null;
  const type = TYPES.includes(raw.type as SettingType) ? (raw.type as SettingType) : 'text';
  const link = raw.link && typeof raw.link === 'object' ? (raw.link as Record<string, unknown>) : null;
  const url = link && typeof link.url === 'string' && /^https:\/\/[^\s]+$/i.test(link.url) ? link.url : undefined;
  const options = type === 'select' ? cleanChoices(raw.options) : undefined;
  return {
    pluginId,
    key,
    label: text(raw.label, 120) ?? key,
    type,
    default: raw.default === null ? undefined : raw.default,
    help: text(raw.help, 400),
    placeholder: text(raw.placeholder, 200),
    link: url ? { label: text(link!.label, 60) ?? 'Learn more', url } : undefined,
    required: raw.required === true || undefined,
    group: text(raw.group, 60),
    options,
    dynamicOptions: type === 'select' && raw.dynamicOptions === true ? true : undefined,
  };
}

const dbKey = (pluginId: string, key: string) => `plugin:${pluginId}:${key}`;

/** A saved value (null: never saved). Secrets come from the keychain. */
export async function readSetting(pluginId: string, key: string, type?: SettingType): Promise<string | null> {
  if (type === 'password') return (await invoke<string | null>('get_plugin_secret', { pluginId, key })) ?? null;
  return (await invoke<string | null>('get_setting', { key: dbKey(pluginId, key) })) ?? null;
}

export async function writeSetting(pluginId: string, key: string, value: string, type?: SettingType): Promise<void> {
  if (type === 'password') await invoke('set_plugin_secret', { pluginId, key, value });
  else await invoke('save_setting', { key: dbKey(pluginId, key), value });
  useSetupState.getState().invalidate(pluginId);
}

/** The value a setting has: saved, else its default, else empty. */
export async function settingValue(s: RegisteredSetting): Promise<string> {
  const saved = await readSetting(s.pluginId, s.key, s.type).catch(() => null);
  if (saved !== null) return saved;
  return s.default === undefined || s.default === null ? '' : String(s.default);
}

/** Required settings of a plugin still empty, by label. */
export async function missingSettings(settings: RegisteredSetting[]): Promise<string[]> {
  const missing: string[] = [];
  for (const s of settings) {
    if (!s.required || s.type === 'boolean') continue;
    if (!(await settingValue(s)).trim()) missing.push(s.label);
  }
  return missing;
}

/**
 * Which plugins still need setting up (required settings empty), for their
 * page and their row in the Plugins view. Worked out again when a setting is
 * saved or registered.
 */
interface SetupState {
  missing: Record<string, string[] | undefined>;
  invalidate: (pluginId: string) => void;
  check: (pluginId: string, settings: RegisteredSetting[]) => Promise<void>;
}

export const useSetupState = create<SetupState>((set, get) => ({
  missing: {},
  invalidate: (pluginId) => set((s) => ({ missing: { ...s.missing, [pluginId]: undefined } })),
  check: async (pluginId, settings) => {
    const list = await missingSettings(settings.filter((s) => s.pluginId === pluginId));
    const before = get().missing[pluginId];
    if (!before || before.join('\n') !== list.join('\n')) set((s) => ({ missing: { ...s.missing, [pluginId]: list } }));
  },
}));

/** What a plugin's Test reported. */
export interface CheckResult {
  ok: boolean;
  message: string;
  details: string[];
}

/** A plugin's check result, cleaned (a thrown error is a failed check). */
export function cleanCheck(raw: unknown): CheckResult {
  if (typeof raw === 'string') return { ok: true, message: raw.slice(0, 500), details: [] };
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    ok: r.ok !== false,
    message: (typeof r.message === 'string' ? r.message : r.ok === false ? 'Something is not right' : 'Everything works').slice(0, 500),
    details: Array.isArray(r.details) ? r.details.slice(0, 30).map((d) => String(d).slice(0, 300)) : [],
  };
}
