// Runs each plugin in its own Web Worker.
//
// A worker has no access to the app window, the Tauri bridge, saved
// connections or the DOM. The only way out is the message channel below, and
// the app decides what each message may do: a plugin can register the
// connection type and panels its manifest declares, read and write its own
// settings, log and show a notification. Internet access is removed unless the
// manifest asks for the "network" permission.
//
// Plugin code is placed in the worker's own script (no eval), so it also runs
// under the app's content security policy.

import {
  contributionAbilities,
  declaredPermissions,
  PERMISSION_TEXT,
  type Contributions,
} from './pluginContributions';
import { platformName } from './platform';

export { PERMISSION_TEXT, declaredPermissions };

export interface PluginHostManifest {
  id: string;
  name: string;
  permissions?: string[];
  protocol?: { scheme: string; name?: string };
  panels?: Array<{ id: string; title: string; icon?: string }>;
  contributes?: Contributions;
}

/** Messages a plugin sends that the app acts on. */
export interface PluginHostEvents {
  onRegisterProtocol(scheme: string): void;
  onRegisterPanel(id: string, title: string, icon?: string): void;
  /** A setting as the plugin described it (checked by normalizeSetting). */
  onRegisterSetting(setting: Record<string, unknown>): void;
  /** The plugin offers a Test for its settings (registerCheck). */
  onRegisterCheck(): void;
  /** The plugin wants to hear about uploads (onUpload) or all changes (onChange); needs "uploads". */
  onRegisterUploads(kind: 'uploads' | 'changes'): void;
  onRefreshPanel(id: string): void;
  /** A step, command or preview of the manifest got its code. */
  onRegisterContribution(kind: 'step' | 'command' | 'preview' | 'folderView', id: string): void;
  onLog(level: string, message: string): void;
  /** A call the plugin waits on (settings, notifications, pushing file data). */
  /** `at`: where in the plugin's code (while the inspector is open). */
  onCall(method: string, args: unknown[], at?: string[]): Promise<unknown>;
}

export interface PluginRuntime {
  readonly pluginId: string;
  /** Ask the plugin to do something; resolves with its answer. */
  request(method: string, params: Record<string, unknown>, transfer?: Transferable[]): Promise<any>;
  terminate(): void;
}

const READY_TIMEOUT_MS = 10_000;

