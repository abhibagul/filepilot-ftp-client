/**
 * Runs automation scripts in a Web Worker: the script has no access to the
 * app window, its storage or the Tauri bridge. Everything it can do goes
 * through the `fp` object, whose calls are carried out here, in the app,
 * one by one. A script can be stopped at any time (the worker is ended).
 */
import * as api from './tauri-api';
import { useMacroStore } from '../stores/macroStore';
import { useAlertStore } from '../stores/alertStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore, waitForTransfer } from '../stores/transferStore';
import { FP_CALL_NAMES } from './fpApi';
import { wildcardToRegExp } from './automationRules';
import { notifyDesktop } from './notifications';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** What happened, for scripts run by an automation (`fp.event`). */
export interface AutomationContext {
  type: string;
  [key: string]: unknown;
}

export interface RunOptions {
  /** Passed to the script as `fp.event`. */
  event?: AutomationContext | null;
  /** Lines the script logs (default: the macro console). */
  onLog?: (line: string) => void;
  /** Stop the script after this long (default 30 minutes). */
  timeoutMs?: number;
  /** Test run: calls that change something say what they would do instead. */
  testRun?: boolean;
}

/** A call that failed, also when the script caught the error. */
export interface CallProblem {
  call: string;
  message: string;
}

export interface RunResult {
  /** Calls the script made. */
  calls: number;
  problems: CallProblem[];
}

const toEntry = (e: { name: string; path: string; entry_type: string; size?: number | null; modified?: string | null }) => ({
  name: e.name,
  path: e.path,
  isDir: e.entry_type === 'directory',
  size: e.size || 0,
  modified: e.modified ?? null,
});

/**
 * The connection a script means: a saved connection's name or id (opened
 * when needed), an open connection's id, or null / 'local' for this computer.
 * Returns 'local' or an open connection id.
 */
export async function resolveConnection(where: unknown, log?: (line: string) => void): Promise<string> {
  if (where === null || where === undefined || where === '' || where === 'local') return 'local';
  if (typeof where !== 'string') throw new Error(`Expected a connection name, got ${JSON.stringify(where)}`);
  const store = useConnectionStore.getState();
  if (store.sessions[where]) return where;
  const wanted = where.trim().toLowerCase();
  const profile =
    store.profiles.find((p) => p.id === where) ?? store.profiles.find((p) => p.name.trim().toLowerCase() === wanted);
  if (!profile) {
    const names = store.profiles.map((p) => `'${p.name}'`).slice(0, 12);
    throw new Error(
      `No saved connection named '${where}'.` +
        (names.length ? ` Your saved connections: ${names.join(', ')}${store.profiles.length > 12 ? ', …' : ''}.` : ' Save the connection first.')
    );
  }
  const { connectionId, opened } = await store.connectInBackground(profile);
  if (!connectionId) throw new Error(`Could not connect to ${profile.name}`);
  if (opened) log?.(`Connected to ${profile.name}`);
  return connectionId;
}

/**
 * The saved connection a script means, for work that opens its own
 * connection (sync): null for this computer, else a profile id.
 */
export function resolveProfile(where: unknown): string | null {
  if (where === null || where === undefined || where === '' || where === 'local') return null;
  if (typeof where !== 'string') throw new Error(`Expected a connection name, got ${JSON.stringify(where)}`);
  const store = useConnectionStore.getState();
  const session = store.sessions[where];
  if (session?.profileId) return session.profileId;
  const wanted = where.trim().toLowerCase();
  const profile =
    store.profiles.find((p) => p.id === where) ?? store.profiles.find((p) => p.name.trim().toLowerCase() === wanted);
  if (!profile) throw new Error(`No saved connection named '${where}'.`);
  return profile.id;
}

export interface FindOptions {
  /** Name patterns, e.g. "*.csv, *.tsv" (default: everything). */
  pattern?: string;
  /** 'files' (default), 'folders' or 'both'. */
  what?: 'files' | 'folders' | 'both';
  /** Look in subfolders too. */
  recursive?: boolean;
  /** Only items last changed more than this many days ago. */
  olderThanDays?: number;
  /** Only items changed in the last this many days. */
  newerThanDays?: number;
  minBytes?: number;
  maxBytes?: number;
}

