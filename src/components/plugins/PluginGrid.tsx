/**
 * A spreadsheet in a plugin's panel (<fp-grid data-grid="id"> in its HTML,
 * the data in render()'s `grids`). The app draws and runs it: select, drag a
 * range, type or double-click to edit, fill down, copy and paste, undo, a
 * right-click menu, column widths, the whole value of a cell. Changes wait
 * here until Save, then go to the plugin as one action ("grid-save").
 * Plugins cannot run scripts in their panels, so this is how they get one.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useModalStore } from '../../stores/modalStore';
import { jsonProblem, readable } from './gridValues';
import { ReadableTree, RowForm } from './GridPanels';

export type GridValue = null | boolean | number | string | { $bytes: string; size: number } | { $text: string; size: number };

export interface GridColumn {
  name: string;
  type?: string;
  /** Part of the row's key (a mark in the header). */
  key?: boolean;
  align?: 'left' | 'right';
  mono?: boolean;
  width?: number;
  readOnly?: boolean;
  /** May be empty (NULL): offered in a list's choices. */
  nullable?: boolean;
  /** How a cell is edited; found from the type when not given. */
  editor?: EditorKind;
  /** Choices (ENUM values, or the rows of a small table another column points to). */
  options?: Array<{ value: string; label: string }>;
  /** Points to a row of another table: a ↗ link (action grid-ref). */
  ref?: string;
}

export type EditorKind = 'text' | 'number' | 'bool' | 'date' | 'datetime' | 'time' | 'json' | 'long' | 'select';

/** How a column's cells are edited. */
export function editorOf(c: GridColumn): EditorKind {
  if (c.editor) return c.editor;
  if (c.options && c.options.length) return 'select';
  const t = (c.type || '').toLowerCase();
  if (/^(bool|boolean)\b|^tinyint\(1\)/.test(t)) return 'bool';
  if (/^date$/.test(t)) return 'date';
  if (/datetime|timestamp/.test(t)) return 'datetime';
  if (/^time\b/.test(t)) return 'time';
  if (/json/.test(t)) return 'json';
  if (/text|clob/.test(t)) return 'long';
  if (/int|decimal|numeric|float|double|real|serial/.test(t)) return 'number';
  return 'text';
}

const EDITORS: EditorKind[] = ['text', 'number', 'bool', 'date', 'datetime', 'time', 'json', 'long', 'select'];
/** "2026-12-22 10:11:12" ↔ "2026-12-22T10:11:12" (a datetime-local input). */
const toLocal = (s: string) => s.replace(' ', 'T').slice(0, 19);
const fromLocal = (s: string) => (s.length === 16 ? `${s}:00` : s).replace('T', ' ');

export interface GridSpec {
  columns: GridColumn[];
  rows: GridValue[][];
  /** Changes when the rows are new (another page, after a save): changes waiting are dropped then. */
  version: string;
  editable: boolean;
  insert: boolean;
  delete: boolean;
  sort: { column: number; dir: 'asc' | 'desc' } | null;
  /** The number of the first row (a later page starts further on). */
  firstRow: number;
  empty: string;
  /** What the plugin says the changes will do (after "Show SQL"): shown under them. */
  preview: string | null;
  /** Asked before saving (e.g. a production server). */
  confirmSave: string | null;
  /** Asked before saving when rows are deleted (e.g. other tables' rows go with them). */
  confirmDelete: string | null;
  /** "Show only rows like this" in the menu (action grid-filter). */
  filterable: boolean;
  status: string;
  /** Pages: shown in the status line; ‹ › and the page size go to the plugin (grid-page, grid-size). */
  pager: { text: string; prev: boolean; next: boolean; size: number; sizes: number[] } | null;
}

const MAX_ROWS = 5000;
const MAX_COLS = 200;

function cleanValue(v: unknown): GridValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean' || typeof v === 'number') return Number.isFinite(v as number) || typeof v === 'boolean' ? (v as boolean | number) : String(v);
  if (typeof v === 'string') return v.length > 1_000_000 ? { $text: v.slice(0, 262_144), size: v.length } : v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.$bytes === 'string') return { $bytes: o.$bytes.slice(0, 1_400_000), size: Number(o.size) || 0 };
    if (typeof o.$text === 'string') return { $text: o.$text.slice(0, 262_144), size: Number(o.size) || 0 };
  }
  return String(v);
}

