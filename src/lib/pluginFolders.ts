/**
 * Plugins in Git folders (and other folders a plugin's view names): what a
 * bar, panel or tab of a plugin learns of the folder, the git commands it
 * runs there, and the comparisons it shows. FilePilot finds the folders
 * itself, so a plugin hears only of those.
 */
import { create } from 'zustand';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction } from './connectionMeta';

/** A folder a plugin's view is shown for. */
export interface FolderContext {
  /** The folder that holds `has` (e.g. the repository's top). */
  root: string;
  /** The folder open in the pane (the root, or one inside it). */
  path: string;
  /** The pane's connection (null: this computer). */
  connectionId: string | null;
  pane: 'local' | 'remote';
}

/** As a plugin sees it. */
export function folderInfo(ctx: FolderContext) {
  const cs = useConnectionStore.getState();
  const session = ctx.connectionId ? cs.sessions[ctx.connectionId] : undefined;
  const profile = session ? cs.profiles.find((p) => p.id === session.profileId) : undefined;
  return {
    root: ctx.root,
    path: ctx.path,
    pane: ctx.pane,
    server: ctx.connectionId ? (profile?.name ?? session?.info.host ?? ctx.connectionId) : null,
    connection: ctx.connectionId ? { id: profile?.id ?? null, name: profile?.name ?? session?.info.host ?? '', production: !!(profile && isProduction(profile)) } : null,
  };
}

const norm = (p: string) => {
  const u = p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  return /^[a-zA-Z]:/.test(u) ? u.toLowerCase() : u;
};
export const within = (folder: string, path: string) => norm(path) === norm(folder) || norm(path).startsWith(`${norm(folder) === '/' ? '' : norm(folder)}/`);

// ── Finding the folders ───────────────────────────────────────────────────

export interface FolderMatch extends FolderContext {
  pluginId: string;
  viewId: string;
  title: string;
}

interface FolderViewState {
  matches: Record<'local' | 'remote', FolderMatch[]>;
  /** Roots seen on servers (by connection), so the folders inside them count too. */
  roots: Record<string, string[]>;
  set: (pane: 'local' | 'remote', matches: FolderMatch[]) => void;
  remember: (connectionId: string, root: string) => void;
}

export const useFolderViewStore = create<FolderViewState>((set) => ({
  matches: { local: [], remote: [] },
  roots: {},
  set: (pane, matches) =>
    set((s) => {
      const same = JSON.stringify(s.matches[pane]) === JSON.stringify(matches);
      return same ? s : { matches: { ...s.matches, [pane]: matches } };
    }),
  remember: (connectionId, root) =>
    set((s) => (s.roots[connectionId]?.includes(root) ? s : { roots: { ...s.roots, [connectionId]: [...(s.roots[connectionId] ?? []), root] } })),
}));

export interface FolderViewSpec {
  pluginId: string;
  id: string;
  title: string;
  has: string;
  on?: string[];
}

/**
 * The views that apply to a pane's folder. On this computer FilePilot looks
 * in the folder and those above it; on a server, in the folder itself, or a
 * folder above it seen before (no extra calls to the server).
 */
export async function matchFolder(
  views: FolderViewSpec[],
  pane: 'local' | 'remote',
  connectionId: string | null,
  protocol: string,
  path: string,
  entries: { name: string }[],
): Promise<FolderMatch[]> {
  if (!path) return [];
  const out: FolderMatch[] = [];
  const place = connectionId ? protocol.toLowerCase() : 'local';
  for (const v of views) {
    if (v.on?.length && !v.on.includes(place)) continue;
    // Git runs on servers over SSH: SFTP connections only.
    if (connectionId && place !== 'sftp') continue;
    let root: string | null = null;
    if (!connectionId) {
      root = await api.findUpward(path, v.has).catch(() => null);
    } else if (entries.some((e) => e.name === v.has)) {
      root = path;
      useFolderViewStore.getState().remember(connectionId, path);
    } else {
      const seen = useFolderViewStore.getState().roots[connectionId] ?? [];
      root = seen.filter((r) => within(r, path)).sort((a, b) => b.length - a.length)[0] ?? null;
    }
    if (root) out.push({ pluginId: v.pluginId, viewId: v.id, title: v.title, root, path, connectionId, pane });
  }
  return out;
}

// ── Comparisons (ctx.showDiff) ────────────────────────────────────────────

export interface TextDiff {
  title: string;
  /** For the colours of the code, e.g. "index.php". */
  fileName: string;
  left: { title: string; text: string };
  right: { title: string; text: string };
}

export const useTextDiffStore = create<{ open: TextDiff | null; show: (d: TextDiff | null) => void }>((set) => ({
  open: null,
  show: (open) => set({ open }),
}));

const MAX_DIFF_TEXT = 8 * 1024 * 1024;

export function cleanDiff(raw: unknown, pluginName: string): TextDiff {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const side = (v: unknown, fallback: string) => {
    const s = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const text = String(s.text ?? '');
    if (text.length > MAX_DIFF_TEXT) throw new Error('showDiff: each side is limited to 8 MB');
    return { title: String(s.title ?? fallback).slice(0, 200), text };
  };
  return {
    title: String(o.title ?? `Compare (${pluginName})`).slice(0, 200),
    fileName: String(o.fileName ?? o.title ?? 'file.txt').slice(0, 200),
    left: side(o.left, 'Before'),
    right: side(o.right, 'After'),
  };
}

// ── Git ───────────────────────────────────────────────────────────────────

/** Ask before a plugin's git command that changes something: every time, with the command shown. */
export async function confirmGitChange(pluginName: string, args: string[], cwd: string, connectionId: string | null): Promise<void> {
  const where = connectionId ? folderInfo({ root: cwd, path: cwd, connectionId, pane: 'remote' }) : null;
  const line = ['git', ...args.map((a) => (/[\s"'$`]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))].join(' ');
  const prod = !!where?.connection?.production;
  const ok = await useModalStore.getState().confirm(
    prod ? 'Run git on a production server?' : 'Run this git command?',
    [
      `“${pluginName}” wants to run:`,
      line.length > 600 ? `${line.slice(0, 600)}…` : line,
      `in ${cwd}${where?.server ? ` on ${where.server}` : ' on this computer'}.`,
      prod ? `${where?.server} is marked as production.` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    { confirmLabel: 'Run', danger: prod },
  );
  if (!ok) throw new Error('You did not allow that git command');
}
