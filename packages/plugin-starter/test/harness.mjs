// Load the plugin the way FilePilot does (its code with a FilePilotAPI
// object, nothing else) and run its steps, commands and previews against
// files in memory. The same rules as in FilePilot: permissions, and only the
// files a step or command was given.
//
//   const plugin = await loadPlugin({ files: { '/docs/a.txt': 'hello' } });
//   await plugin.runStep('count-lines', { file: plugin.place('/docs/a.txt') });
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);

const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
const parentOf = (p) => norm(p).replace(/\/[^/]*$/, '') || '/';
const within = (folder, p) => norm(p) === norm(folder) || norm(p).startsWith(`${norm(folder)}/`);

/**
 * @param {{
 *   files?: Record<string, string | Uint8Array>,
 *   settings?: Record<string, string>,
 *   http?: (url: string, options: object) => Promise<object> | object,
 *   ssh?: (command: string) => Promise<string> | string,
 * }} [options]
 */
export async function loadPlugin({ files = {}, settings = {}, http, ssh } = {}) {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  const code = await readFile(new URL(manifest.entry || 'index.js', root), 'utf8');
  const permissions = new Set(manifest.permissions || []);
  const registered = { steps: new Map(), commands: new Map(), previews: new Map(), panels: new Map(), settings: new Map(), protocol: null };
  const record = { logs: [], notifications: [], requests: [], commands: [], written: {}, settings: { ...settings } };
  const store = new Map(Object.entries(files).map(([p, d]) => [norm(p), typeof d === 'string' ? new TextEncoder().encode(d) : d]));
  const need = (p, what) => {
    if (!permissions.has(p)) throw new Error(`${manifest.name} has no permission to ${what} (it needs "${p}" in manifest.json)`);
  };

  const FilePilotAPI = Object.freeze({
    registerStep: (id, fn) => registered.steps.set(id, fn),
    registerCommand: (id, fn) => registered.commands.set(id, fn),
    registerPreview: (id, fn) => registered.previews.set(id, fn),
    registerPanel: (id, options) => registered.panels.set(id, options),
    registerProtocol: (scheme, handler) => (registered.protocol = { scheme, handler }),
    registerSetting: (key, options) => registered.settings.set(key, options),
    refreshPanel: () => {},
    getSetting: async (key) => record.settings[key] ?? null,
    saveSetting: async (key, value) => void (record.settings[key] = String(value)),
    notify: async (title, body) => void record.notifications.push({ title, body }),
    log: (level, message) => void record.logs.push(`${level}: ${message}`),
    http: async (url, options = {}) => {
      need('network', 'use the internet');
      record.requests.push({ url, ...options });
      const r = http ? await http(url, options) : { status: 200, body: '' };
      return { status: 200, ok: (r.status ?? 200) < 400, headers: {}, body: '', ...r };
    },
  });
  // What a plugin has in FilePilot: the language, FilePilotAPI, and (with
  // "network") fetch. No require, no file system, no process.
  const sandbox = { FilePilotAPI, console, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout, atob, btoa };
  if (permissions.has('network')) sandbox.fetch = fetch;
  vm.runInNewContext(code, sandbox, { filename: manifest.entry || 'index.js' });

  // Everything in the manifest has code, and the code adds nothing it does not list.
  const c = manifest.contributes || {};
  for (const [kind, map] of [['steps', registered.steps], ['commands', registered.commands], ['previews', registered.previews]]) {
    const listed = (c[kind] || []).map((x) => x.id).sort();
    const coded = [...map.keys()].sort();
    if (JSON.stringify(listed) !== JSON.stringify(coded)) {
      throw new Error(`contributes.${kind} in manifest.json (${listed.join(', ') || 'none'}) and the code (${coded.join(', ') || 'none'}) differ`);
    }
  }

  /** The context of one run: it may only touch the places it was given. */
  const context = (places, extra, sshServer = null) => {
    const log = [];
    const ctx = Object.freeze({
      ...extra,
      log: async (m) => void log.push(String(m)),
      readFile: async (path) => {
        need('files:read', 'read files');
        if (!places.some((p) => (p.kind === 'file' ? norm(p.path) === norm(path) : within(p.path, path)))) {
          throw new Error(`${manifest.name} may only read the files it was given, not ${path}`);
        }
        const bytes = store.get(norm(path));
        if (!bytes) throw new Error(`No such file: ${path}`);
        return bytes;
      },
      readText: async (path) => new TextDecoder().decode(await ctx.readFile(path)),
      writeFile: async (path, data) => {
        need('files:write', 'save files');
        if (!places.some((p) => (p.kind === 'folder' ? within(p.path, path) : norm(parentOf(p.path)) === norm(parentOf(path))))) {
          throw new Error(`${manifest.name} may only save files next to the files it was given, not ${path}`);
        }
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        store.set(norm(path), bytes);
        record.written[norm(path)] = bytes;
      },
      ssh: async (command) => {
        need('ssh', 'run SSH commands');
        if (!sshServer) throw new Error(`${manifest.name} was given no server to run commands on`);
        record.commands.push(command);
        return ssh ? ssh(command) : '';
      },
    });
    return { ctx, log };
  };

  const message = (r) => (r === undefined || r === null ? undefined : typeof r === 'string' ? r : r.message);

  return {
    manifest,
    registered,
    record,
    /** A "location" value, as a step receives it. */
    place: (path, server = null) => ({ path, server }),

    /** Run a step with its values; { message, log }. A test run only calls steps with "changes": false. */
    async runStep(id, params = {}, { testRun = false } = {}) {
      const def = (c.steps || []).find((s) => s.id === id);
      if (testRun && def?.changes !== false) throw new Error(`FilePilot does not call “${id}” in test runs: it does not say "changes": false`);
      const places = [];
      let sshServer = null;
      for (const f of def?.fields || []) {
        const v = params[f.key];
        if (f.type === 'location' && v) {
          if (f.pick !== 'folder') places.push({ path: v.path, kind: 'file' });
          if (f.pick !== 'file') places.push({ path: v.path, kind: 'folder' });
        }
        if (f.type === 'connection' && v) sshServer ??= v;
      }
      const { ctx, log } = context(places, { testRun }, sshServer);
      return { message: message(await registered.steps.get(id)(params, ctx)), log };
    },

    /** Run a command on files (paths, or { path, isDir }); { message, log }. */
    async runCommand(id, files, { server = null } = {}) {
      const list = files.map((f) => (typeof f === 'string' ? { path: f, isDir: false } : f)).map((f) => ({ name: f.path.split('/').pop(), ...f }));
      const places = list.map((f) => ({ path: f.path, kind: f.isDir ? 'folder' : 'file' }));
      const { ctx, log } = context(places, { files: list, server }, server);
      return { message: message(await registered.commands.get(id)(ctx)), log };
    },

    /** The HTML a preview shows for a file. */
    async renderPreview(id, path) {
      need('files:read', 'show previews');
      const bytes = store.get(norm(path)) ?? new Uint8Array();
      const html = await registered.previews.get(id)({ name: path.split('/').pop(), path, size: bytes.length, bytes, text: () => new TextDecoder().decode(bytes) });
      if (typeof html !== 'string') throw new Error('A preview must return an HTML string');
      return html;
    },
  };
}
