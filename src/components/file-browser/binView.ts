/** How the bin window shows its items: short paths, days left, groups by day. */
import type { BinItem } from '../../lib/tauri-api';

const DAY = 86400;

/** The home folder the bin lives in: "/home/u/.filepilot-bin" → "/home/u". */
export function binHome(root: string): string {
  return root.replace(/\/\.filepilot-bin\/?$/, '');
}

/**
 * A folder for one line: "~" for the home folder, and the middle left out
 * when long, keeping the start and the last folder
 * ("~/domains/…/public_html"); a last folder too long itself keeps its ends.
 */
export function shortPath(path: string, home: string, max = 52): string {
  let p = path;
  if (home && home !== '/' && (p === home || p.startsWith(home + '/'))) p = '~' + p.slice(home.length);
  if (p.length <= max) return p;
  const parts = p.split('/');
  let last = parts[parts.length - 1] || p;
  const head = parts.slice(0, Math.min(2, parts.length - 1)).join('/');
  if (head.length + last.length + 3 > max) {
    const keep = Math.max(8, max - head.length - 4);
    if (last.length > keep) last = last.slice(0, Math.ceil(keep / 2)) + '…' + last.slice(-Math.floor(keep / 2));
  }
  return `${head}/…/${last}`;
}

/** Whole days until the bin erases an item (0: today). */
export function daysLeft(deletedAt: number, keepDays: number, now = Date.now() / 1000): number {
  return Math.max(0, Math.ceil((deletedAt + keepDays * DAY - now) / DAY));
}

export function ago(secs: number, now = Date.now() / 1000): string {
  const s = Math.max(0, now - secs);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < DAY) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / DAY);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** Newest first, under Today, Yesterday, Earlier this week and Older. */
export function groupByDay(items: BinItem[], now = new Date()): { label: string; items: BinItem[] }[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
  const bands: [string, number][] = [
    ['Today', midnight],
    ['Yesterday', midnight - DAY],
    ['Earlier this week', midnight - 6 * DAY],
    ['Older', -Infinity],
  ];
  const sorted = [...items].sort((a, b) => b.deleted_at - a.deleted_at);
  return bands
    .map(([label, from], i) => ({
      label,
      items: sorted.filter((it) => it.deleted_at >= from && (i === 0 || it.deleted_at < bands[i - 1][1])),
    }))
    .filter((g) => g.items.length > 0);
}

/** Search: in the name or where it came from, any case. */
export function binMatches(item: BinItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || item.name.toLowerCase().includes(q) || item.original_path.toLowerCase().includes(q);
}
