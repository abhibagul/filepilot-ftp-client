import type { RemoteEntry } from '../../types/file';
import { formatBytes, formatDate } from '../../lib/formatters';
import { COLUMNS, typeLabel, type ColumnId, type ShownColumn } from '../../lib/viewPrefs';

/** User and group names by numeric id, from the server. */
export interface IdNames {
  users: Record<string, string>;
  groups: Record<string, string>;
}

export const DEFAULT_COLUMNS: ShownColumn[] = COLUMNS.filter((c) => ['size', 'modified', 'perms'].includes(c.id));

const named = (id: string | undefined, names: Record<string, string> | undefined) =>
  id ? (names?.[id] ?? id) : '';

/** What a column shows for an entry ('—' when unknown). */
export function cellText(id: ColumnId, e: RemoteEntry, names?: IdNames): string {
  switch (id) {
    case 'size':
      return e.entry_type === 'file' ? formatBytes(e.size) : '—';
    case 'modified':
      return formatDate(e.modified);
    case 'perms':
      return e.permissions || '—';
    case 'owner':
      return named(e.owner, names?.users) || '—';
    case 'group':
      return named(e.group, names?.groups) || '—';
    case 'type':
      return typeLabel(e);
  }
}

export type SortColumn = 'name' | ColumnId;

/** Compare two entries by a column (folders are kept first by the caller). */
/** One collator for every comparison: localeCompare with options builds one per call (20× slower). */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const timeOf = (m?: string | null) => (m ? Date.parse(m) || 0 : 0);

export function compareBy(col: SortColumn, a: RemoteEntry, b: RemoteEntry, names?: IdNames): number {
  const text = collator.compare;
  switch (col) {
    case 'name':
      return text(a.name, b.name);
    case 'size':
      return (a.size || 0) - (b.size || 0);
    case 'modified':
      return timeOf(a.modified) - timeOf(b.modified);
    case 'perms': {
      const [x, y] = [a.permissions || '', b.permissions || ''];
      return x < y ? -1 : x > y ? 1 : 0;
    }
    case 'owner':
    case 'group':
    case 'type':
      return text(cellText(col, a, names), cellText(col, b, names)) || text(a.name, b.name);
  }
}
