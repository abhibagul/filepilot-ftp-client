/**
 * How the file lists look: whether dotfiles show (per connection) and which
 * columns each pane has, and how wide they are. Saved across restarts.
 */
import { create } from 'zustand';
import { saveDurable } from './durableStorage';
import type { RemoteEntry } from '../types/file';

export type ColumnId = 'size' | 'modified' | 'perms' | 'owner' | 'group' | 'type';
export type Pane = 'local' | 'remote';

export const COLUMNS: { id: ColumnId; label: string; width: number }[] = [
  { id: 'type', label: 'Type', width: 72 },
  { id: 'size', label: 'Size', width: 80 },
  { id: 'modified', label: 'Modified', width: 144 },
  { id: 'perms', label: 'Permissions', width: 88 },
  { id: 'owner', label: 'Owner', width: 96 },
  { id: 'group', label: 'Group', width: 96 },
];

/** Columns that mean nothing for the Windows disk (no Unix modes or owners). */
export const UNIX_ONLY: ColumnId[] = ['perms', 'owner', 'group'];

export const MIN_WIDTH = 48;
export const MAX_WIDTH = 400;

const DEFAULT_VISIBLE: ColumnId[] = ['size', 'modified', 'perms'];
const KEY = 'filepilot_view_prefs';

interface Saved {
  /** Connections (see `viewKey`) whose dotfiles are hidden. */
  hideDotfiles: string[];
  columns: Record<Pane, ColumnId[]>;
  widths: Record<Pane, Partial<Record<ColumnId, number>>>;
}

interface ViewPrefsState extends Saved {
  showsDotfiles: (key: string) => boolean;
  setShowDotfiles: (key: string, show: boolean) => void;
  toggleColumn: (pane: Pane, id: ColumnId) => void;
  setWidth: (pane: Pane, id: ColumnId, width: number) => void;
  resetColumns: (pane: Pane) => void;
}

const ORDER = COLUMNS.map((c) => c.id);
const known = (ids: unknown): ColumnId[] =>
  Array.isArray(ids) ? ORDER.filter((id) => ids.includes(id)) : [...DEFAULT_VISIBLE];

export function loadViewPrefs(raw: string | null): Saved {
  const fallback: Saved = {
    hideDotfiles: [],
    columns: { local: [...DEFAULT_VISIBLE], remote: [...DEFAULT_VISIBLE] },
    widths: { local: {}, remote: {} },
  };
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return {
      hideDotfiles: Array.isArray(v.hideDotfiles) ? v.hideDotfiles.filter((k: unknown) => typeof k === 'string') : [],
      columns: { local: known(v.columns?.local), remote: known(v.columns?.remote) },
      widths: { local: { ...(v.widths?.local ?? {}) }, remote: { ...(v.widths?.remote ?? {}) } },
    };
  } catch {
    return fallback;
  }
}

const save = (s: Saved) =>
  saveDurable(KEY, JSON.stringify({ hideDotfiles: s.hideDotfiles, columns: s.columns, widths: s.widths }));

export const clampWidth = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

export const useViewPrefs = create<ViewPrefsState>((set, get) => ({
  ...loadViewPrefs(typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)),
  showsDotfiles: (key) => !get().hideDotfiles.includes(key),
  setShowDotfiles: (key, show) => {
    const rest = get().hideDotfiles.filter((k) => k !== key);
    set({ hideDotfiles: show ? rest : [...rest, key] });
    save(get());
  },
  toggleColumn: (pane, id) => {
    const now = get().columns[pane];
    const next = now.includes(id) ? now.filter((c) => c !== id) : ORDER.filter((c) => c === id || now.includes(c));
    set({ columns: { ...get().columns, [pane]: next } });
    save(get());
  },
  setWidth: (pane, id, width) => {
    set({ widths: { ...get().widths, [pane]: { ...get().widths[pane], [id]: clampWidth(width) } } });
    save(get());
  },
  resetColumns: (pane) => {
    set({ columns: { ...get().columns, [pane]: [...DEFAULT_VISIBLE] }, widths: { ...get().widths, [pane]: {} } });
    save(get());
  },
}));

/** A column as a file list draws it. */
export interface ShownColumn {
  id: ColumnId;
  label: string;
  width: number;
}

export function shownColumns(visible: ColumnId[], widths: Partial<Record<ColumnId, number>>, unix: boolean): ShownColumn[] {
  return COLUMNS.filter((c) => visible.includes(c.id) && (unix || !UNIX_ONLY.includes(c.id))).map((c) => ({
    id: c.id,
    label: c.label,
    width: widths[c.id] ?? c.width,
  }));
}

/** Columns given up first when a pane is narrow; Size last. */
const DROP_ORDER: ColumnId[] = ['group', 'owner', 'perms', 'type', 'modified', 'size'];
/** Room the name keeps, at least (px). */
export const MIN_NAME_WIDTH = 140;
/** Icon, padding and gaps of a row besides the columns (px). */
const ROW_CHROME = 48;

/**
 * The columns that fit a pane `available` px wide: the least useful are left
 * out until the name has MIN_NAME_WIDTH. A narrow pane once showed sizes and
 * dates with no names at all.
 */
export function fitColumns(columns: ShownColumn[], available: number): ShownColumn[] {
  if (!available) return columns;
  const gap = 8;
  let kept = columns;
  const need = (cs: ShownColumn[]) => cs.reduce((n, c) => n + c.width + gap, 0) + ROW_CHROME + MIN_NAME_WIDTH;
  for (const id of DROP_ORDER) {
    if (need(kept) <= available) break;
    kept = kept.filter((c) => c.id !== id);
  }
  return kept;
}

/** Names starting with a dot are hidden on Unix systems. */
export const isDotfile = (name: string) => name.startsWith('.') && name !== '.' && name !== '..';

/** Short type label: "Folder", "Link", or the extension ("PHP"). */
export function typeLabel(e: RemoteEntry): string {
  if (e.entry_type === 'directory') return 'Folder';
  if (e.entry_type === 'symlink') return 'Link';
  const dot = e.name.lastIndexOf('.');
  if (dot <= 0 || dot === e.name.length - 1) return 'File';
  return e.name.slice(dot + 1).toUpperCase();
}
