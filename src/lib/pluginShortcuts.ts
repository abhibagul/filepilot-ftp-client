/**
 * Keyboard shortcuts plugins declare in manifest.json: "shortcut" on a
 * command (runs it on what is selected, as the command palette does) or on a
 * panel (shows it in the side panel). Ctrl or Alt and a key, or F1–F12 alone,
 * so typing is never taken. FilePilot's own keys come first; a key the app or
 * an earlier plugin already uses is not taken, and the plugin's page says so.
 */
import { SHORTCUT_GROUPS, isMac } from './shortcuts';

const NAMED: Record<string, string> = { control: 'ctrl', cmd: 'ctrl', command: 'ctrl', meta: 'ctrl', mod: 'ctrl', '⌘': 'ctrl', option: 'alt', '⌥': 'alt', '⇧': 'shift' };
const KEY = /^([a-z0-9]|f([1-9]|1[0-2])|[,./;'[\]\-=`])$/;

/** "Ctrl+Alt+D" → "ctrl+alt+d" (always in the order ctrl, alt, shift, key); null when plugins may not use it. */
export function normalizeShortcut(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean).map((p) => NAMED[p] ?? p);
  if (!parts.length) return null;
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  if (![...mods].every((m) => m === 'ctrl' || m === 'alt' || m === 'shift') || mods.size !== parts.length - 1) return null;
  if (!KEY.test(key)) return null;
  // A letter, digit or mark alone (or with Shift) is typing: a modifier is needed, F-keys excepted.
  if (!mods.has('ctrl') && !mods.has('alt') && !/^f\d+$/.test(key)) return null;
  return [mods.has('ctrl') && 'ctrl', mods.has('alt') && 'alt', mods.has('shift') && 'shift', key].filter(Boolean).join('+');
}

/** The shortcut a key press makes, in normalizeShortcut's form (null for a modifier alone, or AltGr typing). */
export function shortcutOfEvent(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  // AltGr types characters such as @ { } € (Windows reports it as Ctrl+Alt, and often says AltGraph
  // for any Ctrl+Alt, so that flag is no guide): what tells it apart is the character typed.
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(e.key)) key = e.key.toLowerCase();
  else key = e.key.length === 1 ? e.key.toLowerCase() : '';
  if (!key || !KEY.test(key)) return null;
  const ctrl = e.ctrlKey || e.metaKey;
  // Ctrl+Alt that types a character other than its key's own is AltGr on a layout that has one there.
  // (Shift with a digit types its mark: ! @ # …, which is no sign of AltGr.)
  if (ctrl && e.altKey && !e.metaKey && e.key.length === 1 && e.key.toLowerCase() !== key && !(e.shiftKey && /^\d$/.test(key))) return null;
  return [ctrl && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', key].filter(Boolean).join('+');
}

/** How a shortcut is shown: "Ctrl+Alt+D", or "⌘⌥D" on a Mac. */
export function shortcutLabel(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop()!;
  const k = key.length === 1 ? key.toUpperCase() : key.toUpperCase();
  if (isMac) return parts.map((p) => ({ ctrl: '⌘', alt: '⌥', shift: '⇧' })[p] ?? p).join('') + k;
  return [...parts.map((p) => ({ ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' })[p] ?? p), k].join('+');
}

/** The same keys as a list, for the shortcuts list's key caps. */
export const shortcutKeys = (combo: string): string[] => {
  const parts = combo.split('+');
  const key = parts.pop()!;
  return [...parts.map((p) => (isMac ? { ctrl: '⌘', alt: '⌥', shift: '⇧' }[p] : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' }[p]) ?? p), key.toUpperCase()];
};

/** Keys editing and the window keep for themselves, beside those in the shortcuts list. */
const ALWAYS_TAKEN = ['ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+shift+z', 'ctrl+a', 'ctrl+f4', 'alt+f4', 'ctrl+shift+i', 'ctrl+shift+c', 'f12', 'ctrl+r', 'ctrl+shift+r'];

/** Every key FilePilot uses itself, read from its shortcuts list: plugins cannot take them. */
export function appShortcuts(): Set<string> {
  const out = new Set(ALWAYS_TAKEN);
  const token = (t: string) => {
    const x = t.trim();
    if (x === 'Ctrl' || x === '⌘') return 'ctrl';
    if (x === 'Alt') return 'alt';
    if (x === 'Shift') return 'shift';
    if (x === '−') return '-';
    return x.toLowerCase();
  };
  for (const g of SHORTCUT_GROUPS) {
    for (const s of g.items) {
      for (const keys of [s.keys, s.alt]) {
        if (!keys) continue;
        const last = keys[keys.length - 1];
        // "Alt + 1…9": each of them.
        const lasts = /^\d…\d$/.test(last) ? Array.from({ length: Number(last[2]) - Number(last[0]) + 1 }, (_, i) => String(Number(last[0]) + i)) : [last];
        for (const l of lasts) {
          const combo = normalizeShortcut([...keys.slice(0, -1).map(token), token(l)].join('+'));
          if (combo) out.add(combo);
        }
      }
    }
  }
  return out;
}

export interface ShortcutWant {
  /** As written in the manifest. */
  shortcut: string;
  pluginId: string;
  pluginName: string;
  kind: 'command' | 'panel';
  id: string;
  title: string;
}

export interface PluginShortcut extends ShortcutWant {
  /** normalizeShortcut's form; null when the manifest's is not one plugins may use. */
  combo: string | null;
  /** Why it does nothing (FilePilot or another plugin uses the key); null when it works. */
  taken: string | null;
}

/** The shortcuts plugins ask for, in order: the first to ask for a key gets it. */
export function resolveShortcuts(wants: ShortcutWant[], app: Set<string> = appShortcuts()): PluginShortcut[] {
  const owner = new Map<string, ShortcutWant>();
  return wants.map((w) => {
    const combo = normalizeShortcut(w.shortcut);
    if (!combo) return { ...w, combo, taken: 'not a shortcut plugins may use (Ctrl or Alt and a key, or F1–F12)' };
    if (app.has(combo)) return { ...w, combo, taken: `FilePilot uses ${shortcutLabel(combo)}` };
    const first = owner.get(combo);
    if (first) return { ...w, combo, taken: first.pluginId === w.pluginId ? `“${first.title}” uses ${shortcutLabel(combo)}` : `${first.pluginName} uses ${shortcutLabel(combo)}` };
    owner.set(combo, w);
    return { ...w, combo, taken: null };
  });
}