/** A plugin's grid, checked and cut to size. */
export function cleanGridSpec(raw: unknown): GridSpec {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const columns = (Array.isArray(o.columns) ? o.columns : []).slice(0, MAX_COLS).map((c) => {
    const x = (c && typeof c === 'object' ? c : { name: c }) as Record<string, unknown>;
    const width = Number(x.width);
    return {
      name: String(x.name ?? '').slice(0, 200),
      type: x.type === undefined ? undefined : String(x.type).slice(0, 80),
      key: x.key === true,
      align: x.align === 'right' ? ('right' as const) : x.align === 'left' ? ('left' as const) : undefined,
      mono: x.mono === true,
      width: width >= 40 && width <= 2000 ? width : undefined,
      readOnly: x.readOnly === true,
      nullable: x.nullable === true,
      editor: EDITORS.includes(x.editor as EditorKind) ? (x.editor as EditorKind) : undefined,
      options: Array.isArray(x.options)
        ? x.options.slice(0, 500).map((o) => (o && typeof o === 'object' ? { value: String((o as Record<string, unknown>).value ?? ''), label: String((o as Record<string, unknown>).label ?? (o as Record<string, unknown>).value ?? '') } : { value: String(o), label: String(o) }))
        : undefined,
      ref: typeof x.ref === 'string' && x.ref ? x.ref.slice(0, 200) : undefined,
    };
  });
  const rows = (Array.isArray(o.rows) ? o.rows : []).slice(0, MAX_ROWS).map((r) => columns.map((_, i) => cleanValue(Array.isArray(r) ? r[i] : null)));
  const sort = o.sort && typeof o.sort === 'object' ? (o.sort as Record<string, unknown>) : null;
  return {
    columns,
    rows,
    version: String(o.version ?? ''),
    editable: o.editable === true,
    insert: o.insert === true,
    delete: o.delete === true,
    sort: sort && Number.isInteger(sort.column) ? { column: Number(sort.column), dir: sort.dir === 'desc' ? 'desc' : 'asc' } : null,
    firstRow: Math.max(1, Math.floor(Number(o.firstRow) || 1)),
    empty: String(o.empty ?? 'No rows').slice(0, 300),
    preview: typeof o.preview === 'string' ? o.preview.slice(0, 200_000) : null,
    confirmSave: typeof o.confirmSave === 'string' && o.confirmSave ? o.confirmSave.slice(0, 500) : null,
    confirmDelete: typeof o.confirmDelete === 'string' && o.confirmDelete ? o.confirmDelete.slice(0, 500) : null,
    filterable: o.filterable === true,
    status: String(o.status ?? '').slice(0, 200),
    pager: (() => {
      const p = o.pager && typeof o.pager === 'object' ? (o.pager as Record<string, unknown>) : null;
      if (!p) return null;
      const sizes = (Array.isArray(p.sizes) ? p.sizes : []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 50_000).slice(0, 8);
      return { text: String(p.text ?? '').slice(0, 120), prev: p.prev === true, next: p.next === true, size: Number(p.size) || 0, sizes };
    })(),
  };
}

// ── Changes waiting (kept while the panel is drawn again) ────────────────

export interface Pending {
  version: string;
  /** "row:column" of the rows given → the new value. */
  edits: Record<string, GridValue>;
  /** New rows: a value per column, undefined where the database's default applies. */
  inserts: (GridValue | undefined)[][];
  deletes: number[];
}

const pendingStore = new Map<string, Pending>();
/** The cell panel's height: one choice for every grid, kept across restarts. */
const CELL_HEIGHT_KEY = 'fp.gridCellHeight';
export const CELL_HEIGHT = { initial: 128, min: 72, step: 16 };
function savedCellHeight(): number {
  try {
    const v = Number(localStorage.getItem(CELL_HEIGHT_KEY));
    return v >= CELL_HEIGHT.min ? v : CELL_HEIGHT.initial;
  } catch {
    return CELL_HEIGHT.initial;
  }
}

/** Column widths, the selection and the cell panel: kept while the panel is drawn again. */
const uiStore = new Map<string, { widths?: Record<string, number>; sel?: Sel | null; version?: string; showCell?: boolean; zoom?: number; view?: 'grid' | 'form' }>();
/** The zoom last chosen: a new grid starts with it, as in a spreadsheet program. */
let lastZoom = 1;
const ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export function nextZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOMS.find((x) => x > z + 0.001) ?? ZOOMS[ZOOMS.length - 1];
  return [...ZOOMS].reverse().find((x) => x < z - 0.001) ?? ZOOMS[0];
}
const empty = (version: string): Pending => ({ version, edits: {}, inserts: [], deletes: [] });

export function pendingCount(p: Pending): number {
  return Object.keys(p.edits).length + p.inserts.length + p.deletes.length;
}

/** The changes as the plugin gets them (values.changes, JSON). */
export function changesOf(p: Pending) {
  const byRow = new Map<number, Record<string, GridValue>>();
  for (const [k, v] of Object.entries(p.edits)) {
    const [r, c] = k.split(':').map(Number);
    if (p.deletes.includes(r)) continue;
    if (!byRow.has(r)) byRow.set(r, {});
    byRow.get(r)![c] = v;
  }
  return {
    // The rows these changes are of: a plugin refuses them if it has read other rows since.
    version: p.version,
    updates: [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([row, values]) => ({ row, values })),
    inserts: p.inserts.map((vals) => ({ values: Object.fromEntries(vals.map((v, c) => [c, v]).filter(([, v]) => v !== undefined)) })),
    deletes: [...p.deletes].sort((a, b) => a - b),
  };
}

// ── Showing values ────────────────────────────────────────────────────────

function sizeText(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}

function shown(v: GridValue | undefined): { text: string; kind: 'null' | 'num' | 'text' | 'bin' | 'long' | 'default' } {
  if (v === undefined) return { text: 'default', kind: 'default' };
  if (v === null) return { text: 'NULL', kind: 'null' };
  if (typeof v === 'number') return { text: String(v), kind: 'num' };
  if (typeof v === 'boolean') return { text: v ? 'true' : 'false', kind: 'num' };
  if (typeof v === 'object' && '$bytes' in v) return { text: `binary · ${sizeText(v.size)}`, kind: 'bin' };
  if (typeof v === 'object' && '$text' in v) return { text: v.$text.slice(0, 300), kind: 'long' };
  return { text: (v as string).length > 300 ? (v as string).slice(0, 300) : (v as string), kind: 'text' };
}

const editableValue = (v: GridValue | undefined) => !(v !== null && typeof v === 'object');
const asText = (v: GridValue | undefined) => (v === null || v === undefined ? '' : typeof v === 'object' ? ('$text' in v ? v.$text : '') : String(v));

/** What was typed, as the column's kind of value: a number stays a number. */
function typed(draft: string, before: GridValue | undefined): GridValue {
  if (typeof before === 'number' && draft.trim() !== '' && !Number.isNaN(Number(draft))) return Number(draft);
  if (typeof before === 'boolean' && /^(true|false)$/i.test(draft.trim())) return draft.trim().toLowerCase() === 'true';
  return draft;
}