// Plain JavaScript run at the top of every plugin worker.
const PRELUDE = String.raw`
const __perms = new Set(__PLUGIN_PERMISSIONS__);
const __platform = __PLUGIN_PLATFORM__;
const __post = self.postMessage.bind(self);

// Take away what the plugin did not ask for. Storage of the app's origin is
// always removed: a plugin keeps its data with FilePilotAPI.saveSetting.
(function lockDown() {
  const remove = (name) => {
    for (let o = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      try { delete o[name]; } catch (_) {}
      try { Object.defineProperty(o, name, { value: undefined, configurable: false, writable: false }); } catch (_) {}
    }
  };
  ['indexedDB', 'caches', 'BroadcastChannel', 'SharedWorker', 'Worker'].forEach(remove);
  if (!__perms.has('network')) {
    ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts'].forEach(remove);
  }
})();

const __pending = new Map();
let __seq = 0;
// The inspector (a plugin's page in FilePilot) is open: each call says where in the plugin's code it came from.
let __inspecting = false;
const __codeLine = __PLUGIN_CODE_LINE__;
function __where() {
  const out = [];
  for (const l of String(new Error().stack || '').split('\n').slice(1)) {
    const m = /(?:at\s+(.*?)\s+\(|at\s+|@)?[^\s(]*?:(\d+):(\d+)\)?\s*$/.exec(l.trim());
    if (!m) continue;
    const line = Number(m[2]) - __codeLine + 1;
    if (line < 1) continue;
    out.push(((m[1] && m[1] !== 'Object.<anonymous>' ? m[1].replace(/^Object\./, '') : '(anonymous)') + '  line ' + line));
    if (out.length >= 3) break;
  }
  return out;
}
function __call(method, args) {
  return new Promise((resolve, reject) => {
    const id = ++__seq;
    __pending.set(id, { resolve, reject });
    __post(__inspecting ? { type: 'call', id, method, args, at: __where() } : { type: 'call', id, method, args });
  });
}

let __protocol = null;
// Connections open with handler.open(config, conn): one object each, by session.
const __sessions = new Map();
const __panels = new Map();
const __steps = new Map();
const __commands = new Map();
const __previews = new Map();
const __folderViews = new Map();
const __settingOptions = new Map();
let __check = null;
let __onUpload = null;
let __onChange = null;
const __choices = (list) => (Array.isArray(list) ? list.map((o) => (o !== null && typeof o === 'object' ? { value: __text(o.value), label: __text(o.label === undefined ? o.value : o.label) } : { value: __text(o), label: __text(o) })) : undefined);

// What a step or command may use while it runs; FilePilot checks every call
// against what it was given (see the guide: permissions).
function __context(invocation, extra) {
  const c = (method, args) => __call('ctx', [invocation, method, args]);
  return Object.freeze(Object.assign({}, extra, {
    log: (message) => c('log', [__text(message)]),
    readFile: (path, options) => c('readFile', [__text(path), __pane(options)]),
    readText: (path, options) => c('readText', [__text(path), __pane(options)]),
    /** What is in a folder you were given: [{ name, path, isDir, size }]. */
    list: (path, options) => c('list', [__text(path), __pane(options)]),
    writeFile: (path, data, options) => c('writeFile', [__text(path), data instanceof Uint8Array ? data : new TextEncoder().encode(__text(data)), __pane(options)]),
    /** A file you were given as a file on this computer (a server's is downloaded): its path, for a program. */
    localCopy: (path, options) => c('localCopy', [__text(path), __pane(options)]),
    /** The person picks a file (or folder) on this computer; it may be read in this run → { path, name } or null. */
    pickFile: (options) => c('pickFile', [__plain(options || {})]),
    pickFolder: (options) => c('pickFolder', [__plain(options || {})]),
    /** The person picks where to save; written there → { path, name } or null (needs "files:write"). */
    saveFile: (name, data, options) => c('saveFile', [__text(name), data instanceof Uint8Array ? data : new TextEncoder().encode(__text(data)), __plain(options || {})]),
    /** The first of these program names or paths that is on this computer: { path, name }, or null (needs "programs"). */
    findProgram: (candidates) => c('findProgram', [Array.isArray(candidates) ? candidates.map(__text) : [__text(candidates)]]),
    /** Start a program (needs "programs"; the person allows each program once). */
    launch: (program, args, options) => c('launch', [__text(program), __plain(Array.isArray(args) ? args : []), __plain(options || {})]),
    ssh: (command) => c('ssh', [__text(command)]),
    /** Show a folder of the server this runs for in the file pane (needs "ssh"), e.g. where a container keeps its data. */
    openFolder: (path) => c('openFolder', [__text(path)]),
    /** Open FilePilot's SSH terminal on the server in a new tab and type this command there (needs "ssh"), e.g. a shell in a container. */
    terminal: (command, options) => c('terminal', [__text(command), __plain(options || {})]),
    /** Ask the person before going on (commands only); null when they cancel. */
    ask: (form) => c('ask', [__plain(form)]),
    /** Say how far it got; false once the person pressed Stop. */
    progress: (done, total, text) => c('progress', [Number(done) || 0, Number(total) || 0, __text(text)]),
    /** FilePilot asks the person for the website of this command's connection (and saves it there). */
    askWebsite: (suggestion) => c('askWebsite', [__plain(suggestion || {})]),
    /** Run git in the folder (needs "git"): { code, stdout, stderr }; changes are confirmed by the person first. */
    git: (args, options) => c('git', [Array.isArray(args) ? args.map(__text) : [], __plain(options || {})]),
    /** Show two texts side by side in FilePilot's compare view. */
    showDiff: (diff) => c('showDiff', [__plain(diff || {})]),
    /** Open one of your panels in a tab, for this folder, with a state of yours (e.g. a commit). */
    openTab: (panelId, options) => c('openTab', [__text(panelId), __plain(options || {})]),
    /** Open your connection type in a file tab, through the server this runs for (needs "ssh"): { title, options, path }. */
    openConnection: (options) => c('openConnection', [__plain(options || {})]),
    /** Open a database (needs "database"), as FilePilotAPI.db.open; a SQLite file you were given here may be opened too. */
    openDatabase: (spec) => c('openDatabase', [__plain(spec || {})]),
    /** Back up a database you opened into a file in a folder on this computer you were given ({ to, tables?, data? }; needs "files:write"), e.g. a workflow step's folder. */
    dumpDatabase: (handle, options) => c('dumpDatabase', [__text(handle), __plain(options || {})]),
    /** The rows of { sql } into a file in a folder on this computer you were given ({ to, format, table? }; needs "files:write"). */
    exportRows: (handle, options) => c('exportRows', [__text(handle), __plain(options || {})]),
    importDatabase: (handle, options) => c('importDatabase', [__text(handle), __plain(options || {})]),
    copyDatabase: (from, to, options) => c('copyDatabase', [__text(from), __text(to), __plain(options || {})]),
    /** Open MongoDB (needs "database"), as FilePilotAPI.mongo.open. */
    openMongo: (spec) => c('openMongo', [__plain(spec || {})]),
    /** Back up ({ db, collections?, to }) or export ({ db, collection, to, format, filter?… }) into a file in a folder on this computer you were given (needs "files:write"). */
    mongoBackup: (handle, options) => c('mongoStep', ['backup', __text(handle), __plain(options || {})]),
    mongoExport: (handle, options) => c('mongoStep', ['export', __text(handle), __plain(options || {})]),
    /** Workflow steps: restore a backup ({ db, from }) or import a file ({ db, collection, from, mode?, dropFirst? }) you were given, or copy into another connection ({ db, to, toDb?, collections? }); backed up first. */
    mongoRestore: (handle, options) => c('mongoStep', ['restore', __text(handle), __plain(options || {})]),
    mongoImport: (handle, options) => c('mongoStep', ['import', __text(handle), __plain(options || {})]),
    mongoCopy: (handle, options) => c('mongoStep', ['copy', __text(handle), __plain(options || {})]),
  }));
}
// A network connection (FilePilotAPI.net.connect): bytes in and out as base64 across to FilePilot, read buffered.
const __enc = new TextEncoder();
const __bytesOf = (d) => (typeof d === 'string' ? __enc.encode(d) : d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : Array.isArray(d) ? Uint8Array.from(d) : __enc.encode(String(d)));
const __b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const __unb64 = (t) => { const s = atob(t || ''); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
const __join = (a, b) => { const u = new Uint8Array(a.length + b.length); u.set(a); u.set(b, a.length); return u; };
const __find = (hay, needle) => { outer: for (let i = 0; i <= hay.length - needle.length; i++) { for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer; return i; } return -1; };
function __socket(info) {
  let buf = new Uint8Array(0);
  let closed = false;
  // More bytes from FilePilot: false once the other side closed; until: when to give up (ms since 1970).
  const more = async (until) => {
    if (closed) return false;
    const wait = Math.max(0, until - Date.now());
    const r = await __call('netRead', [info.id, { timeout: Math.min(wait, 120000) }]);
    if (r.closed) closed = true;
    if (r.data) buf = __join(buf, __unb64(r.data));
    return !closed || !!r.data;
  };
  const timedOut = (what) => new Error('Timed out waiting for ' + what + ' from ' + info.remote);
  const take = (n) => { const out = buf.slice(0, n); buf = buf.slice(n); return out; };
  return Object.freeze({
    id: info.id,
    remote: info.remote,
    tls: info.tls,
    tunnel: info.tunnel,
    production: info.production,
    get closed() { return closed && buf.length === 0; },
    async write(data) { const u = __bytesOf(data); if (u.length) await __call('netWrite', [info.id, __b64(u)]); return u.length; },
    /** What has come (waiting up to timeout ms, default 30 s, for something); null once closed and read. */
    async read(options) {
      const o = options || {};
      const until = Date.now() + (o.timeout === undefined ? 30000 : Number(o.timeout));
      while (!buf.length) { if (!(await more(until))) return null; if (!buf.length && Date.now() >= until) return new Uint8Array(0); }
      return take(o.max ? Math.min(o.max, buf.length) : buf.length);
    },
    /** Exactly n bytes. */
    async readExact(n, options) {
      const until = Date.now() + ((options && options.timeout) ?? 30000);
      while (buf.length < n) { if (!(await more(until))) throw new Error(info.remote + ' closed the connection'); if (buf.length < n && Date.now() >= until) throw timedOut(n + ' bytes'); }
      return take(n);
    },
    /** Up to and with the delimiter (text or bytes); { max } bytes at most (default 16 MB). */
    async readUntil(delimiter, options) {
      const d = __bytesOf(delimiter);
      const o = options || {};
      const until = Date.now() + (o.timeout ?? 30000);
      for (;;) {
        const at = __find(buf, d);
        if (at >= 0) return take(at + d.length);
        if (buf.length > (o.max || 16777216)) throw new Error('No ' + JSON.stringify(String(delimiter)) + ' in the first ' + buf.length + ' bytes from ' + info.remote);
        if (!(await more(until))) throw new Error(info.remote + ' closed the connection');
        if (Date.now() >= until && __find(buf, d) < 0) throw timedOut('a delimiter');
      }
    },
    /** One line as text, without its \r\n or \n. */
    async readLine(options) { const u = await this.readUntil('\n', options); return new TextDecoder().decode(u).replace(/\r?\n$/, ''); },
    async close() { closed = true; buf = new Uint8Array(0); await __call('netClose', [info.id]); },
  });
}
const __pane = (o) => (o && o.pane === 'other' ? { pane: 'other' } : null);
// Plain data only crosses to FilePilot (functions and the like are dropped).
const __plain = (v) => { try { return JSON.parse(JSON.stringify(v === undefined ? null : v)); } catch (_) { return null; } };
const __result = (r) => (r === undefined || r === null ? {} : typeof r === 'string' ? { message: r } : (__plain(r) || {}));
const __writeSessions = new Map();
const __eventFns = new Map();
let __decorate = null;
// render()'s { html, … }: its parts' data as plain data.
const __drawn = (d) => ({
  html: d.html,
  grids: __plain(d.grids || {}),
  code: __plain(d.code || {}),
  trees: d.trees ? __plain(d.trees) : undefined,
  charts: d.charts ? __plain(d.charts) : undefined,
  lists: d.lists ? __plain(d.lists) : undefined,
  json: d.json ? __plain(d.json) : undefined,
  logs: d.logs ? __plain(d.logs) : undefined,
});
const __text = (v) => (v === undefined || v === null ? '' : String(v));

const FilePilotAPI = Object.freeze({
  registerProtocol(scheme, handler) {
    __protocol = handler;
    __post({ type: 'registerProtocol', scheme: __text(scheme) });
  },
  registerPanel(id, options) {
    options = options || {};
    __panels.set(__text(id), options);
    __post({ type: 'registerPanel', id: __text(id), title: __text(options.title), icon: options.icon ? __text(options.icon) : undefined });
  },
  registerSetting(key, options) {
    options = options || {};
    const k = __text(key);
    if (typeof options.options === 'function') __settingOptions.set(k, options.options);
    const link = options.link && typeof options.link === 'object' ? { label: __text(options.link.label), url: __text(options.link.url) } : undefined;
    const d = options.default;
    __post({ type: 'registerSetting', setting: {
      key: k,
      label: __text(options.label || key),
      type: __text(options.type || 'text'),
      default: d === undefined || d === null ? null : typeof d === 'object' ? __text(d) : d,
      help: options.help === undefined ? undefined : __text(options.help),
      placeholder: options.placeholder === undefined ? undefined : __text(options.placeholder),
      link,
      required: options.required === true,
      group: options.group === undefined ? undefined : __text(options.group),
      options: typeof options.options === 'function' ? undefined : __choices(options.options),
      dynamicOptions: typeof options.options === 'function',
    } });
  },
  /** Hear about files after they are uploaded (needs "uploads"): handler(files), a few seconds after uploads end. */
  onUpload(handler) {
    if (typeof handler !== 'function') throw new Error('onUpload needs a function');
    __onUpload = handler;
    __post({ type: 'registerUploads', kind: 'uploads' });
  },
  /** Hear about files uploaded, deleted, renamed or restored on servers (needs "uploads"). */
  onChange(handler) {
    if (typeof handler !== 'function') throw new Error('onChange needs a function');
    __onChange = handler;
    __post({ type: 'registerUploads', kind: 'changes' });
  },
  registerCheck(handler) {
    if (typeof handler !== 'function') throw new Error('registerCheck needs a function');
    __check = handler;
    __post({ type: 'registerCheck' });
  },
  refreshPanel(id) { __post({ type: 'refreshPanel', id: __text(id) }); },
  registerStep(id, handler) {
    if (typeof handler !== 'function') throw new Error('registerStep needs a function');
    __steps.set(__text(id), handler);
    __post({ type: 'registerContribution', kind: 'step', id: __text(id) });
  },
  registerCommand(id, handler) {
    if (typeof handler !== 'function') throw new Error('registerCommand needs a function');
    __commands.set(__text(id), handler);
    __post({ type: 'registerContribution', kind: 'command', id: __text(id) });
  },
  /** A bar above the file list in folders your manifest's "folderViews" name (e.g. with .git): { render(ctx), onAction(action, values, ctx) }. */
  registerFolderView(id, view) {
    view = view || {};
    if (typeof view.render !== 'function') throw new Error('registerFolderView needs render(ctx)');
    __folderViews.set(__text(id), view);
    __post({ type: 'registerContribution', kind: 'folderView', id: __text(id) });
  },
  registerPreview(id, handler) {
    if (typeof handler !== 'function') throw new Error('registerPreview needs a function');
    __previews.set(__text(id), handler);
    __post({ type: 'registerContribution', kind: 'preview', id: __text(id) });
  },
  log(level, message) { __post({ type: 'log', level: __text(level), message: __text(message) }); },
  /** "windows", "mac" or "linux". */
  platform: __platform,
  /** The first of these program names or paths that is on this computer (needs "programs"), e.g. for a settings Test. */
  findProgram(candidates) { return __call('findProgram', [Array.isArray(candidates) ? candidates.map(__text) : [__text(candidates)]]); },
  /** A program kept running in the background under a name of yours (needs "programs"); FilePilot stops it when it closes. */
  startProgram(name, program, args, options) { return __call('startProgram', [__text(name), __text(program), __plain(Array.isArray(args) ? args : []), __plain(options || {})]); },
  /** { running, code, lines } of a program you started, or null. */
  programStatus(name) { return __call('programStatus', [__text(name)]); },
  stopProgram(name) { return __call('stopProgram', [__text(name)]); },
  /** A folder of the plugin's own on this computer, e.g. for a program's state (needs "programs"). */
  dataFolder() { return __call('dataFolder', []); },
  /** Send connections through your proxy (needs "proxy"): { label, host, port, username?, password?, all?, connections?: [ids], except?: [ids] }, or null to stop. */
  setRoute(route) { return __call('setRoute', [__plain(route === undefined ? null : route)]); },
  /** The saved connections, to let the person choose ([{ id, name, protocol, routable, open, failure }], needs "proxy"). */
  connections() { return __call('connections', []); },
  /** Connect again the open connections your route change concerns ({ renew: true }: all of them, e.g. for a new Tor circuit). */
  reconnect(options) { return __call('reconnect', [__plain(options || {})]); },
  /** Is a SOCKS5 proxy answering on this computer at this port (needs "proxy")? */
  probeProxy(port) { return __call('probeProxy', [Number(port) || 0]); },
  /** Connect a saved connection your route carries, then close it: { ok } or { ok: false, error } (needs "proxy"; 0.9.1). */
  tryConnection(id) { return __call('tryConnection', [__text(id)]); },
  getSetting(key) { return __call('getSetting', [__text(key)]); },
  /** A secret of the plugin's own (a token per account…), kept in the system keychain. */
  getSecret(name) { return __call('getSecret', [__text(name)]); },
  saveSecret(name, value) { return __call('saveSecret', [__text(name), __text(value)]); },
  saveSetting(key, value) { return __call('saveSetting', [__text(key), __text(value)]); },
  notify(title, body) { return __call('notify', [__text(title), __text(body)]); },
  /**
   * Databases (needs "database"): MySQL / MariaDB, PostgreSQL, SQLite.
   * open({ engine, host, port, user, password | secret, database, tls, via }) → { handle, server, … };
   * via: a saved SSH connection's id (servers()) to reach the database through (the person allows it once).
   * SQLite: open({ engine: 'sqlite', file, connection? }) for a file the person chose (pickFile(), files()).
   */
  db: Object.freeze({
    servers() { return __call('dbServers', []); },
    files() { return __call('dbFiles', []); },
    forgetFile(file) { return __call('dbForgetFile', [__plain(file || {})]); },
    pickFile() { return __call('dbPickFile', []); },
    open(spec) { return __call('dbOpen', [__plain(spec || {})]); },
    /** [{ columns, rows, rowCount, truncated, rowsAffected, lastInsertId }], one per statement; ? are filled with params. */
    query(handle, sql, params, options) { return __call('dbQuery', [__text(handle), __text(sql), Array.isArray(params) ? __plain(params) : null, __plain(options || {})]); },
    cancel(handle) { return __call('dbCancel', [__text(handle)]); },
    close(handle) { return __call('dbClose', [__text(handle)]); },
    /** Rows of { sql } to a file the person picks: { format: 'csv' | 'json' | 'sql', table?, name? } → { path, rows } or null. */
    export(handle, options) { return __call('dbExport', [__text(handle), __plain(options || {})]); },
    /** The database (or { tables }) as SQL to a file the person picks → { path, tables, rows, views, notes } or null. */
    dump(handle, options) { return __call('dbDump', [__text(handle), __plain(options || {})]); },
    /** Run a .sql file the person picks (FilePilot asks first) → { path, statements, failed, errors } or null. */
    import(handle, options) { return __call('dbImport', [__text(handle), __plain(options || {})]); },
    /** Sites' database settings on a saved SSH server you may reach databases through: [{ path, text }] of wp-config.php, .env, configuration.php. */
    findConfigs(server) { return __call('dbFindConfigs', [__text(server)]); },
    /** Back the database up into FilePilot's own folder, without asking (before a risky change): { name, label?, tables? } → { file, path, size, made, label }. */
    snapshot(handle, options) { return __call('dbSnapshot', [__text(handle), __plain(options || {})]); },
    /** Those backups of a database, newest first. */
    snapshots(name) { return __call('dbSnapshots', [__text(name)]); },
    /** Run one of them back into the database (FilePilot asks first). */
    restore(handle, options) { return __call('dbRestore', [__text(handle), __plain(options || {})]); },
    /** Copy a database (or { tables }) into another one you opened, of the same kind (FilePilot asks first). */
    copy(from, to, options) { return __call('dbCopy', [__text(from), __text(to), __plain(options || {})]); },
    /** A CSV file the person picks, as { name, columns, rows } (to import into a table). */
    readTable() { return __call('dbReadTable', []); },
    /** A SQLite file from a server: put the changed copy back there. */
    saveBack(handle) { return __call('dbSaveBack', [__text(handle)]); },
  }),
  /**
   * MongoDB (needs "database"). open({ uri | host, port, user, password | secret, authSource, tls, via, readOnly, production })
   * → { handle, server, version, topology, database, atlas, tunnel, readOnly, production, name }; via: a saved SSH
   * connection's id (servers()) to reach it through (the person allows it once). Documents are extended JSON
   * (canonical out: { $oid }, { $date }, { $numberInt }…; canonical or relaxed in).
   */
  mongo: Object.freeze({
    servers() { return __call('mongoServers', []); },
    /** Sites' settings files on a saved SSH server (.env and others): [{ path, text }], to offer the MongoDB they use. */
    findConfigs(server) { return __call('mongoFindConfigs', [__text(server)]); },
    open(spec) { return __call('mongoOpen', [__plain(spec || {})]); },
    /** [{ name, sizeOnDisk, empty }] */
    databases(handle) { return __call('mongoDatabases', [__text(handle)]); },
    /** listCollections' entries: [{ name, type, options, info }] */
    collections(handle, db) { return __call('mongoCollections', [__text(handle), __text(db)]); },
    /** Documents: { sort, projection, skip, limit (≤ 1000, default 20), maxTimeMS, hint }. */
    find(handle, db, collection, filter, options) { return __call('mongoFind', [__text(handle), __text(db), __text(collection), __plain(filter || {}), __plain(options || {})]); },
    /** How many match ({ estimate: true }: from the collection's metadata, at once). */
    count(handle, db, collection, filter, options) { return __call('mongoCount', [__text(handle), __text(db), __text(collection), __plain(filter || {}), __plain(options || {})]); },
    /** A pipeline's results (≤ 1000); collection null: on the database. */
    aggregate(handle, db, collection, pipeline, options) { return __call('mongoAggregate', [__text(handle), __text(db), collection ? __text(collection) : null, __plain(Array.isArray(pipeline) ? pipeline : []), __plain(options || {})]); },
    insertOne(handle, db, collection, document) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'insertOne', { document: __plain(document) }]); },
    insertMany(handle, db, collection, documents) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'insertMany', { documents: __plain(documents) }]); },
    /** → { matched, modified, upsertedId }; update: { $set: … } or a pipeline; options { upsert }. */
    updateOne(handle, db, collection, filter, update, options) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'updateOne', { filter: __plain(filter || {}), update: __plain(update), upsert: !!(options && options.upsert) }]); },
    updateMany(handle, db, collection, filter, update, options) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'updateMany', { filter: __plain(filter || {}), update: __plain(update), upsert: !!(options && options.upsert) }]); },
    replaceOne(handle, db, collection, filter, replacement, options) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'replaceOne', { filter: __plain(filter || {}), replacement: __plain(replacement), upsert: !!(options && options.upsert) }]); },
    /** → { deleted } */
    deleteOne(handle, db, collection, filter) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'deleteOne', { filter: __plain(filter || {}) }]); },
    deleteMany(handle, db, collection, filter) { return __call('mongoWrite', [__text(handle), __text(db), __text(collection), 'deleteMany', { filter: __plain(filter || {}) }]); },
    /** A database command (createIndexes, collStats, explain, …); a read-only connection runs only reading ones. */
    command(handle, db, command) { return __call('mongoCommand', [__text(handle), __text(db), __plain(command || {})]); },
    cancel(handle) { return __call('mongoCancel', [__text(handle)]); },
    close(handle) { return __call('mongoClose', [__text(handle)]); },
    /** Documents to a file the person picks: { format: 'json' | 'jsonl' | 'csv', filter, sort, projection, pipeline, fields, name } → { path, documents } or null. */
    export(handle, db, collection, options) { return __call('mongoExport', [__text(handle), __text(db), __text(collection), __plain(options || {})]); },
    /** A JSON, JSON lines or CSV file the person picks into a collection (FilePilot asks first): { mode: 'insert' | 'upsert', dropFirst } → { path, documents, failed, errors } or null. */
    import(handle, db, collection, options) { return __call('mongoImport', [__text(handle), __text(db), __text(collection), __plain(options || {})]); },
    /** The database (or { collections }) to a .mongo.gz file the person picks → { path, collections, views, documents, indexes, notes } or null. */
    backup(handle, db, options) { return __call('mongoBackup', [__text(handle), __text(db), __plain(options || {})]); },
    /** A .mongo.gz backup the person picks back into db (FilePilot asks first; its collections are replaced). */
    restore(handle, db) { return __call('mongoRestore', [__text(handle), __text(db)]); },
    /** Copy collections into another connection you opened: { fromDb, toDb, collections } (FilePilot asks first). */
    copy(from, to, options) { return __call('mongoCopy', [__text(from), __text(to), __plain(options || {})]); },
    /** Back up into FilePilot's own folder without asking, before a change: { name, db, label, collections, filter } (filter: only those documents). */
    snapshot(handle, options) { return __call('mongoSnapshot', [__text(handle), __plain(options || {})]); },
    snapshots(name) { return __call('mongoSnapshots', [__text(name)]); },
    /** Put one of those back ({ name, db, file }; FilePilot asks first). */
    restoreSnapshot(handle, options) { return __call('mongoRestoreSnapshot', [__text(handle), __plain(options || {})]); },
  }),
  /**
   * Network connections, any protocol (needs "sockets"). connect({ host, port, tls, insecureTls, serverName, via })
   * → a connection: write(text | bytes), read({ max, timeout }) → Uint8Array (null once closed),
   * readExact(n), readUntil(delimiter), readLine(), close(). FilePilot does the TLS; an address on this computer
   * or the local network is asked of the person once; via: a saved SSH server's id (servers()) for a service
   * only that server reaches.
   */
  net: Object.freeze({
    /** The saved SSH servers a connection can go through: [{ id, name, production }]. */
    servers() { return __call('netServers', []); },
    async connect(spec) {
      const info = await __call('netConnect', [__plain(spec || {})]);
      return __socket(info);
    },
  }),
  /**
   * FilePilot's own dialogs, from anywhere in the plugin (FilePilot 0.9.1). One question at a time.
   * confirm({ title, text, danger, confirmLabel, cancelLabel, checkbox }) → { ok, checked }
   * form({ title, text, fields, confirmLabel }) → the values, or null (the same form as ctx.ask)
   * pick({ placeholder, items: [{ id, title, sub, icon }] }) → the id chosen, or null
   * toast({ title, text, tone, actions: [{ id, label }], seconds }) → the action chosen, or null
   * openLink(url): http(s) or mailto, in the browser · copy(text): to the clipboard
   */
  ui: Object.freeze({
    confirm(o) { return __call('uiConfirm', [__plain(o || {})]); },
    form(o) { return __call('uiForm', [__plain(o || {})]); },
    pick(o) { return __call('uiPick', [__plain(o || {})]); },
    toast(o) { return __call('uiToast', [typeof o === 'string' ? { text: o } : __plain(o || {})]); },
    openLink(url) { return __call('uiOpenLink', [__text(url)]); },
    copy(text) { return __call('uiCopy', [__text(text)]); },
  }),
  /** JSON values by name, kept with the plugin (1 MB a value, 5 MB in all) and removed with it. */
  storage: Object.freeze({
    get(key, fallback) { return __call('storageGet', arguments.length > 1 ? [__text(key), __plain(fallback)] : [__text(key)]); },
    set(key, value) { return value === undefined ? __call('storageDelete', [__text(key)]) : __call('storageSet', [__text(key), __plain(value)]); },
    delete(key) { return __call('storageDelete', [__text(key)]); },
    keys() { return __call('storageKeys', []); },
  }),
  /** One of the plugin's panels in FilePilot's frame: a count on its button, its title. */
  panel(id) {
    const pid = __text(id);
    return Object.freeze({
      setBadge(value, tone) { return __call('panelMeta', [pid, { badge: value === undefined || value === null || value === false ? null : __text(value), tone: tone ? __text(tone) : undefined }]); },
      setTitle(title) { return __call('panelMeta', [pid, { title: title ? __text(title) : null }]); },
    });
  },
  /** Up to 3 items in the status bar: set(id, { text, icon, tone, tip, panel | command }), remove(id). */
  statusBar: Object.freeze({
    set(id, o) { return __call('statusSet', [__text(id), __plain(o || {})]); },
    remove(id) { return __call('statusRemove', [__text(id)]); },
  }),
  /**
   * The app's events: theme-changed, connection-opened, connection-closed, folder-changed, selection-changed.
   * on(name, fn) → a function that stops listening.
   */
  events: Object.freeze({
    on(name, fn) {
      const n = __text(name);
      if (typeof fn !== 'function') throw new Error('events.on(name, fn) needs a function');
      const first = !__eventFns.has(n);
      if (first) __eventFns.set(n, []);
      __eventFns.get(n).push(fn);
      if (first) __call('eventsOn', [n]).catch((e) => FilePilotAPI.log('error', 'events.on(' + n + '): ' + ((e && e.message) || e)));
      return () => { const l = __eventFns.get(n) || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
    },
  }),
  /**
   * Marks in the file list (needs "files:read"): fn({ connection, path, files: [{ name, isDir, size }] })
   * → [{ name, badge, tone, tip }] for the files to mark. Called for each folder shown.
   */
  registerDecorations(fn) {
    if (typeof fn !== 'function') throw new Error('registerDecorations(fn) needs a function');
    __decorate = fn;
    return __call('decorationsOn', []);
  },
  /** A web request through FilePilot (needs "network"; internet addresses only). */
  http(url, options) {
    options = options || {};
    return __call('http', [__text(url), { method: __text(options.method || 'GET'), headers: options.headers || {}, body: options.body === undefined ? undefined : __text(options.body), viaRoute: options.viaRoute === true, via: options.via ? __text(options.via) : undefined }]);
  },
});
self.FilePilotAPI = FilePilotAPI;

function __need(name, p) {
  if (!__protocol) throw new Error('This plugin has not registered a connection type');
  // A connection made with open(): its own object; else the handler itself.
  const target = typeof __protocol.open === 'function' ? __sessions.get(p && p.session) : __protocol;
  if (!target) throw new Error('This connection is closed');
  const fn = target[name];
  if (typeof fn !== 'function') throw new Error('The plugin does not support ' + name);
  return fn.bind(target);
}

// What a connection made with open(config, conn) may use: SSH on the server it goes through.
function __connection(session) {
  return Object.freeze({
    /** Run a command on the server this connection goes through (needs "ssh"); rejects when it fails. */
    ssh: (command) => __call('connectionSsh', [session, __text(command)]),
  });
}
const __banner = (b) => {
  if (!b || typeof b !== 'object') return undefined;
  return {
    text: __text(b.text).slice(0, 600),
    tone: b.tone === 'warn' ? 'warn' : 'info',
    actions: Array.isArray(b.actions) ? b.actions.slice(0, 4).map((a) => ({ id: __text(a && a.id), label: __text(a && a.label).slice(0, 60), confirm: a && a.confirm ? __text(a.confirm).slice(0, 300) : undefined })) : [],
  };
};

async function __handle(method, p) {
  switch (method) {
    case 'inspect':
      __inspecting = p.on === true;
      return {};
    case 'app_event': {
      for (const fn of (__eventFns.get(p.name) || []).slice()) {
        try { await fn(p.data); } catch (e) { FilePilotAPI.log('error', 'events.on(' + p.name + '): ' + ((e && e.message) || e)); }
      }
      return {};
    }
    case 'decorate': {
      if (!__decorate) return [];
      const r = await __decorate(p);
      return Array.isArray(r) ? __plain(r.slice(0, 1000)) : [];
    }
    case 'connect': {
      if (__protocol && typeof __protocol.open === 'function') {
        const conn = await __protocol.open(p, __connection(p.session));
        if (!conn || typeof conn !== 'object') throw new Error('open() must return the connection (an object with listDir, readFile…)');
        __sessions.set(p.session, conn);
        return { capabilities: conn.capabilities ? __plain(conn.capabilities) : undefined, banner: __banner(conn.banner) };
      }
      return (await __need('connect')(p)) || {};
    }
    case 'disconnect': {
      if (__protocol && typeof __protocol.open === 'function') {
        const conn = __sessions.get(p.session);
        __sessions.delete(p.session);
        if (conn && typeof conn.close === 'function') await conn.close();
        return {};
      }
      if (__protocol && __protocol.disconnect) await __protocol.disconnect();
      return {};
    }
    case 'connection_action': {
      const r = await __need('onAction', p)(__text(p.action));
      const out = __result(r);
      return { message: out.message === undefined ? undefined : __text(out.message), banner: r && typeof r === 'object' && r.banner ? __banner(r.banner) : undefined };
    }
    case 'list_dir': return await __need('listDir', p)(p.path);
    case 'mkdir': await __need('mkdir', p)(p.path, p.recursive); return {};
    case 'rmdir': await __need('rmdir', p)(p.path, p.recursive); return {};
    case 'stat': return await __need('stat', p)(p.path);
    case 'delete_file': await __need('deleteFile', p)(p.path); return {};
    case 'rename': await __need('rename', p)(p.from, p.to); return {};
    case 'read_file': {
      const read = __need('readFile', p);
      return await new Promise((resolve, reject) => {
        let done = false;
        const finish = (fn, v) => { if (!done) { done = true; fn(v); } };
        const onChunk = (chunk) => {
          const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
          return __call('pushChunk', [p.stream_id, bytes]);
        };
        try {
          const r = read(p.path, p.offset || 0, onChunk, () => finish(resolve, {}), (e) => finish(reject, e));
          if (r && typeof r.then === 'function') r.catch((e) => finish(reject, e));
        } catch (e) { finish(reject, e); }
      });
    }
    case 'write_file_start': {
      const session = await __need('writeFileStart', p)(p.path, p.offset || 0, p.total_size || null);
      __writeSessions.set(p.stream_id, session);
      return {};
    }
    case 'write_chunk': {
      const session = __writeSessions.get(p.stream_id);
      if (!session) throw new Error('Active write session not found');
      await session.writeChunk(p.data);
      return {};
    }
    case 'write_file_end': {
      const session = __writeSessions.get(p.stream_id);
      __writeSessions.delete(p.stream_id);
      if (session && session.writeEnd) await session.writeEnd();
      return {};
    }
    case 'setting_options': {
      const fn = __settingOptions.get(p.key);
      return fn ? (__choices(await fn()) || []) : [];
    }
    case 'uploads_done': {
      if (!__onUpload) return {};
      return __result(await __onUpload(p.files || []));
    }
    case 'changes_done': {
      if (!__onChange) return {};
      return __result(await __onChange(p.files || []));
    }
    case 'check_run': {
      if (!__check) throw new Error('This plugin has no test');
      const r = await __check();
      if (r === undefined || r === null) return {};
      if (typeof r === 'string') return { message: r };
      return { ok: r.ok === false ? false : true, message: r.message === undefined ? undefined : __text(r.message), details: Array.isArray(r.details) ? r.details.map(__text) : undefined };
    }
    case 'panel_render': {
      const panel = __panels.get(p.id);
      if (!panel || typeof panel.render !== 'function') throw new Error('Unknown panel ' + p.id);
      // A panel shown for a folder (or in a tab with a state) gets them in ctx.
      const ctx = p.invocation ? __context(p.invocation, { folder: p.folder || null, state: p.state === undefined ? null : p.state, connection: p.connection || null, platform: __platform }) : undefined;
      const html = await panel.render(ctx);
      // An HTML string, or { html, … } with the data of its parts: grids (<fp-grid data-grid>), code (<fp-code>),
      // trees, charts, lists, json and logs (<fp-tree data-tree>, <fp-chart data-chart>, …).
      if (html && typeof html === 'object' && typeof html.html === 'string') return __drawn(html);
      if (typeof html !== 'string') throw new Error('render() must return an HTML string, or { html, grids, trees, charts, … }');
      return html;
    }
    case 'panel_action': {
      const panel = __panels.get(p.id);
      if (!panel || typeof panel.onAction !== 'function') return { rerender: false };
      const ctx = p.invocation ? __context(p.invocation, { folder: p.folder || null, state: p.state === undefined ? null : p.state, connection: p.connection || null, platform: __platform }) : undefined;
      const r = await panel.onAction(p.action, p.values || {}, ctx);
      return { rerender: r !== false, toast: r && typeof r === 'object' && r.toast ? __plain(r.toast) : undefined };
    }
    case 'folder_view_render': {
      const view = __folderViews.get(p.id);
      if (!view) throw new Error('This plugin has no folder view ' + p.id);
      const html = await view.render(__context(p.invocation, { folder: p.folder, state: null, platform: __platform }));
      if (typeof html !== 'string') throw new Error('A folder view must return an HTML string');
      return html;
    }
    case 'folder_view_action': {
      const view = __folderViews.get(p.id);
      if (!view || typeof view.onAction !== 'function') return { rerender: false };
      const r = await view.onAction(p.action, p.values || {}, __context(p.invocation, { folder: p.folder, state: null, platform: __platform }));
      return { rerender: r !== false, toast: r && typeof r === 'object' && r.toast ? __plain(r.toast) : undefined };
    }
    case 'step_run': {
      const step = __steps.get(p.id);
      if (!step) throw new Error('This plugin has no step ' + p.id);
      return __result(await step(p.params || {}, __context(p.invocation, { testRun: !!p.testRun, mayChangeProduction: p.mayChangeProduction === true, changed: p.changed || [], platform: __platform })));
    }
    case 'command_run': {
      const command = __commands.get(p.id);
      if (!command) throw new Error('This plugin has no command ' + p.id);
      return __result(await command(__context(p.invocation, { files: p.files || [], server: p.server || null, connection: p.connection || null, otherPane: p.otherPane || null, platform: __platform })));
    }
    case 'preview_render': {
      const preview = __previews.get(p.id);
      if (!preview) throw new Error('This plugin has no preview ' + p.id);
      const html = await preview({ name: __text(p.name), path: __text(p.path), size: p.size || 0, bytes: p.bytes, text: () => new TextDecoder().decode(p.bytes) });
      if (typeof html !== 'string') throw new Error('A preview must return an HTML string');
      return html;
    }
    default: throw new Error('Unsupported method: ' + method);
  }
}

self.onmessage = async (event) => {
  const m = event.data || {};
  if (m.type === 'result') {
    const waiter = __pending.get(m.id);
    if (!waiter) return;
    __pending.delete(m.id);
    if (m.ok) waiter.resolve(m.value); else waiter.reject(new Error(m.error));
    return;
  }
  if (m.type === 'request') {
    try {
      const value = await __handle(m.method, m.params || {});
      __post({ type: 'response', id: m.id, ok: true, value });
    } catch (e) {
      __post({ type: 'response', id: m.id, ok: false, error: e && e.message ? e.message : String(e) });
    }
  }
};
`;

