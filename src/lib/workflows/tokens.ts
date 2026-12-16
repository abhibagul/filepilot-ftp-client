/**
 * {tokens} in workflow fields: values of the trigger ({file}, {server} …),
 * of the file a "For each" is on ({item.name} …), inputs ({input.folder})
 * and the time ({date}, {date:yyyy-MM}, {time}, {datetime}, {weekday}).
 * Unknown tokens stay as they are, so a typo shows in the result.
 */

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Format a date: yyyy yy MMMM MM dd HH mm ss (anything else is kept). */
export function formatDate(date: Date, format: string): string {
  return format.replace(/yyyy|yy|MMMM|MM|dddd|dd|HH|mm|ss/g, (t) => {
    switch (t) {
      case 'yyyy':
        return String(date.getFullYear());
      case 'yy':
        return String(date.getFullYear()).slice(-2);
      case 'MMMM':
        return MONTHS[date.getMonth()];
      case 'MM':
        return pad(date.getMonth() + 1);
      case 'dd':
        return pad(date.getDate());
      case 'dddd':
        return WEEKDAYS[date.getDay()];
      case 'HH':
        return pad(date.getHours());
      case 'mm':
        return pad(date.getMinutes());
      case 'ss':
        return pad(date.getSeconds());
      default:
        return t;
    }
  });
}

/** The value at "a.b.c" in nested objects. */
function lookup(vars: Record<string, unknown>, key: string): unknown {
  let value: unknown = vars;
  for (const part of key.split('.')) {
    if (value === null || typeof value !== 'object' || !(part in (value as object))) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Replace {tokens}; `now` is the run's clock. */
export function fillTokens(text: string, vars: Record<string, unknown>, now: Date = new Date()): string {
  if (!text || !text.includes('{')) return text ?? '';
  return text.replace(/\{([a-zA-Z_][\w.]*)(?::([^}]+))?\}/g, (whole, key: string, format?: string) => {
    switch (key) {
      case 'date':
        return formatDate(now, format ?? 'yyyy-MM-dd');
      case 'time':
        return formatDate(now, format ?? 'HH-mm-ss');
      case 'datetime':
        return formatDate(now, format ?? 'yyyy-MM-dd_HH-mm-ss');
      case 'weekday':
        return WEEKDAYS[now.getDay()];
    }
    const value = lookup(vars, key);
    if (value === undefined || value === null) return whole;
    if (format && (typeof value === 'string' || typeof value === 'number')) {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) return formatDate(d, format);
    }
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  });
}

/** Tokens a field can use, for the picker. */
export const TIME_TOKENS: { token: string; label: string }[] = [
  { token: '{date}', label: 'Today, e.g. 2026-12-16' },
  { token: '{time}', label: 'Time, e.g. 14-30-05' },
  { token: '{datetime}', label: 'Date and time, e.g. 2026-12-16_14-30-05' },
  { token: '{weekday}', label: 'Day of the week, e.g. Wednesday' },
  { token: '{date:yyyy-MM}', label: 'Year and month, e.g. 2026-12' },
];

export const ITEM_TOKENS: { token: string; label: string }[] = [
  { token: '{item.name}', label: 'Its name, e.g. report.csv' },
  { token: '{item.base}', label: 'Name without extension, e.g. report' },
  { token: '{item.ext}', label: 'Extension, e.g. csv' },
  { token: '{item.path}', label: 'Its full path' },
  { token: '{item.folder}', label: 'The folder it is in' },
  { token: '{item.size}', label: 'Size in bytes' },
  { token: '{item.modified:yyyy-MM-dd}', label: 'Date it was last changed' },
];

/** Values for {item.*} from a file entry. */
export function itemVars(entry: { name: string; path: string; size?: number; modified?: string | null; isDir?: boolean }) {
  const dot = entry.isDir ? -1 : entry.name.lastIndexOf('.');
  const sep = Math.max(entry.path.lastIndexOf('/'), entry.path.lastIndexOf('\\'));
  return {
    name: entry.name,
    base: dot > 0 ? entry.name.slice(0, dot) : entry.name,
    ext: dot > 0 ? entry.name.slice(dot + 1) : '',
    path: entry.path,
    folder: sep > 0 ? entry.path.slice(0, sep) : sep === 0 ? '/' : '',
    size: entry.size ?? 0,
    modified: entry.modified ?? '',
    isFolder: !!entry.isDir,
  };
}

/** Every value of a scope (inner scopes inherit the outer ones), for scripts. */
export function allVars(vars: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k in vars) out[k] = vars[k];
  return out;
}
