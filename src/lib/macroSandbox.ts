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
}

const toEntry = (e: { name: string; path: string; entry_type: string; size?: number | null; modified?: string | null }) => ({
  name: e.name,
  path: e.path,
  isDir: e.entry_type === 'directory',
  size: e.size || 0,
  modified: e.modified ?? null,
});

/** The calls a script can make (`await fp.name(...)`). */
function createApi(log: (line: string) => void) {
  const conn = (id: string | null | undefined) => id || 'local';
  return {
    log: (...parts: unknown[]) => {
      log(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '));
    },

    /** Open connections: [{ id, name, host, protocol }]. */
    connections: () =>
      Object.values(useConnectionStore.getState().sessions).map((s) => ({
        id: s.info.connection_id,
        name: useConnectionStore.getState().profiles.find((p) => p.id === s.profileId)?.name ?? s.info.host,
        host: s.info.host,
        protocol: s.info.protocol,
      })),

    /** Connect a saved connection by name (or id); returns its connection id. */
    connect: async (nameOrId: string) => {
      const { profiles } = useConnectionStore.getState();
      const profile =
        profiles.find((p) => p.id === nameOrId) ??
        profiles.find((p) => p.name.toLowerCase() === String(nameOrId).toLowerCase());
      if (!profile) throw new Error(`No saved connection named "${nameOrId}"`);
      const { connectionId } = await useConnectionStore.getState().connectInBackground(profile);
      log(`Connected to ${profile.name}`);
      return connectionId;
    },

    list: async (connectionId: string | null, path: string) => {
      const res = connectionId ? await api.listDirectory(connectionId, path) : await api.listLocalDirectory(path);
      return res.entries.filter((e) => e.path !== 'PARENT_DIR').map(toEntry);
    },

    /** Copy a file or folder; waits until it is done. */
    copy: async (srcConnId: string | null, srcPath: string, destConnId: string | null, destPath: string) => {
      log(`Copying ${srcConnId ? 'server' : 'local'}:${srcPath} → ${destConnId ? 'server' : 'local'}:${destPath}`);
      const id = await api.migrateFolders(srcConnId, srcPath, destConnId, destPath, false, { skipUnchanged: true });
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Copy ${t.status}`);
      return true;
    },

    /** Move a file or folder; waits until it is done. */
    move: async (srcConnId: string | null, srcPath: string, destConnId: string | null, destPath: string) => {
      log(`Moving ${srcPath} → ${destPath}`);
      const id = await api.migrateFolders(srcConnId, srcPath, destConnId, destPath, true);
      const t = await waitForTransfer(id);
      if (t.status !== 'completed') throw new Error(t.error || `Move ${t.status}`);
      return true;
    },

    delete: async (connectionId: string | null, path: string) => {
      log(`Deleting ${path}`);
      const c = conn(connectionId);
      // Look the item up in its folder to know whether it is a folder.
      const trimmed = path.replace(/[/\\]+$/, '') || path;
      const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
      let parent = sep > 0 ? trimmed.slice(0, sep) : sep === 0 ? '/' : '.';
      if (/^[a-zA-Z]:$/.test(parent)) parent += '\\';
      const name = trimmed.slice(sep + 1);
      const listing = c === 'local' ? await api.listLocalDirectory(parent) : await api.listDirectory(c, parent);
      const entry = listing.entries.find((e) => e.path === trimmed || e.name === name);
      if (!entry) throw new Error(`Not found: ${path}`);
      await api.deleteEntry(c, entry.path, entry.entry_type === 'directory');
      return true;
    },

    /** Rename within the same folder. */
    rename: async (connectionId: string | null, oldPath: string, newName: string) => {
      const slash = Math.max(oldPath.lastIndexOf('/'), oldPath.lastIndexOf('\\'));
      const newPath = (slash >= 0 ? oldPath.slice(0, slash + 1) : '') + newName;
      log(`Renaming ${oldPath} → ${newName}`);
      await api.renameEntry(conn(connectionId), oldPath, newPath);
      return newPath;
    },

    mkdir: async (connectionId: string | null, path: string, recursive = true) => {
      await api.createDirectory(conn(connectionId), path, recursive);
      return true;
    },

    chmod: async (connectionId: string | null, path: string, permissions: string) => {
      await api.setPermissions(conn(connectionId), path, permissions);
      return true;
    },

    readText: async (connectionId: string | null, path: string) => api.readFileContent(conn(connectionId), path),

    writeText: async (connectionId: string | null, path: string, content: string) => {
      await api.writeFileContent(conn(connectionId), path, content);
      return true;
    },

    downloadUrl: async (url: string, destConnId: string | null, destPath: string) => {
      log(`Downloading ${url}`);
      return api.downloadUrlToPath(url, destConnId, destPath);
    },

    encrypt: async (srcPath: string, destPath: string, password: string) => api.encryptFile(srcPath, destPath, password || ''),
    decrypt: async (srcPath: string, destPath: string, password: string) => api.decryptFile(srcPath, destPath, password || ''),

    /** Send a message to a Slack / Discord / Teams style webhook. */
    notify: async (webhookUrl: string, message: string) => {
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

    ssh: async (credentials: unknown, command: string) => api.executeSshCommand(credentials as never, command),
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
export function runMacroInSandbox(code: string, options: RunOptions = {}): Promise<void> {
  const log = options.onLog ?? ((line: string) => useMacroStore.getState().addLog(`[SCRIPT] ${line}`));
  const sandbox: SandboxApi = createApi(log);
  const workerUrl = URL.createObjectURL(new Blob([workerSource(code)], { type: 'text/javascript' }));
  const worker = new Worker(workerUrl, { name: 'script' });
  running.add(worker);

  return new Promise<void>((resolve, reject) => {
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
      if (err) reject(err);
      else resolve();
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
        if (idleTimer) clearTimeout(idleTimer);
        const fn = (sandbox as Record<string, unknown>)[m.method];
        try {
          if (typeof fn !== 'function') throw new Error(`fp.${m.method} does not exist`);
          const value = await (fn as (...a: unknown[]) => unknown)(...(m.args ?? []));
          // Only plain data goes back to the worker.
          worker.postMessage({ type: 'result', id: m.id, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) });
        } catch (err) {
          worker.postMessage({ type: 'result', id: m.id, error: err instanceof Error ? err.message : String(err) });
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
        reject(new Error('Stopped'));
      }
    };
    worker.postMessage({ type: 'run', event: options.event ?? null });
  });
}

/** Names of the `fp` calls, for the editor's help and autocomplete. */
export const SANDBOX_API_NAMES = [
  'event',
  'log',
  'sleep',
  'connections',
  'connect',
  'list',
  'copy',
  'move',
  'delete',
  'rename',
  'mkdir',
  'chmod',
  'readText',
  'writeText',
  'downloadUrl',
  'encrypt',
  'decrypt',
  'notify',
  'toast',
  'ssh',
];