/** Folders and entries `find` looks at, at most. */
const FIND_MAX_FOLDERS = 2000;
const FIND_MAX_RESULTS = 10000;

/** The parent folder and name of a path. */
function splitPath(path: string): { parent: string; name: string } {
  const trimmed = path.replace(/[/\\]+$/, '') || path;
  const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  let parent = sep > 0 ? trimmed.slice(0, sep) : sep === 0 ? '/' : '.';
  if (/^[a-zA-Z]:$/.test(parent)) parent += '\\';
  return { parent, name: trimmed.slice(sep + 1) };
}

/**
 * What a chat webhook expects: Slack and Mattermost read `text`, Discord
 * `content`, Teams (workflow webhooks) an Adaptive Card; anything else gets
 * both text fields.
 */
export function webhookPayload(url: string, message: string): unknown {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  if (host.endsWith('discord.com') || host.endsWith('discordapp.com')) return { content: message.slice(0, 2000) };
  if (host.endsWith('logic.azure.com') || host.endsWith('webhook.office.com') || host.includes('powerautomate') || host.includes('powerplatform')) {
    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: { type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text: message, wrap: true }] },
        },
      ],
    };
  }
  if (host.endsWith('hooks.slack.com')) return { text: message };
  return { text: message, content: message };
}

/** How a place reads in the log: "Shop server:/var/www" or "C:\\Reports". */
function placeName(connId: string, path: string): string {
  if (connId === 'local') return path;
  const store = useConnectionStore.getState();
  if (connId.startsWith('profile:')) {
    const profile = store.profiles.find((p) => p.id === connId.slice(8));
    return `${profile?.name ?? 'a deleted connection'}:${path}`;
  }
  const session = store.sessions[connId];
  const name = store.profiles.find((p) => p.id === session?.profileId)?.name ?? session?.info.host ?? connId;
  return `${name}:${path}`;
}

/** The calls a script can make (`await fp.name(...)`). See lib/fpApi.ts. */
/** A change a workflow made on a server, for later steps (e.g. clear a CDN's cache of just those files). */
export interface RunChange {
  connectionId: string;
  path: string;
  change: 'upload' | 'delete' | 'rename';
  isDir?: boolean;
  from?: string;
}

/**
 * Where a folder copy put its files, from its report (sent just before it
 * ends): the destination paths, or null when it was one file.
 */
