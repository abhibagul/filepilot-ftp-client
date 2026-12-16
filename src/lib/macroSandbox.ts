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
import { waitForTransfer } from '../stores/transferStore';
import { FP_CALL_NAMES } from './fpApi';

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
  if (opened) log?.(`Connected to ${profile.name}`);
  return connectionId;
}

/** How a place reads in the log: "Shop server:/var/www" or "C:\\Reports". */
function placeName(connId: string, path: string): string {
  if (connId === 'local') return path;
  const store = useConnectionStore.getState();
  const session = store.sessions[connId];
  const name = store.profiles.find((p) => p.id === session?.profileId)?.name ?? session?.info.host ?? connId;
  return `${name}:${path}`;
}

/** The calls a script can make (`await fp.name(...)`). See lib/fpApi.ts. */
export function createApi(log: (line: string) => void, testRun = false) {
  const resolve = (where: unknown) => resolveConnection(where, log);
  /** null for this computer, as the transfer commands expect. */
  const transferId = (id: string) => (id === 'local' ? null : id);
  const wouldDo = (what: string) => {
    log(`[test run] Would ${what}`);
    return true;
  };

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
      const res = c === 'local' ? await api.listLocalDirectory(path) : await api.listDirectory(c, path);
      return res.entries.filter((e) => e.path !== 'PARENT_DIR').map(toEntry);
    },

    copy: async (from: unknown, fromPath: string, to: unknown, toPath: string) => {
      const [src, dest] = [await resolve(from), await resolve(to)];
      if (testRun) return wouldDo(`copy ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      log(`Copying ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      const id = await api.migrateFolders(transferId(src), fromPath, transferId(dest), toPath, false, { skipUnchanged: true });
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Copy ${t.status}`);
      return true;
    },

    move: async (from: unknown, fromPath: string, to: unknown, toPath: string) => {
      const [src, dest] = [await resolve(from), await resolve(to)];
      if (testRun) return wouldDo(`move ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      log(`Moving ${placeName(src, fromPath)} → ${placeName(dest, toPath)}`);
      const id = await api.migrateFolders(transferId(src), fromPath, transferId(dest), toPath, true);
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Move ${t.status}`);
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
      const listing = c === 'local' ? await api.listLocalDirectory(parent) : await api.listDirectory(c, parent);
      const entry = listing.entries.find((e) => e.path === trimmed || e.name === name);
      if (!entry) throw new Error(`Not found: ${placeName(c, path)}`);
      const isDir = entry.entry_type === 'directory';
      if (testRun) return wouldDo(`delete ${isDir ? 'the folder ' : ''}${placeName(c, entry.path)}`);
      log(`Deleting ${placeName(c, entry.path)}`);
      await api.deleteEntry(c, entry.path, isDir);
      return true;
    },

    rename: async (where: unknown, oldPath: string, newName: string) => {
      if (/[/\\]/.test(newName)) throw new Error('The new name cannot contain / or \\');
      const c = await resolve(where);
      const slash = Math.max(oldPath.lastIndexOf('/'), oldPath.lastIndexOf('\\'));
      const newPath = (slash >= 0 ? oldPath.slice(0, slash + 1) : '') + newName;
      if (testRun) {
        wouldDo(`rename ${placeName(c, oldPath)} → ${newName}`);
        return newPath;
      }
      log(`Renaming ${placeName(c, oldPath)} → ${newName}`);
      await api.renameEntry(c, oldPath, newPath);
      return newPath;
    },

    mkdir: async (where: unknown, path: string, recursive = true) => {
      const c = await resolve(where);
      if (testRun) return wouldDo(`create the folder ${placeName(c, path)}`);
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
      if (testRun) return wouldDo(`write ${String(content ?? '').length} characters to ${placeName(c, path)}`);
      await api.writeFileContent(c, path, content);
      return true;
    },

    downloadUrl: async (url: string, to: unknown, folder: string) => {
      const c = await resolve(to);
      if (testRun) return wouldDo(`download ${url} into ${placeName(c, folder)}`);
      log(`Downloading ${url}`);
      return api.downloadUrlToPath(url, transferId(c), folder);
    },

    encrypt: async (srcPath: string, destPath: string, password: string) =>
      testRun ? wouldDo(`encrypt ${srcPath} → ${destPath}`) : api.encryptFile(srcPath, destPath, password || ''),
    decrypt: async (srcPath: string, destPath: string, password: string) =>
      testRun ? wouldDo(`decrypt ${srcPath} → ${destPath}`) : api.decryptFile(srcPath, destPath, password || ''),

    /** Send a message to a Slack / Discord / Teams style webhook. */
    notify: async (webhookUrl: string, message: string) => {
      if (!/^https?:\/\//i.test(String(webhookUrl ?? ''))) throw new Error('fp.notify needs a webhook address (https://…)');
      if (testRun) return wouldDo(`post to the webhook: ${message}`);
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: message, text: message }),
      });
      if (!response.ok) throw new Error(`Webhook failed: ${response.status} ${response.statusText}`);
      return true;
    },

    /** Show a notification in the app. */
    toast: (message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
      useAlertStore.getState().addAlert(String(message), type);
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
