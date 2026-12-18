// "When files appear in a folder": which files of a folder listing start a run.
//
// The folder is listed on every check (every 15 s on this computer, every few
// minutes on a server). A file starts a run when
// - its path is new: files already there when the trigger was set up, and
//   files already handled, do not count (so a workflow that changes the file
//   in place does not start itself again), and
// - it has finished arriving: same size and time on two checks in a row, so a
//   file still being uploaded or copied waits.
// A path that disappears is forgotten: the next file with that name counts
// again (the usual inbox: process it, move it away, the next one arrives).
import type { Trigger } from './types';

export type FolderTrigger = Extract<Trigger, { type: 'folder' }>;

/** How often a folder on this computer is checked. */
export const LOCAL_CHECK_MS = 15_000;
/** How often a server folder is checked when the trigger does not say. */
export const DEFAULT_SERVER_MINUTES = 5;
/** At most this many runs start from one check; the rest wait for the next. */
export const MAX_RUNS_PER_CHECK = 20;

export interface Listed {
  name: string;
  path: string;
  size?: number;
  modified?: string | null;
  isDir?: boolean;
}

/** Kept between checks and restarts, per workflow. */
export interface WatchMemory {
  /** The folder and pattern it is for: another one starts over. */
  sig: string;
  /** Paths there and already handled (or there from the start). */
  known: string[];
}

/** Size and time of new files at the last check, by path (kept in memory only). */
export type WatchPending = Record<string, string>;

export const watchSignature = (t: FolderTrigger) => JSON.stringify([t.folder.connection, t.folder.path.trim(), (t.pattern ?? '').trim()]);

/** How often to check, in ms. */
export const checkEveryMs = (t: FolderTrigger) =>
  t.folder.connection === 'local' ? LOCAL_CHECK_MS : Math.max(1, t.everyMinutes ?? DEFAULT_SERVER_MINUTES) * 60_000;

/** "*.csv, *.pdf" (empty: every file), case-insensitive. */
export function matchesPattern(name: string, pattern?: string): boolean {
  const parts = (pattern ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return true;
  return parts.some((p) =>
    new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(name)
  );
}

const fingerprint = (f: Listed) => `${f.size ?? ''}|${f.modified ?? ''}`;

/**
 * One check of the folder. `ready` are the files to start runs for now (at
 * most `limit`); add each one that started to `memory.known` (see
 * markStarted). The rest of the new files are in `pending`.
 */
export function checkFolder(
  memory: WatchMemory | undefined,
  sig: string,
  pending: WatchPending,
  entries: Listed[],
  pattern?: string,
  limit = MAX_RUNS_PER_CHECK
): { ready: Listed[]; memory: WatchMemory; pending: WatchPending } {
  const files = entries.filter((e) => !e.isDir && matchesPattern(e.name, pattern));
  // First check (or a new folder): what is there now does not count.
  if (!memory || memory.sig !== sig) return { ready: [], memory: { sig, known: files.map((f) => f.path) }, pending: {} };

  const here = new Set(files.map((f) => f.path));
  const known = memory.known.filter((p) => here.has(p));
  const knownSet = new Set(known);
  const ready: Listed[] = [];
  const next: WatchPending = {};
  for (const f of files) {
    if (knownSet.has(f.path)) continue;
    const now = fingerprint(f);
    if (pending[f.path] === now && ready.length < limit) ready.push(f);
    else next[f.path] = now;
  }
  return { ready, memory: { sig, known }, pending: next };
}

/** After a run started for a file. */
export const markStarted = (memory: WatchMemory, path: string): WatchMemory => ({ ...memory, known: [...memory.known, path] });

/** A file whose run could not start: ready again at the next check. */
export const putBack = (pending: WatchPending, f: Listed): WatchPending => ({ ...pending, [f.path]: fingerprint(f) });