async function copiedPaths(transferId: string): Promise<string[] | null> {
  for (let i = 0; i < 10; i++) {
    const report = useTransferStore.getState().reports[transferId];
    if (report) return report.copied_paths ?? [];
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

export function createApi(log: (line: string) => void, testRun = false, record: (c: RunChange) => void = () => {}) {
  const resolve = (where: unknown) => resolveConnection(where, log);
  /** What a copy changed: the files of a folder copy, else the one file. */
  const recordCopy = async (transferId: string, dest: string, toPath: string) => {
    if (dest === 'local') return;
    const paths = await copiedPaths(transferId);
    if (paths === null) record({ connectionId: dest, path: toPath, change: 'upload' });
    else for (const p of paths) record({ connectionId: dest, path: p, change: 'upload' });
  };
  /** null for this computer, as the transfer commands expect. */
  const transferId = (id: string) => (id === 'local' ? null : id);
  const wouldDo = (what: string) => {
    log(`[test run] Would ${what}`);
    return true;
  };
  // In a test run, what earlier calls would have made: a later step that uses
  // it (delete the .enc copy, list the new folder) then works as for real.
  const made = new Set<string>();
  const placeKey = (connId: string, path: string) => `${connId}|${path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()}`;
  const wouldMake = (connId: string, path: string) => made.add(placeKey(connId, path));
  const wasMade = (connId: string, path: string) => made.has(placeKey(connId, path));

  return {
    log: (...parts: unknown[]) => {
      log(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '));
    },

    connections: () =>
      Object.values(useConnectionStore.getState().sessions).map((s) => ({
        id: s.info.connection_id,
        name: useConnectionStore.getState().profiles.find((p) => p.id === s.profileId)?.name ?? s.info.host,
        host: s.info.host,
        protocol: s.info.protocol,
      })),

    connect: async (name: string) => {
      const id = await resolve(name);
      if (id === 'local') throw new Error('Give the name of a saved connection');
      return id;
    },

    list: async (where: unknown, path: string) => {
      const c = await resolve(where);
      // A folder an earlier step would have made is empty in a test run.
      if (testRun && wasMade(c, path)) return [];
      const res = c === 'local' ? await api.listLocalDirectory(path) : await api.listDirectory(c, path);
      return res.entries.filter((e) => e.path !== 'PARENT_DIR').map(toEntry);
    },

    copy: async (from: unknown, fromPath: string, to: unknown, toPath: string) => {
      const [src, dest] = [await resolve(from), await resolve(to)];
      if (testRun) {
        wouldMake(dest, toPath);
        return wouldDo(`copy ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      }
      log(`Copying ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      const id = await api.migrateFolders(transferId(src), fromPath, transferId(dest), toPath, false, { skipUnchanged: true });
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Copy ${t.status}`);
      await recordCopy(id, dest, toPath);
      return true;
    },

    move: async (from: unknown, fromPath: string, to: unknown, toPath: string) => {
      const [src, dest] = [await resolve(from), await resolve(to)];
      if (testRun) {
        wouldMake(dest, toPath);
        return wouldDo(`move ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      }
      log(`Moving ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      const id = await api.migrateFolders(transferId(src), fromPath, transferId(dest), toPath, true);
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Move ${t.status}`);
      await recordCopy(id, dest, toPath);
      if (src !== 'local') record({ connectionId: src, path: fromPath, change: 'delete' });
      return true;
    },

    delete: async (where: unknown, path: string) => {
      const c = await resolve(where);
      // Look the item up in its folder to know whether it is a folder (and
      // that it exists, also in a test run).
      const trimmed = path.replace(/[/\\]+$/, '') || path;
      const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
      let parent = sep > 0 ? trimmed.slice(0, sep) : sep === 0 ? '/' : '.';
      if (/^[a-zA-Z]:$/.test(parent)) parent += '\\';
      const name = trimmed.slice(sep + 1);
      if (testRun && wasMade(c, trimmed)) return wouldDo(`delete ${placeName(c, trimmed)} (made earlier in this run)`);
      const listing = c === 'local' ? await api.listLocalDirectory(parent) : await api.listDirectory(c, parent);
      const entry = listing.entries.find((e) => e.path === trimmed || e.name === name);
      if (!entry) throw new Error(`Not found: ${placeName(c, path)}`);
      const isDir = entry.entry_type === 'directory';
      if (testRun) return wouldDo(`delete ${isDir ? 'the folder ' : ''}${placeName(c, entry.path)}`);
      log(`Deleting ${placeName(c, entry.path)}`);
      await api.deleteEntry(c, entry.path, isDir);
      if (c !== 'local') record({ connectionId: c, path: entry.path, change: 'delete', isDir });
      return true;
    },

    rename: async (where: unknown, oldPath: string, newName: string) => {
      if (/[/\\]/.test(newName)) throw new Error('The new name cannot contain / or \\');
      const c = await resolve(where);
      const slash = Math.max(oldPath.lastIndexOf('/'), oldPath.lastIndexOf('\\'));
      const newPath = (slash >= 0 ? oldPath.slice(0, slash + 1) : '') + newName;
      if (testRun) {
        wouldMake(c, newPath);
        wouldDo(`rename ${placeName(c, oldPath)} → ${newName}`);
        return newPath;
      }
      log(`Renaming ${placeName(c, oldPath)} → ${newName}`);
      await api.renameEntry(c, oldPath, newPath);
      if (c !== 'local') record({ connectionId: c, path: newPath, change: 'rename', from: oldPath });
      return newPath;
    },

    mkdir: async (where: unknown, path: string, recursive = true) => {
      const c = await resolve(where);
      if (testRun) {
        wouldMake(c, path);
        return wouldDo(`create the folder ${placeName(c, path)}`);
      }
      await api.createDirectory(c, path, recursive);
      return true;
    },

    chmod: async (where: unknown, path: string, permissions: string) => {
      const c = await resolve(where);
      if (testRun) return wouldDo(`set permissions ${permissions} on ${placeName(c, path)}`);
      await api.setPermissions(c, path, permissions);
      return true;
    },

    readText: async (where: unknown, path: string) => api.readFileContent(await resolve(where), path),

    writeText: async (where: unknown, path: string, content: string) => {
      const c = await resolve(where);
      if (testRun) {
        wouldMake(c, path);
        return wouldDo(`write ${String(content ?? '').length} characters to ${placeName(c, path)}`);
      }
      await api.writeFileContent(c, path, content);
      if (c !== 'local') record({ connectionId: c, path, change: 'upload' });
      return true;
    },

    shareLink: async (where: unknown, path: string, hours?: number) => {
      const c = await resolve(where);
      const h = Math.min(168, Math.max(1, Math.round(Number(hours) || 24)));
      const session = c === 'local' ? undefined : useConnectionStore.getState().sessions[c];
      if (c === 'local' || (session && !session.info.capabilities?.can_presign)) {
        throw new Error(`${c === 'local' ? 'Files on this computer' : placeName(c, path)} cannot have download links: only cloud storage (S3 and similar) can make them`);
      }
      if (testRun) {
        wouldDo(`make a ${h}-hour download link for ${placeName(c, path)}`);
        return 'https://example.com/test-run-link';
      }
      log(`Making a ${h}-hour download link for ${placeName(c, path)}`);
      return api.generateShareLink(c, path, h * 3600);
    },

    downloadUrl: async (url: string, to: unknown, folder: string) => {
      const c = await resolve(to);
      if (testRun) return wouldDo(`download ${url} into ${placeName(c, folder)}`);
      log(`Downloading ${url}`);
      return api.downloadUrlToPath(url, transferId(c), folder);
    },

    encrypt: async (srcPath: string, destPath: string, password: string) => {
      if (!testRun) return api.encryptFile(srcPath, destPath, password || '');
      wouldMake('local', destPath);
      return wouldDo(`encrypt ${srcPath} → ${destPath}`);
    },
    decrypt: async (srcPath: string, destPath: string, password: string) => {
      if (!testRun) return api.decryptFile(srcPath, destPath, password || '');
      wouldMake('local', destPath);
      return wouldDo(`decrypt ${srcPath} → ${destPath}`);
    },

    /** Send a message to a Slack / Discord / Teams style webhook. */
    notify: async (webhookUrl: string, message: string) => {
      if (!/^https?:\/\//i.test(String(webhookUrl ?? ''))) throw new Error('fp.notify needs a webhook address (https://…)');
      if (testRun) return wouldDo(`post to the webhook: ${message}`);
      const response = await api.webRequest({
        url: webhookUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookPayload(webhookUrl, String(message ?? ''))),
      });
      if (!response.ok) throw new Error(`Webhook failed: ${response.status} ${response.body.slice(0, 200)}`);
      return true;
    },

    /** Show a notification in the app. */
    toast: (message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
      useAlertStore.getState().addAlert(String(message), type);
      return true;
    },

    /** The file or folder at a path, or null if there is none. */
    stat: async (where: unknown, path: string) => {
      const c = await resolve(where);
      const { parent, name } = splitPath(path);
      const listing = c === 'local' ? await api.listLocalDirectory(parent) : await api.listDirectory(c, parent);
      const entry = listing.entries.find((e) => e.path !== 'PARENT_DIR' && (e.name === name || e.path === path));
      return entry ? toEntry(entry) : null;
    },

    exists: async (where: unknown, path: string) => {
      try {
        const c = await resolve(where);
        if (testRun && wasMade(c, path)) return true;
        const { parent, name } = splitPath(path);
        const listing = c === 'local' ? await api.listLocalDirectory(parent) : await api.listDirectory(c, parent);
        return listing.entries.some((e) => e.path !== 'PARENT_DIR' && (e.name === name || e.path === path));
      } catch (err) {
        // A missing parent folder means it doesn't exist; anything else
        // (no connection) is a real problem.
        if (/not found|no such|cannot find|does not exist|not exist/i.test(String(err))) return false;
        throw err;
      }
    },

    /** Files (and/or folders) in a folder that match, newest first. */
    find: async (where: unknown, folder: string, options: FindOptions = {}) => {
      const c = await resolve(where);
      const patterns = (options.pattern ?? '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map(wildcardToRegExp);
      const what = options.what ?? 'files';
      const now = Date.now();
      const day = 86_400_000;
      const results: ReturnType<typeof toEntry>[] = [];
      const queue = [folder];
      let folders = 0;
      while (queue.length > 0) {
        const dir = queue.shift()!;
        if (++folders > FIND_MAX_FOLDERS) {
          log(`Stopped looking after ${FIND_MAX_FOLDERS} folders`);
          break;
        }
        const listing = c === 'local' ? await api.listLocalDirectory(dir) : await api.listDirectory(c, dir);
        for (const raw of listing.entries) {
          if (raw.path === 'PARENT_DIR' || raw.name === '.' || raw.name === '..') continue;
          const e = toEntry(raw);
          if (e.isDir && options.recursive) queue.push(e.path);
          if (e.isDir ? what === 'files' : what === 'folders') continue;
          if (patterns.length && !patterns.some((re) => re.test(e.name))) continue;
          const modified = e.modified ? new Date(e.modified).getTime() : NaN;
          if (options.olderThanDays !== undefined && !(modified < now - options.olderThanDays * day)) continue;
          if (options.newerThanDays !== undefined && !(modified >= now - options.newerThanDays * day)) continue;
          if (options.minBytes !== undefined && e.size < options.minBytes) continue;
          if (options.maxBytes !== undefined && e.size > options.maxBytes) continue;
          results.push(e);
          if (results.length >= FIND_MAX_RESULTS) break;
        }
        if (results.length >= FIND_MAX_RESULTS) break;
      }
      const time = (e: { modified: string | null }) => (e.modified ? new Date(e.modified).getTime() : 0);
      return results.sort((a, b) => time(b) - time(a));
    },

    /** Keep the newest `count` items of a folder (that match) and delete the rest. Returns what was deleted. */
    keepNewest: async (where: unknown, folder: string, count: number, options: FindOptions = {}) => {
      const c = await resolve(where);
      const items = await createApi(log, testRun).find(c, folder, { what: 'both', ...options, recursive: false });
      let keep = Math.max(0, Math.floor(Number(count) || 0));
      if (testRun) {
        // What this run would have just made there is the newest.
        const inFolder = placeKey(c, folder) + '/';
        const newOnes = [...made].filter((k) => k.startsWith(inFolder) && !k.slice(inFolder.length).includes('/')).length;
        keep = Math.max(0, keep - newOnes);
      }
      const extra = items.slice(keep);
      if (extra.length === 0) {
        log(`${items.length} item(s) in ${placeName(c, folder)}: nothing to delete`);
        return [];
      }
      for (const e of extra) {
        if (testRun) wouldDo(`delete ${placeName(c, e.path)} (keeping the newest ${keep})`);
        else {
          log(`Deleting ${placeName(c, e.path)} (keeping the newest ${keep})`);
          await api.deleteEntry(c, e.path, e.isDir);
        }
      }
      return extra.map((e) => e.path);
    },

    /**
     * Copy only new and changed files from one folder to another, with the
     * scheduled jobs' engine. Resolves when done: { status, message }.
     */
    sync: async (from: unknown, fromPath: string, to: unknown, toPath: string, options: { exclude?: string[]; name?: string } = {}) => {
      const srcProfile = resolveProfile(from);
      const destProfile = resolveProfile(to);
      const label = (p: string | null, path: string) => placeName(p === null ? 'local' : `profile:${p}`, path);
      if (testRun) {
        // The preview needs open connections.
        const [src, dest] = [await resolve(from), await resolve(to)];
        const preview = await api.previewMigration(transferId(src), fromPath, transferId(dest), toPath, true, options.exclude ?? []);
        wouldDo(
          `sync ${placeName(src, fromPath)} → ${placeName(dest, toPath)}: copy ${preview.to_copy} of ${preview.files} file(s), ${preview.unchanged} unchanged`
        );
        return { status: 'success', message: `Would copy ${preview.to_copy} file(s)` };
      }
      log(`Syncing ${label(srcProfile, fromPath)} → ${label(destProfile, toPath)}`);
      // Listen before starting: a sync with nothing to copy can finish at once.
      // Results that arrive before the job id is known are kept and matched after.
      const early = new Map<string, { status: string; message: string }>();
      let resolveDone: (r: { status: string; message: string }) => void = () => {};
      const finished = new Promise<{ status: string; message: string }>((r) => (resolveDone = r));
      let started: { job_id: string; transfer_id: string } | undefined;
      const unlisten = await listen<{ job_id: string; status: string; message: string }>('sync-job-finished', (e) => {
        const result = { status: e.payload.status, message: e.payload.message };
        if (!started) early.set(e.payload.job_id, result);
        else if (e.payload.job_id === started.job_id) resolveDone(result);
      });
      try {
        started = await invoke<{ job_id: string; transfer_id: string }>('run_sync_once', {
          sync: {
            name: options.name ?? 'Workflow',
            source_profile: srcProfile,
            source_path: fromPath,
            dest_profile: destProfile,
            dest_path: toPath,
            options: { skip_unchanged: true, concurrency: 4, exclude: options.exclude ?? [] },
          },
        });
        const already = early.get(started.job_id);
        if (already) resolveDone(already);
        const result = await finished;
        log(`Sync ${result.status}: ${result.message}`);
        // The files it copied, for later steps (a sync to a server).
        if (destProfile !== null && result.status !== 'failed' && result.status !== 'cancelled') {
          const dest = await resolve(to);
          for (const p of (await copiedPaths(started.transfer_id)) ?? []) record({ connectionId: dest, path: p, change: 'upload' });
        }
        if (result.status === 'failed' || result.status === 'cancelled') throw new Error(result.message);
        if (result.status === 'partial') throw new Error(`Some files failed: ${result.message}`);
        // The id stays the same for these two folders: its conflicts can be reviewed.
        return { ...result, jobId: started.job_id, sourceProfile: srcProfile, destProfile: destProfile };
      } finally {
        unlisten();
      }
    },

    /** Zip (or .tar.gz) a file or folder into an archive in the same folder. Returns the archive's path. */
    zip: async (where: unknown, path: string, archiveName: string) => {
      if (/[/\\]/.test(archiveName)) throw new Error('The archive name cannot contain / or \\');
      if (!/\.(zip|tar\.gz|tgz|tar)$/i.test(archiveName)) throw new Error('The archive name must end with .zip, .tar.gz or .tgz');
      const c = await resolve(where);
      const { parent, name } = splitPath(path);
      const sep = parent.includes('\\') || /^[a-zA-Z]:/.test(parent) ? '\\' : '/';
      const archive = parent.replace(/[/\\]+$/, '') + sep + archiveName;
      if (testRun) {
        wouldMake(c, archive);
        wouldDo(`pack ${placeName(c, path)} into ${placeName(c, archive)}`);
        return archive;
      }
      log(`Packing ${placeName(c, path)} into ${archiveName}`);
      if (c === 'local') {
        await invoke('compress_local', { sources: [path], destArchive: archive });
      } else {
        const credentials = useConnectionStore.getState().sshCredentials(c);
        if (!credentials) throw new Error('Packing on a server needs an SFTP (SSH) connection');
        await invoke('compress_remote', { credentials, parentDir: parent, sources: [name], destArchiveName: archiveName });
      }
      return archive;
    },

    /** Unpack a .zip / .tar.gz archive into a folder. */
    unzip: async (where: unknown, archive: string, folder: string) => {
      const c = await resolve(where);
      if (testRun) return wouldDo(`unpack ${placeName(c, archive)} into ${placeName(c, folder)}`);
      log(`Unpacking ${placeName(c, archive)} into ${folder}`);
      if (c === 'local') {
        await invoke('decompress_local', { archivePath: archive, destDir: folder });
      } else {
        const credentials = useConnectionStore.getState().sshCredentials(c);
        if (!credentials) throw new Error('Unpacking on a server needs an SFTP (SSH) connection');
        await invoke('decompress_remote', { credentials, archivePath: archive, destDir: folder });
      }
      return true;
    },

    /** Call a web address. Resolves with { status, ok, body } (body at most 100 000 characters). */
    http: async (url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      if (!/^https?:\/\//i.test(String(url ?? ''))) throw new Error('A web address starts with https:// or http://');
      const method = (options.method || 'GET').toUpperCase();
      if (testRun && method !== 'GET' && method !== 'HEAD') {
        wouldDo(`${method} ${url}`);
        return { status: 0, ok: true, body: '' };
      }
      log(`${method} ${url}`);
      const response = await api.webRequest({ url, method, headers: options.headers, body: method === 'GET' || method === 'HEAD' ? undefined : options.body });
      const body = response.body.slice(0, 100_000);
      if (!response.ok) throw new Error(`${url} answered ${response.status}: ${body.slice(0, 200)}`);
      return { status: response.status, ok: response.ok, body };
    },

    /** A notification from the system (Windows, macOS, Linux). */
    desktopNotify: async (title: string, message: string) => {
      if (testRun) return wouldDo(`show the notification “${title}: ${message}”`);
      await notifyDesktop('jobs', String(title), String(message), { evenIfFocused: true });
      return true;
    },

    /** Run a command over SSH on a saved or open connection. */
    ssh: async (server: unknown, command: string) => {
      // Scripts written before names worked pass the credentials themselves.
      if (server && typeof server === 'object') {
        if (testRun) return wouldDo(`run on the server: ${command}`) && '';
        return api.executeSshCommand(server as never, command);
      }
      const c = await resolve(server);
      if (c === 'local') throw new Error('fp.ssh needs the name of a server');
      const credentials = useConnectionStore.getState().sshCredentials(c);
      if (!credentials) throw new Error(`${placeName(c, '').replace(/:$/, '')} is not an SSH connection`);
      if (testRun) return wouldDo(`run on ${placeName(c, '').replace(/:$/, '')}: ${command}`) && '';
      return api.executeSshCommand(credentials, command);
    },
  };
}

type SandboxApi = ReturnType<typeof createApi>;

// The worker: an `fp` proxy whose calls are sent to the app, and the script.
// The script is part of the worker's own source (no eval), so it runs under
// the app's content security policy; a syntax error fails the worker load.
const WORKER_SOURCE = `
let seq = 0;
const pending = new Map();
let event = null;
const call = (method, args) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  postMessage({ type: 'call', id, method, args });
});
const fp = new Proxy({}, {
  get(_, name) {
    if (name === 'event') return event;
    if (name === 'sleep') return (ms) => new Promise((r) => setTimeout(r, ms));
    if (name === 'then') return undefined;
    return (...args) => call(String(name), args);
  },
});
self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'result') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error !== undefined) p.reject(new Error(m.error)); else p.resolve(m.value);
  } else if (m.type === 'run') {
    event = m.event;
    try {
      await __script(fp);
      postMessage({ type: 'done' });
    } catch (err) {
      postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  }
};
`;

function workerSource(code: string): string {
  return `${WORKER_SOURCE}\nconst __script = async function (fp) {\n${code}\n};\n`;
}

const running = new Set<Worker>();

/** Stop every script that is running. */
export function stopAllScripts(): number {
  const n = running.size;
  for (const w of running) w.terminate();
  running.clear();
  return n;
}

export function runningScriptCount(): number {
  return running.size;
}

/**
 * Run a script. Resolves when it has finished, including work it started
 * without awaiting (e.g. a trailing `run();`); rejects with its error.
 */
export function runMacroInSandbox(code: string, options: RunOptions = {}): Promise<RunResult> {
  const log = options.onLog ?? ((line: string) => useMacroStore.getState().addLog(`[SCRIPT] ${line}`));
  const sandbox: SandboxApi = createApi(log, !!options.testRun);
  const result: RunResult = { calls: 0, problems: [] };
  const workerUrl = URL.createObjectURL(new Blob([workerSource(code)], { type: 'text/javascript' }));
  const worker = new Worker(workerUrl, { name: 'script' });
  running.add(worker);

  return new Promise<RunResult>((resolve, reject) => {
    let finishedTopLevel = false;
    let inFlight = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (idleTimer) clearTimeout(idleTimer);
      worker.terminate();
      running.delete(worker);
      URL.revokeObjectURL(workerUrl);
      if (err) reject(Object.assign(err, { result }));
      else resolve(result);
    };
    // Done once the script returned and no call has been pending for a
    // moment (calls it did not await may still be coming).
    const maybeDone = () => {
      if (!finishedTopLevel || inFlight > 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (inFlight === 0) finish();
      }, 1500);
    };
    const timeout = setTimeout(
      () => finish(new Error('The script took too long and was stopped.')),
      options.timeoutMs ?? 30 * 60 * 1000
    );

    worker.onmessage = async (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'call') {
        inFlight++;
        result.calls++;
        if (idleTimer) clearTimeout(idleTimer);
        const fn = (sandbox as Record<string, unknown>)[m.method];
        try {
          if (typeof fn !== 'function') throw new Error(`fp.${m.method} does not exist`);
          const value = await (fn as (...a: unknown[]) => unknown)(...(m.args ?? []));
          // Only plain data goes back to the worker.
          worker.postMessage({ type: 'result', id: m.id, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Counted even if the script catches it: the run then ends as
          // "finished with problems", not as a success.
          result.problems.push({ call: String(m.method), message });
          worker.postMessage({ type: 'result', id: m.id, error: message });
        } finally {
          inFlight--;
          maybeDone();
        }
      } else if (m.type === 'done') {
        finishedTopLevel = true;
        maybeDone();
      } else if (m.type === 'error') {
        finish(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      e.preventDefault();
      finish(new Error(e.message || 'The script failed'));
    };
    // A stopped worker never answers: treat termination via stopAllScripts.
    const origTerminate = worker.terminate.bind(worker);
    worker.terminate = () => {
      origTerminate();
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        if (idleTimer) clearTimeout(idleTimer);
        running.delete(worker);
        URL.revokeObjectURL(workerUrl);
        reject(Object.assign(new Error('Stopped'), { result }));
      }
    };
    worker.postMessage({ type: 'run', event: options.event ?? null });
  });
}

/** Names of the `fp` calls (see lib/fpApi.ts), plus `event` and `sleep`. */
export const SANDBOX_API_NAMES = ['event', ...FP_CALL_NAMES];

/** One line about how a run went, for logs and history. */
export function describeRun(result: RunResult | undefined, error?: unknown): string {
  if (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message === 'Stopped' ? 'Stopped' : `Failed: ${message}`;
  }
  const n = result?.problems.length ?? 0;
  if (n === 0) return 'Finished';
  return `Finished with ${n} problem${n === 1 ? '' : 's'}: ${result!.problems.map((p) => `fp.${p.call}: ${p.message}`).join('; ')}`;
}