function defaultWidth(c: GridColumn): number {
  if (c.width) return c.width;
  const t = (c.type || '').toLowerCase();
  // Room for the header: its name in capitals and its type.
  const head = Math.round((c.name.length * 8.2 + (c.type || '').length * 6.6) + 52);
  const body = /int|serial|numeric|decimal|float|double|real|bool|bit/.test(t) ? 96 : /date|time/.test(t) ? 172 : /text|json|blob|bytea|clob/.test(t) ? 320 : 180;
  return Math.min(420, Math.max(body, head));
}

// ── The grid ──────────────────────────────────────────────────────────────

interface Sel {
  r: number;
  c: number;
  r2: number;
  c2: number;
}
const rectOf = (s: Sel) => ({ r1: Math.min(s.r, s.r2), r2: Math.max(s.r, s.r2), c1: Math.min(s.c, s.c2), c2: Math.max(s.c, s.c2) });

export function PluginGrid({
  spec,
  storeKey,
  title,
  onAction,
}: {
  spec: GridSpec;
  /** Where its changes wait (plugin, panel, place, grid). */
  storeKey: string;
  title: string;
  onAction: (action: string, values: Record<string, string>) => Promise<void>;
}) {
  const cols = spec.columns;
  const base = spec.rows;
  const [pending, setPendingState] = useState<Pending>(() => {
    const p = pendingStore.get(storeKey);
    return p && p.version === spec.version ? p : empty(spec.version);
  });
  const undo = useRef<Pending[]>([]);
  const setPending = useCallback(
    (next: Pending, keepUndo = true) => {
      setPendingState((prev) => {
        if (keepUndo) undo.current = [...undo.current.slice(-49), prev];
        pendingStore.set(storeKey, next);
        return next;
      });
    },
    [storeKey],
  );
  // New rows from the plugin (another page, after saving): what waited goes.
  useEffect(() => {
    if (pending.version !== spec.version) {
      undo.current = [];
      const fresh = empty(spec.version);
      pendingStore.set(storeKey, fresh);
      setPendingState(fresh);
      setSel(null);
      setEditing(null);
    }
  }, [spec.version, pending.version, storeKey]);

  const total = base.length + pending.inserts.length;
  const valueAt = useCallback(
    (r: number, c: number): GridValue | undefined => {
      if (r >= base.length) return pending.inserts[r - base.length]?.[c];
      const k = `${r}:${c}`;
      return k in pending.edits ? pending.edits[k] : base[r]?.[c] ?? null;
    },
    [base, pending],
  );
  const canEdit = (r: number, c: number) => spec.editable && !cols[c]?.readOnly && !pending.deletes.includes(r) && editableValue(r < base.length ? base[r][c] : undefined);

  const ui = uiStore.get(storeKey) ?? {};
  const colKey = cols.map((c) => c.name).join('|');
  const [widths, setWidths] = useState<number[]>(() => cols.map((c) => ui.widths?.[c.name] ?? defaultWidth(c)));
  useEffect(() => setWidths(cols.map((c) => (uiStore.get(storeKey)?.widths ?? {})[c.name] ?? defaultWidth(c))), [colKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sel, setSel] = useState<Sel | null>(() => (ui.version === spec.version ? ui.sel ?? null : null));
  const [editing, setEditingState] = useState<{ r: number; c: number } | null>(null);
  // The cell being edited, at once (Enter and the box closing must not both save it).
  const editRef = useRef<{ r: number; c: number } | null>(null);
  const setEditing = (v: { r: number; c: number } | null) => {
    editRef.current = v;
    setEditingState(v);
  };
  const [draft, setDraft] = useState('');
  const [fillTo, setFillTo] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [showCell, setShowCell] = useState(ui.showCell ?? true);
  const [cellHeight, setCellHeightRaw] = useState(savedCellHeight);
  const gridRef = useRef<HTMLDivElement>(null);
  /** Within bounds: at least a few lines, and the rows keep 120 px of the grid. */
  const setCellHeight = (h: number | null) => {
    const room = gridRef.current ? gridRef.current.clientHeight - 120 : Infinity;
    const next = h === null ? CELL_HEIGHT.initial : Math.round(Math.max(CELL_HEIGHT.min, Math.min(room > CELL_HEIGHT.min ? room : Infinity, h)));
    setCellHeightRaw(next);
    try {
      if (h === null) localStorage.removeItem(CELL_HEIGHT_KEY);
      else localStorage.setItem(CELL_HEIGHT_KEY, String(next));
    } catch {
      // Storage off: kept until the grid is drawn again.
    }
  };
  /** Drag the cell panel's top edge: up makes it taller. */
  const startCellResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const startY = e.clientY;
    const startH = cellHeight;
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add('fp-resizing');
    const move = (m: PointerEvent) => setCellHeight(startH + (startY - m.clientY));
    const up = () => {
      handle.classList.remove('fp-resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const [view, setView] = useState<'grid' | 'form'>(ui.view ?? 'grid');
  const [cellReadable, setCellReadable] = useState(true);
  const [zoom, setZoomState] = useState(ui.zoom ?? lastZoom);
  const setZoom = (z: number) => {
    lastZoom = z;
    setZoomState(z);
  };
  useEffect(() => {
    uiStore.set(storeKey, { widths: Object.fromEntries(cols.map((c, i) => [c.name, widths[i]])), sel, version: spec.version, showCell, zoom, view });
  }, [storeKey, widths, sel, showCell, spec.version, cols, zoom, view]);
  // Ctrl + mouse wheel zooms (a listener that may stop the page from zooming).
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoomState((z) => (lastZoom = nextZoom(z, e.deltaY < 0 ? 1 : -1)));
    };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  });
  const dragging = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const rect = sel ? rectOf(sel) : null;
  const count = pendingCount(pending);

  const setCells = useCallback(
    (cells: Array<[number, number, GridValue]>, from: Pending = pending) => {
      const next: Pending = { ...from, edits: { ...from.edits }, inserts: from.inserts.map((r) => [...r]) };
      for (const [r, c, v] of cells) {
        if (!spec.editable || cols[c]?.readOnly) continue;
        if (r >= base.length) {
          const row = next.inserts[r - base.length];
          if (row) row[c] = v;
          continue;
        }
        if (next.deletes.includes(r) || !editableValue(base[r][c])) continue;
        const before = base[r][c];
        const same = v === before || (v !== null && before !== null && typeof v !== 'object' && typeof before !== 'object' && String(v) === String(before) && typeof v === typeof before);
        if (same) delete next.edits[`${r}:${c}`];
        else next.edits[`${r}:${c}`] = v;
      }
      setPending(next);
    },
    [pending, spec.editable, cols, base, setPending],
  );

  const [editError, setEditError] = useState<string | null>(null);
  const commit = (move?: [number, number], value?: string | null) => {
    const ed = editRef.current;
    if (!ed) return;
    const text = value === undefined ? draft : value;
    const kind = editorOf(cols[ed.c]);
    if (kind === 'json' && text !== null) {
      const problem = jsonProblem(text);
      if (problem) {
        setEditError(`Not valid JSON: ${problem}`);
        return;
      }
    }
    setEditError(null);
    setCells([[ed.r, ed.c, text === null ? null : typed(text, valueAt(ed.r, ed.c))]]);
    setEditing(null);
    if (move) {
      const r = Math.max(0, Math.min(total - 1, ed.r + move[0]));
      const c = Math.max(0, Math.min(cols.length - 1, ed.c + move[1]));
      setSel({ r, c, r2: r, c2: c });
    }
    boxRef.current?.focus();
  };

  const cellTextRef = useRef<HTMLTextAreaElement>(null);
  const startEdit = (r: number, c: number, first?: string) => {
    if (!canEdit(r, c)) return;
    const kind = editorOf(cols[c]);
    const now = valueAt(r, c);
    // Yes / no: a click turns it over.
    if (kind === 'bool' && first === undefined) {
      setSel({ r, c, r2: r, c2: c });
      setCells([[r, c, typeof now === 'boolean' ? !now : Number(now) ? 0 : 1]]);
      return;
    }
    // Long text: in the cell panel, where it has room.
    if (first === undefined && (kind === 'long' || (typeof now === 'string' && now.includes('\n')) || (typeof now === 'string' && now.length > 120))) {
      setSel({ r, c, r2: r, c2: c });
      setShowCell(true);
      setTimeout(() => cellTextRef.current?.focus(), 0);
      return;
    }
    setEditError(null);
    setSel({ r, c, r2: r, c2: c });
    setEditing({ r, c });
    setDraft(first ?? asText(valueAt(r, c)));
    setMenu(null);
  };

  // Mouse: drag a range, or the fill square down.
  useEffect(() => {
    const up = () => {
      if (fillTo !== null && rect) {
        const h = rect.r2 - rect.r1 + 1;
        const cells: Array<[number, number, GridValue]> = [];
        for (let r = rect.r2 + 1; r <= fillTo; r++)
          for (let c = rect.c1; c <= rect.c2; c++) {
            const src = valueAt(rect.r1 + ((r - rect.r2 - 1) % h), c);
            if (src !== undefined && editableValue(src)) cells.push([r, c, src as GridValue]);
          }
        if (cells.length) setCells(cells);
        setSel({ r: rect.r1, c: rect.c1, r2: Math.max(rect.r2, fillTo), c2: rect.c2 });
        setFillTo(null);
      }
      dragging.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  });

  // A click elsewhere closes the menu.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  const selectedRows = (): number[] => (rect ? Array.from({ length: rect.r2 - rect.r1 + 1 }, (_, i) => rect.r1 + i) : []);

  const clear = (value: GridValue) => {
    if (!rect) return;
    const cells: Array<[number, number, GridValue]> = [];
    for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) cells.push([r, c, value]);
    setCells(cells);
  };

  const deleteRows = () => {
    if (!spec.delete) return;
    const rows = selectedRows();
    const kept = pending.inserts.filter((_, i) => !rows.includes(base.length + i));
    const dels = [...new Set([...pending.deletes, ...rows.filter((r) => r < base.length)])];
    setPending({ ...pending, deletes: dels, inserts: kept });
    setSel(null);
  };

  const addRow = (copyOf?: number) => {
    if (!spec.insert) return;
    const vals = cols.map((c, i) => (copyOf === undefined || c.key ? undefined : (valueAt(copyOf, i) as GridValue)));
    setPending({ ...pending, inserts: [...pending.inserts, vals] });
    const r = total;
    setSel({ r, c: 0, r2: r, c2: 0 });
  };

  const tsv = () => {
    if (!rect) return '';
    const lines: string[] = [];
    for (let r = rect.r1; r <= rect.r2; r++) {
      const cells: string[] = [];
      for (let c = rect.c1; c <= rect.c2; c++) cells.push(asText(valueAt(r, c)).replace(/[\t\n\r]/g, ' '));
      lines.push(cells.join('\t'));
    }
    return lines.join('\n');
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    if ((e.ctrlKey || e.metaKey) && ['=', '+', '-', '0'].includes(e.key)) {
      e.preventDefault();
      setZoom(e.key === '0' ? 1 : nextZoom(zoom, e.key === '-' ? -1 : 1));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      const prev = undo.current.pop();
      if (prev) setPending(prev, false);
      return;
    }
    if (!sel) return;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const mv = moves[e.key] ?? (e.key === 'Tab' ? ([0, e.shiftKey ? -1 : 1] as [number, number]) : undefined);
    if (mv) {
      e.preventDefault();
      const r = Math.max(0, Math.min(total - 1, (e.shiftKey && e.key !== 'Tab' ? sel.r2 : sel.r) + mv[0]));
      const c = Math.max(0, Math.min(cols.length - 1, (e.shiftKey && e.key !== 'Tab' ? sel.c2 : sel.c) + mv[1]));
      setSel(e.shiftKey && e.key !== 'Tab' ? { ...sel, r2: r, c2: c } : { r, c, r2: r, c2: c });
      boxRef.current?.querySelector(`[data-cell="${r}:${c}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      startEdit(sel.r, sel.c);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      clear('');
    } else if (e.key === 'Escape') {
      setSel(null);
      setMenu(null);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      startEdit(sel.r, sel.c, e.key);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || !sel || !spec.editable) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain').replace(/\r?\n$/, '');
    const lines = text.split(/\r?\n/).map((l) => l.split('\t'));
    const single = lines.length === 1 && lines[0].length === 1 && rect;
    const cells: Array<[number, number, GridValue]> = [];
    if (single) {
      // One value into every selected cell.
      for (let r = rect!.r1; r <= rect!.r2; r++) for (let c = rect!.c1; c <= rect!.c2; c++) cells.push([r, c, typed(lines[0][0], valueAt(r, c))]);
    } else {
      const r0 = rect ? rect.r1 : sel.r;
      const c0 = rect ? rect.c1 : sel.c;
      lines.forEach((line, i) => line.forEach((v, j) => r0 + i < total && c0 + j < cols.length && cells.push([r0 + i, c0 + j, typed(v, valueAt(r0 + i, c0 + j))])));
    }
    setCells(cells);
  };

  const onCopy = (e: React.ClipboardEvent) => {
    if (editing || !rect) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', tsv());
  };

  const save = async () => {
    if (spec.confirmSave) {
      const ok = await useModalStore.getState().confirm(title, spec.confirmSave, { confirmLabel: 'Save' });
      if (!ok) return;
    }
    if (spec.confirmDelete && pending.deletes.length) {
      const ok = await useModalStore.getState().confirm(title, spec.confirmDelete, { confirmLabel: 'Delete', danger: true });
      if (!ok) return;
    }
    await onAction('grid-save', { changes: JSON.stringify(changesOf(pending)) });
  };

  /** Another page, or another page size: what is not saved would be dropped, so ask first. */
  const turnPage = async (action: string, values: Record<string, string>) => {
    if (count) {
      const ok = await useModalStore.getState().confirm(title, `${count} change${count === 1 ? '' : 's'} not saved will be dropped.`, { confirmLabel: 'Go on', danger: true });
      if (!ok) return;
    }
    await onAction(action, values);
  };

  const sortBy = async (c: number) => {
    if (count) {
      const ok = await useModalStore.getState().confirm(title, `Sorting reads the rows again: ${count} change${count === 1 ? '' : 's'} not saved will be dropped.`, { confirmLabel: 'Sort anyway', danger: true });
      if (!ok) return;
    }
    const dir = spec.sort && spec.sort.column === c && spec.sort.dir === 'asc' ? 'desc' : 'asc';
    await onAction('grid-sort', { column: String(c), name: cols[c].name, dir });
  };

  const startResize = (c: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = widths[c];
    const move = (ev: MouseEvent) => setWidths((ws) => ws.map((w, i) => (i === c ? Math.max(48, Math.min(1200, w0 + (ev.clientX - x0) / zoom)) : w)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // What rows call: always the latest state (rows are drawn again only when what they show changes).
  const api = useRef<RowApi>(null as unknown as RowApi);
  api.current = {
    draft: (v) => setDraft(v),
    editKey: (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commit([1, 0]);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        commit([0, e.shiftKey ? -1 : 1]);
      } else if (e.key === 'Escape') {
        setEditing(null);
        boxRef.current?.focus();
      }
    },
    editBlur: () => commit(),
    pick: (v) => commit([1, 0], v),
    ref: (r, c) => {
      const v = valueAt(r, c);
      if (v === null || v === undefined || typeof v === 'object') return;
      void onAction('grid-ref', { column: String(c), name: cols[c].name, value: String(v) });
    },
    down: (r, c, e) => {
      if (e.button !== 0) return;
      if (editing) commit();
      dragging.current = true;
      setMenu(null);
      setSel(e.shiftKey && sel ? { ...sel, r2: r, c2: c } : { r, c, r2: r, c2: c });
      boxRef.current?.focus({ preventScroll: true });
    },
    enter: (r, c) => {
      if (fillTo !== null && rect) setFillTo(Math.max(rect.r2, r));
      else if (dragging.current && sel) setSel({ ...sel, r2: r, c2: c });
    },
    double: (r, c) => startEdit(r, c),
    menu: (r, c, e) => {
      e.preventDefault();
      if (!(rect && r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2)) setSel({ r, c, r2: r, c2: c });
      setMenu({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 300) });
    },
    pickRow: (r, e) => {
      setSel(e.shiftKey && sel ? { ...sel, r2: r, c: 0, c2: cols.length - 1 } : { r, c: 0, r2: r, c2: cols.length - 1 });
      boxRef.current?.focus({ preventScroll: true });
    },
    fillStart: (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (rect) setFillTo(rect.r2);
    },
  };

  const editingRow = (r: number) => !!editing && editing.r === r;
  const single = rect && rect.r1 === rect.r2 && rect.c1 === rect.c2 ? rect : null;
  const cellValue = single ? valueAt(single.r1, single.c1) : undefined;
  const statusText = rect
    ? single
      ? `Row ${single.r1 < base.length ? spec.firstRow + single.r1 : 'new'}, ${cols[single.c1]?.name}`
      : `${(rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1)} cells selected`
    : spec.status;

  const rowsShown = useMemo(() => Array.from({ length: total }, (_, r) => r), [total]);
  const tableWidth = 56 + widths.reduce((a, b) => a + b, 0);

  return (
    <div className="fpg" ref={gridRef}>
      {total === 0 ? (
        <div className="fpg-empty">{spec.empty}</div>
      ) : view === 'form' ? (
        <RowForm
          cols={cols}
          row={Math.min(sel ? Math.min(sel.r, sel.r2) : 0, total - 1)}
          total={total}
          label={(() => { const r = Math.min(sel ? Math.min(sel.r, sel.r2) : 0, total - 1); return r < base.length ? String(spec.firstRow + r) : 'new'; })()}
          valueAt={valueAt}
          canEdit={canEdit}
          setCell={(r, c, v) => setCells([[r, c, v]])}
          go={(r) => setSel({ r, c: sel?.c ?? 0, r2: r, c2: sel?.c ?? 0 })}
        />
      ) : (
        <div
          ref={boxRef}
          className="fpg-scroll"
          tabIndex={0}
          role="grid"
          aria-label={title}
          aria-rowcount={total}
          aria-colcount={cols.length}
          onKeyDown={onKey}
          onPaste={onPaste}
          onCopy={onCopy}
        >
          <table className="fpg-table" style={{ width: tableWidth, zoom }}>
            <colgroup>
              <col style={{ width: 56 }} />
              {widths.map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="fpg-corner" aria-label="Row" />
                {cols.map((c, i) => (
                  <th key={i} title={`${c.name}${c.type ? ` · ${c.type}` : ''}`}>
                    <button type="button" className="fpg-head" onClick={() => void sortBy(i)}>
                      {c.key && <span className="fpg-key" aria-label="key">⚿</span>}
                      <span className="fpg-name">{c.name}</span>
                      {c.type && <span className="fpg-type">{c.type}</span>}
                      {spec.sort?.column === i && <span className="fpg-sort">{spec.sort.dir === 'asc' ? '▲' : '▼'}</span>}
                    </button>
                    <span className="fpg-resize" onMouseDown={(e) => startResize(i, e)} aria-hidden="true" />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowsShown.map((r) => (
                <GridRow
                  key={r}
                  r={r}
                  label={r < base.length ? String(spec.firstRow + r) : '+'}
                  cols={cols}
                  values={cols.map((_, c) => valueAt(r, c))}
                  edited={cols.map((_, c) => r >= base.length || `${r}:${c}` in pending.edits)}
                  deleted={pending.deletes.includes(r)}
                  rect={rect && r >= rect.r1 && r <= rect.r2 ? rect : null}
                  single={!!single}
                  handleCol={rect && r === rect.r2 && !editing ? rect.c2 : -1}
                  fill={fillTo !== null && rect && r > rect.r2 && r <= fillTo ? rect : null}
                  editingCol={editing && editing.r === r ? editing.c : -1}
                  draft={draft}
                  editError={editingRow(r) ? editError : null}
                  api={api}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showCell && single && view === 'grid' && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Height of the cell panel"
          aria-valuenow={cellHeight}
          tabIndex={0}
          title="Drag to resize (double-click: as it was)"
          className="fp-resize fp-resize-y"
          onPointerDown={startCellResize}
          onDoubleClick={() => setCellHeight(null)}
          onKeyDown={(e) => {
            const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            setCellHeight(cellHeight + d * CELL_HEIGHT.step);
          }}
        />
      )}
      {showCell && single && view === 'grid' && (
        <div className="fpg-cell" style={{ height: cellHeight }}>
          <div className="fpg-cell-info">
            <span className="fpg-cap">Cell</span>
            <strong>{cols[single.c1]?.name}</strong>
            {cols[single.c1]?.type && <span className="fpg-type">{cols[single.c1].type}</span>}
            <span className="fpg-muted">{cellValue === null ? 'NULL' : cellValue === undefined ? 'default' : typeof cellValue === 'object' ? ('$bytes' in cellValue ? `binary, ${sizeText(cellValue.size)}` : `${cellValue.size.toLocaleString()} characters, cut`) : `${String(cellValue).length.toLocaleString()} characters`}</span>
          </div>
          {cellReadable && typeof cellValue === 'string' && readable(cellValue) ? (
            <div className="fpg-cell-tree">
              <ReadableTree value={cellValue} editable={canEdit(single.r1, single.c1)} onChange={(next) => setCells([[single.r1, single.c1, next]])} />
            </div>
          ) : (
            <textarea
              ref={cellTextRef}
              aria-label={`Value of ${cols[single.c1]?.name}`}
              className="fpg-cell-text"
              value={asText(cellValue)}
              readOnly={!canEdit(single.r1, single.c1)}
              placeholder={cellValue === null ? 'NULL' : ''}
              onChange={(e) => setCells([[single.r1, single.c1, typed(e.target.value, valueAt(single.r1, single.c1))]])}
            />
          )}
          {typeof cellValue === 'string' && readable(cellValue) && (
            <button type="button" className="fpg-link" style={{ alignSelf: 'flex-start' }} onClick={() => setCellReadable(!cellReadable)}>
              {cellReadable ? 'As text' : 'Readable'}
            </button>
          )}
        </div>
      )}

      {count > 0 && (
        <div className="fpg-changes">
          <div className="fpg-changes-row">
            <span className="fpg-dot" aria-hidden="true" />
            <strong>
              {count} change{count === 1 ? '' : 's'} not saved
            </strong>
            <span className="fpg-muted">Saved together when you press Save. Ctrl+Z undoes.</span>
            <span className="fpg-spacer" />
            <button type="button" className="fpg-btn ghost" onClick={() => void onAction('grid-preview', { changes: JSON.stringify(changesOf(pending)) })}>
              Show SQL
            </button>
            <button
              type="button"
              className="fpg-btn"
              onClick={() => {
                setPending(empty(spec.version));
                setSel(null);
              }}
            >
              Discard
            </button>
            <button type="button" className="fpg-btn primary" onClick={() => void save()}>
              Save {count}
            </button>
          </div>
          {spec.preview && <pre className="fpg-preview">{spec.preview}</pre>}
        </div>
      )}

      <div className="fpg-status">
        <span>{statusText}</span>
        <span className="fpg-spacer" />
        {spec.pager && (
          <span className="fpg-pager">
            <span>{spec.pager.text}</span>
            {spec.pager.sizes.length > 1 && (
              <select aria-label="Rows a page" value={spec.pager.size} onChange={(e) => void turnPage('grid-size', { size: e.target.value })}>
                {spec.pager.sizes.map((n) => (
                  <option key={n} value={n}>
                    {n} a page
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="fpg-icon" aria-label="Earlier rows" disabled={!spec.pager.prev} onClick={() => void turnPage('grid-page', { dir: 'prev' })}>
              ‹
            </button>
            <button type="button" className="fpg-icon" aria-label="Later rows" disabled={!spec.pager.next} onClick={() => void turnPage('grid-page', { dir: 'next' })}>
              ›
            </button>
          </span>
        )}
        <span className="fpg-hint">{spec.editable ? 'Double-click or type to edit · drag ■ to fill · right-click for more' : 'Drag to select · Ctrl+C copies · right-click for more'}</span>
        {spec.insert && (
          <button type="button" className="fpg-link" onClick={() => addRow()}>
            + Row
          </button>
        )}
        <button type="button" className="fpg-link" onClick={() => setView(view === 'grid' ? 'form' : 'grid')} title="One row at a time, as a form">
          {view === 'grid' ? 'Form view' : 'Grid view'}
        </button>
        {view === 'grid' && (
          <button type="button" className="fpg-link" onClick={() => setShowCell(!showCell)}>
            {showCell ? 'Hide cell value' : 'Cell value'}
          </button>
        )}
        <span className="fpg-zoom" role="group" aria-label="Zoom">
          <button type="button" className="fpg-icon" aria-label="Zoom out" title="Zoom out (Ctrl −)" disabled={zoom <= ZOOMS[0]} onClick={() => setZoom(nextZoom(zoom, -1))}>
            −
          </button>
          <button type="button" className="fpg-link fpg-zoom-pct" title="Back to 100% (Ctrl 0)" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="fpg-icon" aria-label="Zoom in" title="Zoom in (Ctrl +)" disabled={zoom >= ZOOMS[ZOOMS.length - 1]} onClick={() => setZoom(nextZoom(zoom, 1))}>
            +
          </button>
        </span>
      </div>

      {menu && rect && (
        <div role="menu" className="fpg-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <MenuItem disabled={!single || !canEdit(rect.r1, rect.c1)} onClick={() => single && startEdit(single.r1, single.c1)} label="Edit cell" hint="Enter" />
          <MenuItem disabled={!spec.editable} onClick={() => (clear(null), setMenu(null))} label="Set to NULL" />
          <MenuItem onClick={() => (void navigator.clipboard?.writeText(tsv()), setMenu(null))} label="Copy" hint="Ctrl+C" />
          {spec.filterable && single && (
            <MenuItem
              onClick={() => {
                setMenu(null);
                void onAction('grid-filter', { column: String(single.c1), name: cols[single.c1].name, value: asText(cellValue), isNull: cellValue === null ? 'true' : 'false' });
              }}
              label="Show only rows like this"
            />
          )}
          <div className="fpg-sep" />
          {spec.insert && <MenuItem onClick={() => (addRow(), setMenu(null))} label="Add a row" />}
          {spec.insert && <MenuItem onClick={() => (addRow(rect.r1), setMenu(null))} label="Duplicate row" />}
          {spec.delete && <MenuItem danger onClick={() => (deleteRows(), setMenu(null))} label={rect.r2 > rect.r1 ? `Delete ${rect.r2 - rect.r1 + 1} rows` : 'Delete row'} />}
          <MenuItem disabled={!undo.current.length} onClick={() => { const prev = undo.current.pop(); if (prev) setPending(prev, false); setMenu(null); }} label="Undo" hint="Ctrl+Z" />
        </div>
      )}
    </div>
  );
}

function MenuItem({ label, hint, onClick, disabled, danger }: { label: string; hint?: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" className={`fpg-mi${danger ? ' danger' : ''}`} disabled={disabled} onClick={onClick}>
      <span>{label}</span>
      {hint && <span className="fpg-muted">{hint}</span>}
    </button>
  );
}

interface RowApi {
  draft: (v: string) => void;
  /** A choice made in a list or a picker: saved at once (null: NULL). */
  pick: (v: string | null) => void;
  ref: (r: number, c: number) => void;
  editKey: (e: React.KeyboardEvent) => void;
  editBlur: () => void;
  down: (r: number, c: number, e: React.MouseEvent) => void;
  enter: (r: number, c: number) => void;
  double: (r: number, c: number) => void;
  menu: (r: number, c: number, e: React.MouseEvent) => void;
  pickRow: (r: number, e: React.MouseEvent) => void;
  fillStart: (e: React.MouseEvent) => void;
}

interface RowProps {
  r: number;
  label: string;
  cols: GridColumn[];
  values: (GridValue | undefined)[];
  edited: boolean[];
  deleted: boolean;
  rect: { r1: number; r2: number; c1: number; c2: number } | null;
  single: boolean;
  handleCol: number;
  fill: { c1: number; c2: number } | null;
  editingCol: number;
  draft: string;
  editError: string | null;
  api: React.MutableRefObject<RowApi>;
}

const same = (a: RowProps, b: RowProps) =>
  a.label === b.label &&
  a.deleted === b.deleted &&
  a.single === b.single &&
  a.handleCol === b.handleCol &&
  a.editingCol === b.editingCol &&
  (a.editingCol < 0 || (a.draft === b.draft && a.editError === b.editError)) &&
  JSON.stringify([a.rect, a.fill]) === JSON.stringify([b.rect, b.fill]) &&
  a.cols === b.cols &&
  a.values.length === b.values.length &&
  a.values.every((v, i) => v === b.values[i]) &&
  a.edited.every((v, i) => v === b.edited[i]);

// Callbacks change every draw; a row is drawn again only when what it shows changes.
const GridRow = memo(function GridRow(p: RowProps) {
  const rowPicked = !!p.rect && p.rect.c1 === 0 && p.rect.c2 === p.cols.length - 1;
  return (
    <tr className={p.deleted ? 'fpg-deleted' : undefined}>
      <th scope="row" className={`fpg-rn${rowPicked ? ' on' : ''}`} onMouseDown={(e) => p.api.current.pickRow(p.r, e)}>
        {p.label}
      </th>
      {p.cols.map((col, c) => {
        if (p.editingCol === c) {
          const kind = editorOf(col);
          const common = { className: `fpg-input${p.editError ? ' bad' : ''}`, 'aria-label': `Edit ${col.name}`, autoFocus: true, onKeyDown: (e: React.KeyboardEvent) => p.api.current.editKey(e), title: p.editError ?? undefined };
          let box: React.ReactNode;
          if (kind === 'select' && col.options) {
            const NULL = '\u0000null';
            const known = col.options.some((o) => o.value === p.draft);
            box = (
              <select {...common} value={known ? p.draft : p.draft === '' && col.nullable ? NULL : p.draft} onChange={(e) => p.api.current.pick(e.target.value === NULL ? null : e.target.value)} onBlur={() => p.api.current.editBlur()}>
                {col.nullable && <option value={NULL}>NULL</option>}
                {!known && p.draft !== '' && <option value={p.draft}>{p.draft}</option>}
                {col.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label === o.value ? o.value : `${o.value} · ${o.label}`}
                  </option>
                ))}
              </select>
            );
          } else if ((kind === 'date' || kind === 'datetime' || kind === 'time') && /^\d|^$/.test(p.draft) && !/[a-z]/i.test(p.draft.replace('T', ''))) {
            const type = kind === 'date' ? 'date' : kind === 'time' ? 'time' : 'datetime-local';
            box = (
              <input
                {...common}
                type={type}
                step={1}
                value={kind === 'datetime' ? toLocal(p.draft) : p.draft}
                onChange={(e) => p.api.current.draft(kind === 'datetime' ? fromLocal(e.target.value) : e.target.value)}
                onBlur={() => p.api.current.editBlur()}
              />
            );
          } else {
            box = <input {...common} value={p.draft} onChange={(e) => p.api.current.draft(e.target.value)} onBlur={() => p.api.current.editBlur()} />;
          }
          return (
            <td key={c} className="fpg-td editing">
              {box}
              {p.editError && <span className="fpg-err">{p.editError}</span>}
            </td>
          );
        }
        const v = shown(p.values[c]);
        const inRect = !!p.rect && c >= p.rect.c1 && c <= p.rect.c2;
        const inFill = !!p.fill && c >= p.fill.c1 && c <= p.fill.c2;
        const cls = [
          'fpg-td',
          v.kind !== 'text' ? v.kind : '',
          col.mono ? 'mono' : '',
          col.align === 'right' || (v.kind === 'num' && col.align !== 'left') ? 'right' : '',
          p.edited[c] ? 'edited' : '',
          inFill ? 'fill' : inRect ? (p.single ? 'current' : 'in') : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <td
            key={c}
            className={cls}
            data-cell={`${p.r}:${c}`}
            title={v.text.length > 40 ? v.text : undefined}
            onMouseDown={(e) => p.api.current.down(p.r, c, e)}
            onMouseEnter={() => p.api.current.enter(p.r, c)}
            onDoubleClick={() => p.api.current.double(p.r, c)}
            onContextMenu={(e) => p.api.current.menu(p.r, c, e)}
          >
            {editorOf(col) === 'bool' && (v.kind === 'num' || v.kind === 'text') ? (
              <span className={`fpg-check${Number(p.values[c]) || p.values[c] === true ? ' on' : ''}`} aria-label={Number(p.values[c]) || p.values[c] === true ? 'yes' : 'no'} />
            ) : (
              v.text
            )}
            {col.ref && v.kind !== 'null' && v.kind !== 'default' && (
              <button type="button" className="fpg-ref" title={`Open in ${col.ref}`} aria-label={`Open in ${col.ref}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => p.api.current.ref(p.r, c)}>
                ↗
              </button>
            )}
            {p.handleCol === c && <span className="fpg-handle" onMouseDown={(e) => p.api.current.fillStart(e)} title="Drag down to fill" />}
          </td>
        );
      })}
    </tr>
  );
}, same);