const READY = `\n;__post({ type: 'ready' });\n`;

/** The worker script for one plugin. Exported for tests. */
export function buildWorkerSource(code: string, permissions: string[]): string {
  // The line where the plugin's own code starts: calls point at its lines (the inspector).
  const codeLine = PRELUDE.split('\n').length + 2;
  return (
    PRELUDE.replace('__PLUGIN_PERMISSIONS__', JSON.stringify(permissions)).replace('__PLUGIN_PLATFORM__', JSON.stringify(platformName())).replace('__PLUGIN_CODE_LINE__', String(codeLine)) +
    // The plugin's own code, in its own function scope.
    `\n;(function (FilePilotAPI, self) {\n${code}\n}).call(undefined, FilePilotAPI, self);\n` +
    READY
  );
}

/** What an installed plugin is able to do, in plain words. */
export function describeAbilities(manifest: PluginHostManifest): string[] {
  const perms = declaredPermissions(manifest);
  return [
    ...contributionAbilities(manifest),
    ...perms.map((p) => PERMISSION_TEXT[p].title),
    ...(perms.includes('network') ? [] : ['No internet access']),
  ];
}

/**
 * Start a plugin. Resolves once its code has run (and registered what it
 * provides); rejects if it does not load.
 */
export function startPlugin(
  manifest: PluginHostManifest,
  code: string,
  events: PluginHostEvents
): Promise<PluginRuntime> {
  const url = URL.createObjectURL(
    new Blob([buildWorkerSource(code, declaredPermissions(manifest))], { type: 'text/javascript' })
  );
  const worker = new Worker(url, { name: `plugin:${manifest.id}` });
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let seq = 0;
  let dead = false;

  const allowedPanels = new Set((manifest.panels || []).map((p) => p.id));
  const allowed = {
    step: new Set((manifest.contributes?.steps ?? []).map((s) => s.id)),
    command: new Set((manifest.contributes?.commands ?? []).map((s) => s.id)),
    preview: new Set((manifest.contributes?.previews ?? []).map((s) => s.id)),
    folderView: new Set((manifest.contributes?.folderViews ?? []).map((s) => s.id)),
  };
  const allowedScheme = manifest.protocol?.scheme;

  const runtime: PluginRuntime = {
    pluginId: manifest.id,
    request(method, params, transfer) {
      if (dead) return Promise.reject(new Error(`Plugin ${manifest.name} is not running`));
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        worker.postMessage({ type: 'request', id, method, params }, transfer || []);
      });
    },
    terminate() {
      if (dead) return;
      dead = true;
      worker.terminate();
      URL.revokeObjectURL(url);
      for (const p of pending.values()) p.reject(new Error(`Plugin ${manifest.name} was stopped`));
      pending.clear();
    },
  };

  return new Promise<PluginRuntime>((resolve, reject) => {
    let ready = false;
    const timer = window.setTimeout(() => {
      if (ready) return;
      runtime.terminate();
      reject(new Error('The plugin did not finish loading within 10 seconds'));
    }, READY_TIMEOUT_MS);

    worker.onerror = (e) => {
      e.preventDefault();
      const message = e.message || 'The plugin script failed';
      if (!ready) {
        window.clearTimeout(timer);
        runtime.terminate();
        reject(new Error(message));
      } else {
        events.onLog('error', message);
      }
    };

    worker.onmessage = async (event: MessageEvent) => {
      const m = event.data || {};
      switch (m.type) {
        case 'ready':
          ready = true;
          window.clearTimeout(timer);
          resolve(runtime);
          return;
        case 'response': {
          const waiter = pending.get(m.id);
          if (!waiter) return;
          pending.delete(m.id);
          if (m.ok) waiter.resolve(m.value);
          else waiter.reject(new Error(String(m.error)));
          return;
        }
        case 'registerProtocol':
          if (m.scheme && m.scheme === allowedScheme) events.onRegisterProtocol(m.scheme);
          else events.onLog('error', `Ignored connection type "${m.scheme}": the manifest declares ${allowedScheme ? `"${allowedScheme}"` : 'none'}`);
          return;
        case 'registerPanel':
          if (allowedPanels.has(m.id)) events.onRegisterPanel(m.id, m.title || m.id, m.icon);
          else events.onLog('error', `Ignored panel "${m.id}": it is not listed in the manifest`);
          return;
        case 'registerSetting':
          if (m.setting && typeof m.setting === 'object') events.onRegisterSetting(m.setting);
          return;
        case 'registerCheck':
          events.onRegisterCheck();
          return;
        case 'registerUploads':
          if (declaredPermissions(manifest).includes('uploads')) events.onRegisterUploads(m.kind === 'changes' ? 'changes' : 'uploads');
          else events.onLog('error', `Ignored ${m.kind === 'changes' ? 'onChange' : 'onUpload'}: the manifest does not ask for "uploads"`);
          return;
        case 'registerContribution': {
          const kind = m.kind as 'step' | 'command' | 'preview' | 'folderView';
          if (allowed[kind]?.has(m.id)) events.onRegisterContribution(kind, m.id);
          else events.onLog('error', `Ignored ${kind} "${m.id}": it is not listed in the manifest's "contributes"`);
          return;
        }
        case 'refreshPanel':
          if (allowedPanels.has(m.id) || allowed.folderView.has(m.id)) events.onRefreshPanel(m.id);
          return;
        case 'log':
          events.onLog(String(m.level), String(m.message).slice(0, 4000));
          return;
        case 'call': {
          let reply: { ok: boolean; value?: unknown; error?: string };
          try {
            reply = { ok: true, value: await events.onCall(String(m.method), Array.isArray(m.args) ? m.args : [], Array.isArray(m.at) ? m.at.slice(0, 3).map(String) : undefined) };
          } catch (e: any) {
            reply = { ok: false, error: e?.message || String(e) };
          }
          if (!dead) worker.postMessage({ type: 'result', id: m.id, ...reply });
          return;
        }
      }
    };
  });
}
