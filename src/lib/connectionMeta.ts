/**
 * Things the user sets on a saved connection that only the app uses:
 * favourite, colour label, "production" guard, web address, start folders.
 * They live in the profile (a tag or `ui_*` options), so they travel with
 * backups and settings exports; recents and last folders are kept apart.
 */
import type { ConnectionProfile } from '../types/connection';
import { saveDurable } from './durableStorage';

export const FAVORITE_TAG = 'favorite';

export const LABEL_COLORS = [
  { id: 'red', label: 'Red', hex: '#ef4444' },
  { id: 'orange', label: 'Orange', hex: '#f97316' },
  { id: 'yellow', label: 'Yellow', hex: '#eab308' },
  { id: 'green', label: 'Green', hex: '#22c55e' },
  { id: 'teal', label: 'Teal', hex: '#14b8a6' },
  { id: 'blue', label: 'Blue', hex: '#3b82f6' },
  { id: 'purple', label: 'Purple', hex: '#a855f7' },
  { id: 'pink', label: 'Pink', hex: '#ec4899' },
  { id: 'gray', label: 'Gray', hex: '#94a3b8' },
] as const;

export const isFavorite = (p: ConnectionProfile) => (p.tags || []).includes(FAVORITE_TAG);
export const isProduction = (p?: ConnectionProfile | null) => p?.options?.ui_production === 'true';

/** The label colour as CSS, or undefined. */
export function labelColor(p?: ConnectionProfile | null): string | undefined {
  const id = p?.options?.ui_color;
  return LABEL_COLORS.find((c) => c.id === id)?.hex;
}

export function withFavorite(p: ConnectionProfile, on: boolean): ConnectionProfile {
  const tags = (p.tags || []).filter((t) => t !== FAVORITE_TAG);
  return { ...p, tags: on ? [...tags, FAVORITE_TAG] : tags };
}

/** Set (or with an empty value remove) a `ui_*` option. */
export function withOption(p: ConnectionProfile, key: string, value: string | undefined): ConnectionProfile {
  const options = { ...(p.options || {}) };
  if (value) options[key] = value;
  else delete options[key];
  return { ...p, options };
}

// ── Recently used ───────────────────────────────────────────────────────

const RECENT_KEY = 'filepilot_recent_connections';
const RECENT_MAX = 12;

/** Profile ids, most recently connected first. */
export function recentIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function recordRecent(profileId: string): void {
  const next = [profileId, ...recentIds().filter((id) => id !== profileId)].slice(0, RECENT_MAX);
  saveDurable(RECENT_KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent('recent-connections-changed'));
}

// ── Last folder per connection ──────────────────────────────────────────

const LAST_KEY = 'filepilot_last_folders';

function lastFolders(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function rememberLastFolder(profileId: string, path: string): void {
  const all = lastFolders();
  if (all[profileId] === path) return;
  all[profileId] = path;
  saveDurable(LAST_KEY, JSON.stringify(all));
}

/** The remote folder to open first: a bookmark's path, else the last folder
 *  (when "open where I left off" is on), else the start folder. */
export function startRemoteFolder(p: ConnectionProfile, explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (p.options?.ui_open_last === 'true') {
    const last = lastFolders()[p.id];
    if (last) return last;
  }
  return p.options?.ui_start_remote?.trim() || undefined;
}

// ── Web address ─────────────────────────────────────────────────────────

/**
 * The web address of a remote file, from the connection's web address
 * (ui_web_url, e.g. https://example.com) and the folder it serves
 * (ui_web_root, e.g. /public_html). Null when not set up or the file is
 * outside that folder.
 */
export function webUrlFor(p: ConnectionProfile | null | undefined, remotePath: string): string | null {
  const base = p?.options?.ui_web_url?.trim();
  if (!base || !/^https?:\/\//i.test(base)) return null;
  const norm = (s: string) => '/' + s.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const root = norm(p?.options?.ui_web_root || '/');
  const path = norm(remotePath);
  let rel: string;
  if (root === '/') rel = path.slice(1);
  else if (path === root) rel = '';
  else if (path.startsWith(root + '/')) rel = path.slice(root.length + 1);
  else return null;
  const encoded = rel
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${base.replace(/\/+$/, '')}/${encoded}`;
}
