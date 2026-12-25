// Load the plugin the way FilePilot does (its code with a FilePilotAPI
// object, nothing else) and run its steps, commands, previews, panels and
// connection type against files in memory. The same rules as in FilePilot:
// permissions, only the files a step or command was given, settings with
// their defaults, and the shapes FilePilot expects back.
//
//   const plugin = await loadPlugin({ files: { '/docs/a.txt': 'hello' } });
//   await plugin.runStep('count-lines', { file: plugin.place('/docs/a.txt') });
//
// test/harness.test.mjs shows each part, with the plugin in test/fixtures.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);

const ENTRY_TYPES = ['file', 'directory', 'symlink', 'other'];

const joinBytes = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};
const findBytes = (hay, needle) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};
const bytesOf = (d) => (typeof d === 'string' ? new TextEncoder().encode(d) : d instanceof ArrayBuffer ? new Uint8Array(d) : Uint8Array.from(d));

/**
 * A connection as FilePilot 0.9.1's worker gives it to a plugin (pluginHost's __socket): read, readExact,
 * readUntil, readLine, write, close; `raw` is the test's end ({ write, read(waitMs) → { data, closed }, close }).
 */
let socketSeq = 0;
function socketOf(raw, info) {
  let buf = new Uint8Array(0);
  let closed = false;
  const more = async (until) => {
    if (closed) return false;
    const r = await raw.read(Math.max(0, until - Date.now()));
    if (r.closed) closed = true;
    if (r.data && r.data.length) buf = joinBytes(buf, Uint8Array.from(r.data));
    return !closed || !!(r.data && r.data.length);
  };
  const timedOut = (what) => new Error(`Timed out waiting for ${what} from ${info.remote}`);
  const take = (n) => {
    const out = buf.slice(0, n);
    buf = buf.slice(n);
    return out;
  };
  return Object.freeze({
    id: `n${++socketSeq}`,
    remote: info.remote,
    tls: info.tls,
    tunnel: info.tunnel,
    production: info.production,
    get closed() {
      return closed && buf.length === 0;
    },
    async write(data) {
      const u = bytesOf(data);
      if (u.length) await raw.write(u);
      return u.length;
    },
    async read(o = {}) {
      const until = Date.now() + (o.timeout === undefined ? 30000 : Number(o.timeout));
      while (!buf.length) {
        if (!(await more(until))) return null;
        if (!buf.length && Date.now() >= until) return new Uint8Array(0);
      }
      return take(o.max ? Math.min(o.max, buf.length) : buf.length);
    },
    async readExact(n, o = {}) {
      const until = Date.now() + (o.timeout ?? 30000);
      while (buf.length < n) {
        if (!(await more(until))) throw new Error(`${info.remote} closed the connection`);
        if (buf.length < n && Date.now() >= until) throw timedOut(`${n} bytes`);
      }
      return take(n);
    },
    async readUntil(delimiter, o = {}) {
      const d = bytesOf(delimiter);
      const until = Date.now() + (o.timeout ?? 30000);
      for (;;) {
        const at = findBytes(buf, d);
        if (at >= 0) return take(at + d.length);
        if (buf.length > (o.max || 16777216)) throw new Error(`No ${JSON.stringify(String(delimiter))} in the first ${buf.length} bytes from ${info.remote}`);
        if (!(await more(until))) throw new Error(`${info.remote} closed the connection`);
        if (Date.now() >= until && findBytes(buf, d) < 0) throw timedOut('a delimiter');
      }
    },
    async readLine(o) {
      return new TextDecoder().decode(await this.readUntil('\n', o)).replace(/\r?\n$/, '');
    },
    async close() {
      closed = true;
      buf = new Uint8Array(0);
      await raw.close();
    },
  });
}

/**
 * `net` for loadPlugin that connects for real with Node (TCP, TLS): a test's own server, or a Redis in Docker.
 * `to(spec)`: where a spec really goes (e.g. a "via" connection to a local port); `production`: as FilePilot says.
 */
export function nodeNet({ to = (s) => s, production } = {}) {
  const opened = [];
  return {
    opened,
    async connect(spec) {
      const { default: netMod } = await import('node:net');
      const { default: tlsMod } = await import('node:tls');
      const t = to(spec);
      const sock = await new Promise((resolve, reject) => {
        const s = t.tls ? tlsMod.connect({ host: t.host, port: t.port, servername: t.serverName || t.host, rejectUnauthorized: !t.insecureTls }) : netMod.connect({ host: t.host, port: t.port });
        s.once(t.tls ? 'secureConnect' : 'connect', () => resolve(s));
        s.once('error', reject);
      });
      let chunks = [];
      let ended = false;
      let wake = null;
      sock.on('data', (d) => {
        chunks.push(d);
        if (wake) wake();
      });
      sock.on('close', () => {
        ended = true;
        if (wake) wake();
      });
      sock.on('error', () => {});
      opened.push(sock);
      return {
        remote: `${spec.host}:${spec.port}`,
        production: production === undefined ? undefined : production(spec),
        write: (u) => new Promise((resolve, reject) => sock.write(Buffer.from(u), (err) => (err ? reject(err) : resolve()))),
        async read(waitMs) {
          if (!chunks.length && !ended) {
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, Math.min(waitMs, 120000));
              wake = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            wake = null;
          }
          const data = chunks.length ? new Uint8Array(Buffer.concat(chunks)) : null;
          chunks = [];
          return { data, closed: ended && !data };
        },
        async close() {
          sock.destroy();
        },
      };
    },
    closeAll() {
      for (const s of opened) s.destroy();
    },
  };
}

/** A listing entry as FilePilot reads it, or an error saying what is wrong. */
function checkEntry(e, where) {
  const bad = (why) => new Error(`${where}: ${why} (got ${JSON.stringify(e)})`);
  if (!e || typeof e !== 'object') throw bad('an entry must be an object');
  if (typeof e.name !== 'string' || !e.name) throw bad('"name" must be text');
  if (typeof e.path !== 'string' || !e.path) throw bad('"path" must be the full path');
  if (!ENTRY_TYPES.includes(e.entry_type)) throw bad(`"entry_type" must be one of ${ENTRY_TYPES.join(', ')}`);
  if (e.size != null && (typeof e.size !== 'number' || e.size < 0 || !Number.isInteger(e.size))) throw bad('"size" must be a whole number of bytes');
  if (e.modified != null && Number.isNaN(Date.parse(e.modified))) throw bad('"modified" must be a date like new Date().toISOString()');
  // A plain copy: the plugin's objects come from its sandbox (another realm),
  // which assert.deepEqual would tell apart.
  return { ...e };
}

const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
const parentOf = (p) => norm(p).replace(/\/[^/]*$/, '') || '/';
const within = (folder, p) => norm(p) === norm(folder) || norm(p).startsWith(`${norm(folder)}/`);

/**
 * @param {{
 *   files?: Record<string, string | Uint8Array>,
 *   settings?: Record<string, string>,
 *   http?: (url: string, options: object) => Promise<object> | object,
 *   ssh?: (command: string) => Promise<string> | string,
 *   globals?: Record<string, unknown>,
 *   programs?: string[],
 *   platform?: 'windows' | 'mac' | 'linux',
 *   launch?: (program: string, args: unknown[], options: object) => Promise<object> | object,
 *   allowPrograms?: boolean,
 *   connections?: Array<{ id: string, name: string, protocol?: string }>,
 *   proxies?: number[],
 *   programOutput?: (name: string, program: string, args: string[]) => string[],
 *   git?: (args: string[], cwd: string, server: string | null) => { code?: number, stdout?: string, stderr?: string } | string,
 *   confirmGit?: boolean,
 *   database?: {
 *     query?: (sql: string, params: unknown[] | null, spec: object) => object[] | object,
 *     open?: (spec: object) => object | void,
 *     files?: Array<{ connection: string | null, path: string }>,
 *     pick?: { file?: string | null, export?: string | null, dump?: string | null, import?: string | null },
 *     confirmImport?: boolean,
 *     configs?: Record<string, Array<{ path: string, text: string }>>,
 *     table?: { name: string, columns: string[], rows: string[][] } | null,
 *     confirm?: boolean,
 *   },
 * }} [options]
 *
 * `programs`: the programs "on this computer" (full paths) that
 * ctx.findProgram finds; `launch` answers ctx.launch(…, { wait: true });
 * `allowPrograms: false`: the person does not allow opening them.
 * `connections`: the saved connections (FilePilotAPI.connections());
 * `proxies`: ports where a SOCKS5 proxy answers (probeProxy);
 * `programOutput`: the lines a background program writes (programStatus).
 * `tryConnection(id, route)`: how a saved connection answers through the route
 * (FilePilotAPI.tryConnection, FilePilot 0.9.1), { ok, error }; connections
 * may say `open` and `failure` (0.9.1). `apiWithout`: FilePilotAPI calls an
 * older FilePilot does not have, e.g. ['tryConnection'] for 0.9.0.
 * `net`: how connections answer (FilePilotAPI.net, FilePilot 0.9.1): its
 * connect(spec) gives { write(bytes), read(waitMs) → { data, closed },
 * close(), remote?, production? }; nodeNet() below connects for real (a test
 * server, a Redis in Docker). None: an older FilePilot, without FilePilotAPI.net.
 * `ui`: how the person answers FilePilotAPI.ui (FilePilot 0.9.1): confirm (true, false,
 * { ok, checked } or a function), form (the values, or null), pick (an id, or
 * null), toast (the action chosen, or null); each a value or a function of what
 * was asked. `storage`: what FilePilotAPI.storage holds at first (by name).
 * `pick`: what the person picks for ctx.pickFile / pickFolder / saveFile
 * ({ file, folder, save }: paths, or null for Cancel).
 * `git`: what git answers (ctx.git), e.g. by its first argument;
 * `confirmGit: false`: the person declines git commands that change things.
 * `database`: what databases answer (FilePilotAPI.db): `query` gives the
 * results of SQL (a list of { columns, rows, rowsAffected } or one), `open`
 * may throw to fail a connection, `pick` is what the person picks in the
 * file dialogs (null: cancels), `confirmImport: false` declines imports.
 */
export async function loadPlugin({ files = {}, settings = {}, secrets = {}, http, ssh, dir, globals = {}, programs = [], platform = 'windows', launch, allowPrograms = true, connections = [], proxies = [], programOutput, git, confirmGit = true, database = {}, mongo, net, noAccess = [], tryConnection, apiWithout = [], ui = {}, storage: storageInit = {}, pick = {} } = {}) {
  // `dir`: another plugin folder (a URL or a path), e.g. a test fixture.
  const base = dir ? (dir instanceof URL ? dir : pathToFileURL(String(dir))) : root;
  const folder = base.href.endsWith('/') ? base : new URL(`${base.href}/`);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
  const code = await readFile(new URL(manifest.entry || 'index.js', folder), 'utf8');
  const permissions = new Set(manifest.permissions || []);
  const registered = { steps: new Map(), commands: new Map(), previews: new Map(), panels: new Map(), folderViews: new Map(), settings: new Map(), protocol: null, check: null, onUpload: null };
  // Settings listed in manifest.json come first; the code may add more.
  for (const st of manifest.settings || []) if (st?.key) registered.settings.set(st.key, st);
  const record = { logs: [], notifications: [], requests: [], commands: [], written: {}, settings: { ...settings }, secrets: { ...secrets }, websites: [], launches: [], route: null, reconnects: [], tries: [], refreshes: [], background: {}, git: [], diffs: [], tabs: [], terminals: [], folders: [], connections: [], grids: {}, db: { opened: [], queries: [], exports: [], dumps: [], imports: [], closed: [], savedBack: [], snapshots: {}, restored: [], copies: [] }, mongo: [], mongoSteps: [], net: [], code: {}, ui: [], toasts: [], badges: {}, statusBar: {}, parts: {}, picked: [], warnings: [] };
  const store = new Map(Object.entries(files).map(([p, d]) => [norm(p), typeof d === 'string' ? new TextEncoder().encode(d) : d]));
  const need = (p, what) => {
    if (!permissions.has(p)) throw new Error(`${manifest.name} has no permission to ${what} (it needs "${p}" in manifest.json)`);
  };
  const plainOf = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  // FilePilotAPI.storage (0.9.1): JSON by name, 1 MB a value, 5 MB and 500 names in all.
  const stored = new Map(Object.entries(storageInit).map(([k, v]) => [k, JSON.stringify(v)]));
  Object.defineProperty(record, 'storage', { enumerable: true, get: () => Object.fromEntries([...stored].map(([k, v]) => [k, JSON.parse(v)])) });
  const eventFns = new Map();
  let decorate = null;
  const answer = async (kind, asked, fallback) => {
    const a = ui[kind];
    const got = typeof a === 'function' ? await a(asked) : a === undefined ? fallback : a;
    record.ui.push({ kind, asked, answer: got });
    return plainOf(got);
  };
  const ownPanel = (id) => {
    if (!(manifest.panels || []).some((p) => p.id === id)) throw new Error(`${manifest.name} has no panel “${id}”`);
  };

  const programName = (p) => String(p).replace(/\\/g, '/').split('/').pop().replace(/\.(exe|cmd|bat|com|app)$/i, '');
  /** A program "on this computer": by its path, or by its name as on PATH. */
  const findOne = (c) => {
    const want = String(c);
    // A path with ".." in it finds the file it leads to, as the file system does.
    const resolved = (x) => norm(x).split('/').reduce((out, part) => (part === '..' ? out.slice(0, -1) : [...out, part]), []).join('/').toLowerCase();
    if (/[\\/]/.test(want)) return programs.find((p) => resolved(p) === resolved(want)) ?? null;
    return programs.find((p) => programName(p).toLowerCase() === programName(want).toLowerCase()) ?? null;
  };
    // Databases the plugin opened (FilePilotAPI.db), as FilePilot keeps them.
  let dbFiles = (database.files || []).map((f) => ({ connection: f.connection ?? null, path: String(f.path) }));
  const dbOpenHandles = new Map();
  let dbSeq = 0;
  const dbHandle = (handle) => {
    const h = dbOpenHandles.get(String(handle));
    if (!h) throw new Error('That database is not open (open it again)');
    return h;
  };
  const dbOpen = async (spec, given = null) => {
    const engine = String(spec.engine || '').toLowerCase();
    if (!['mysql', 'mariadb', 'postgres', 'sqlite'].includes(engine)) throw new Error(`Open a mysql, mariadb, postgres or sqlite database (not "${engine}")`);
    let production = false;
    if (engine === 'sqlite') {
      const file = { connection: spec.connection ?? null, path: String(spec.file || '') };
      const same = (f) => f.path === file.path && (f.connection ?? null) === file.connection;
      if (!(given && same(given)) && !dbFiles.some(same)) throw new Error(`${manifest.name} may only open SQLite files you chose (pick one, or run it on the file)`);
      if (!dbFiles.some(same)) dbFiles.unshift(file);
    } else if (spec.via) {
      const c = connections.find((x) => x.id === spec.via);
      if (!c) throw new Error('That saved connection is not there anymore');
      production = !!c.production;
    } else if (!spec.host) {
      throw new Error('Give the database server (host), or a saved SSH connection to reach it through (via)');
    }
    if (database.open) await database.open(JSON.parse(JSON.stringify(spec)));
    const handle = `db-${++dbSeq}`;
    const kind = engine === 'mariadb' ? 'mysql' : engine;
    dbOpenHandles.set(handle, { spec: JSON.parse(JSON.stringify(spec)), production });
    record.db.opened.push({ handle, ...JSON.parse(JSON.stringify(spec)) });
    // database.server: the server as FilePilot would report it (e.g. 'PostgreSQL 9.6.24'), to test older versions.
    const server = database.server || { mysql: engine === 'mariadb' ? 'MariaDB 10.11' : 'MySQL 8.0', postgres: 'PostgreSQL 16', sqlite: 'SQLite 3.45' }[kind];
    return { handle, engine: kind, server, version: server.split(' ')[1], database: engine === 'sqlite' ? spec.file : spec.database ?? null, tunnel: !!spec.via, production, name: `${spec.database || spec.file || engine}` };
  };

const FilePilotAPI = Object.freeze({
    registerStep: (id, fn) => registered.steps.set(id, fn),
    registerCommand: (id, fn) => registered.commands.set(id, fn),
    registerPreview: (id, fn) => registered.previews.set(id, fn),
    registerFolderView: (id, view) => {
      if (!view || typeof view.render !== 'function') throw new Error('registerFolderView needs render(ctx)');
      registered.folderViews.set(id, view);
    },
    registerPanel: (id, options) => registered.panels.set(id, options),
    registerProtocol: (scheme, handler) => (registered.protocol = { scheme, handler }),
    registerSetting: (key, options) => registered.settings.set(key, options),
    onChange: (fn) => {
      need('uploads', 'hear about changes');
      if (typeof fn !== 'function') throw new Error('onChange needs a function');
      registered.onChange = fn;
    },
    onUpload: (fn) => {
      need('uploads', 'hear about uploads');
      if (typeof fn !== 'function') throw new Error('onUpload needs a function');
      registered.onUpload = fn;
    },
    registerCheck: (fn) => {
      if (typeof fn !== 'function') throw new Error('registerCheck needs a function');
      registered.check = fn;
    },
    refreshPanel: (id) => void record.refreshes.push(String(id)),
    // ── FilePilot 0.9.1: the kit's API ──
    ui: Object.freeze({
      confirm: async (o = {}) => {
        const a = await answer('confirm', plainOf(o), true);
        return a && typeof a === 'object' ? { ok: !!a.ok, checked: !!a.checked } : { ok: !!a, checked: false };
      },
      form: async (o = {}) => answer('form', plainOf(o), null),
      pick: async (o = {}) => answer('pick', plainOf(o), null),
      toast: async (o = {}) => {
        const t = typeof o === 'string' ? { text: o } : plainOf(o);
        record.toasts.push(t);
        return answer('toast', t, null);
      },
      openLink: async (url) => {
        if (!/^(https?:\/\/\S+|mailto:\S+)$/i.test(String(url))) throw new Error('openLink opens http(s) and mailto links only');
        record.ui.push({ kind: 'openLink', asked: String(url) });
      },
      copy: async (text) => void record.ui.push({ kind: 'copy', asked: String(text) }),
    }),
    storage: Object.freeze({
      get: async (key, ...fallback) => (stored.has(String(key)) ? JSON.parse(stored.get(String(key))) : fallback.length ? plainOf(fallback[0]) : null),
      set: async (key, value) => {
        const k = String(key);
        if (value === undefined) return void stored.delete(k);
        const text = JSON.stringify(value);
        if (text.length > 1024 * 1024) throw new Error(`“${k}” is ${Math.round(text.length / 1024)} KB: a stored value is limited to 1 MB`);
        if (!stored.has(k) && stored.size >= 500) throw new Error('A plugin may store at most 500 values');
        const others = [...stored].filter(([n]) => n !== k).reduce((sum, [, v]) => sum + v.length, 0);
        if (others + text.length > 5 * 1024 * 1024) throw new Error('A plugin may store at most 5 MB: remove values it no longer needs');
        stored.set(k, text);
      },
      delete: async (key) => void stored.delete(String(key)),
      keys: async () => [...stored.keys()].sort(),
    }),
    panel: (id) => {
      ownPanel(String(id));
      const meta = () => (record.badges[id] ||= {});
      return Object.freeze({
        setBadge: async (value, tone) => {
          const m = meta();
          m.badge = value === null || value === undefined || value === false || value === '' || value === 0 ? undefined : String(value);
          m.tone = m.badge ? tone : undefined;
        },
        setTitle: async (title) => void (meta().title = title ? String(title) : undefined),
      });
    },
    statusBar: Object.freeze({
      set: async (id, item = {}) => {
        if (!id || !item.text) throw new Error('statusBar.set(id, { text }) needs an id and a text');
        if (!(id in record.statusBar) && Object.keys(record.statusBar).length >= 3) throw new Error('A plugin may show at most 3 items in the status bar');
        if (item.panel) ownPanel(item.panel);
        record.statusBar[id] = plainOf(item);
      },
      remove: async (id) => void delete record.statusBar[id],
    }),
    events: Object.freeze({
      on: (name, fn) => {
        const n = String(name);
        if (!['theme-changed', 'connection-opened', 'connection-closed', 'folder-changed', 'selection-changed'].includes(n)) throw new Error(`No event “${n}”`);
        if ((n === 'folder-changed' || n === 'selection-changed') && !permissions.has('files:read')) throw new Error(`${manifest.name} has no permission to follow the file list (it needs "files:read")`);
        if (n.startsWith('connection-') && !['files:read', 'ssh', 'proxy'].some((x) => permissions.has(x))) throw new Error(`${manifest.name} has no permission to see connections (it needs "files:read", "ssh" or "proxy")`);
        if (!eventFns.has(n)) eventFns.set(n, []);
        eventFns.get(n).push(fn);
        return () => eventFns.set(n, eventFns.get(n).filter((f) => f !== fn));
      },
    }),
    registerDecorations: async (fn) => {
      need('files:read', 'see the files in the file list');
      decorate = fn;
    },
    // The saved value, else the default the settings form shows, else null.
    getSetting: async (key) => record.settings[key] ?? (registered.settings.get(key)?.default != null ? String(registered.settings.get(key).default) : null),
    saveSetting: async (key, value) => void (record.settings[key] = String(value)),
    getSecret: async (name) => {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(String(name))) throw new Error(`Invalid secret name '${name}'`);
      return record.secrets[name] || null;
    },
    saveSecret: async (name, value) => {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(String(name))) throw new Error(`Invalid secret name '${name}'`);
      if (value) record.secrets[name] = String(value);
      else delete record.secrets[name];
    },
    platform,
    findProgram: async (candidates) => {
      need('programs', 'open programs');
      for (const c of Array.isArray(candidates) ? candidates : [candidates]) {
        const found = findOne(c);
        if (found) return { path: found, name: programName(found) };
      }
      return null;
    },
    notify: async (title, body) => void record.notifications.push({ title, body }),
    log: (level, message) => void record.logs.push(`${level}: ${message}`),
    dataFolder: async () => {
      need('programs', 'keep files for programs');
      return `C:/Users/me/AppData/Roaming/FilePilot/plugin-data/${manifest.id}`;
    },
    startProgram: async (name, program, args = [], options = {}) => {
      need('programs', 'open programs');
      if (!/^[A-Za-z0-9][\w.-]{0,39}$/.test(String(name))) throw new Error('A program’s name is letters, digits, . _ - (up to 40)');
      const found = findOne(program);
      if (!found) throw new Error(`${program || 'That program'} is not on this computer`);
      if (!allowPrograms) throw new Error(`You did not allow ${manifest.name} to open ${programName(found)}`);
      if (record.background[name]?.running) throw new Error('It is already running');
      const words = args.map((a) => (typeof a === 'string' || typeof a === 'number' ? String(a) : a && typeof a.file === 'string' ? `<file: ${a.file}>` : (() => { throw new Error('A background program gets text arguments and files, no password or key'); })()));
      record.background[name] = { program: found, args: words, options: JSON.parse(JSON.stringify(options)), running: true };
    },
    programStatus: async (name) => {
      need('programs', 'open programs');
      const b = record.background[name];
      if (!b) return null;
      return { running: b.running, code: b.running ? null : 0, lines: programOutput ? programOutput(name, b.program, b.args) : [] };
    },
    stopProgram: async (name) => {
      need('programs', 'open programs');
      const b = record.background[name];
      if (!b || !b.running) return false;
      b.running = false;
      return true;
    },
    setRoute: async (route) => {
      need('proxy', 'route your connections');
      if (route === null || route === undefined) {
        record.route = null;
        return;
      }
      if (!route.host || !(Number(route.port) > 0)) throw new Error('A route needs the proxy’s host and port');
      const known = new Set(connections.map((c) => c.id));
      record.route = { label: route.label || manifest.name, type: route.type === 'http' ? 'http' : 'socks5', host: String(route.host), port: Number(route.port), username: route.username ?? null, password: route.password ?? null, all: route.all === true, connections: (route.connections || []).filter((id) => known.has(id)), except: route.all === true && !apiWithout.includes('tryConnection') ? (route.except || []).filter((id) => known.has(id)) : [] };
    },
    connections: async () => {
      need('proxy', 'route your connections');
      const recent = !apiWithout.includes('tryConnection');
      return connections.map((c) => ({ id: c.id, name: c.name, protocol: c.protocol || 'sftp', routable: !['local', 'custom'].includes(c.protocol || 'sftp'), ...(recent ? { open: !!c.open, failure: c.failure ?? null } : {}) }));
    },
    tryConnection: async (id) => {
      need('proxy', 'route your connections');
      const c = connections.find((x) => x.id === id);
      if (!c) throw new Error('No saved connection with that id');
      const r = record.route;
      if (!r || !(r.all ? !r.except.includes(id) : r.connections.includes(id))) throw new Error(`${c.name} does not go through ${manifest.name}’s route`);
      record.tries.push({ id, circuit: r.username });
      const out = tryConnection ? await tryConnection(id, JSON.parse(JSON.stringify(r))) : { ok: true };
      c.failure = out.ok ? null : out.error || 'Through Tor: refused';
      return { ok: !!out.ok, ...(out.ok ? {} : { error: c.failure }) };
    },
    reconnect: async (options = {}) => {
      need('proxy', 'route your connections');
      record.reconnects.push({ renew: options.renew === true, route: record.route ? JSON.parse(JSON.stringify(record.route)) : null });
      return { reconnected: 0, failed: [] };
    },
    probeProxy: async (port) => {
      need('proxy', 'route your connections');
      return proxies.includes(Number(port));
    },
    // FilePilot 0.9.1's network connections, read and written as the app's worker does (see socketOf).
    net: net
      ? Object.freeze({
          servers: async () => {
            need('sockets', 'connect to services');
            return connections.filter((c) => (c.protocol || 'sftp') === 'sftp').map((c) => ({ id: c.id, name: c.name, production: !!c.production }));
          },
          connect: async (spec = {}) => {
            need('sockets', 'connect to services');
            const s = JSON.parse(JSON.stringify(spec));
            if (!String(s.host || '').trim()) throw new Error('Give the host to connect to');
            if (!(Number(s.port) > 0 && Number(s.port) < 65536)) throw new Error('Give the port (1–65535)');
            const via = s.via ? connections.find((c) => c.id === s.via) : null;
            if (s.via && !via) throw new Error('That saved connection is not there anymore');
            record.net.push({ ...s });
            const raw = await net.connect(s);
            return socketOf(raw, { remote: raw.remote || `${s.host}:${s.port}`, tls: !!s.tls, tunnel: !!via, production: raw.production ?? !!(via && via.production) });
          },
        })
      : undefined,
    // FilePilot 0.9.1's MongoDB: `mongo` is the test's stand-in for the server (its methods by name); none: an
    // older FilePilot, without FilePilotAPI.mongo.
    mongo: mongo
      ? Object.freeze(
          Object.fromEntries(
            ['servers', 'findConfigs', 'open', 'databases', 'collections', 'find', 'count', 'aggregate', 'insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'command', 'cancel', 'close', 'export', 'import', 'backup', 'restore', 'copy', 'snapshot', 'snapshots', 'restoreSnapshot'].map((m) => [
              m,
              async (...args) => {
                need('database', 'open databases');
                const plainArgs = JSON.parse(JSON.stringify(args === undefined ? null : args));
                record.mongo.push({ call: m, args: plainArgs });
                if (typeof mongo[m] !== 'function') throw new Error(`The test's MongoDB has no ${m}`);
                const r = await mongo[m](...plainArgs);
                return r === undefined ? undefined : JSON.parse(JSON.stringify(r));
              },
            ]),
          ),
        )
      : undefined,
    db: Object.freeze({
      servers: async () => {
        need('database', 'open databases');
        return connections.filter((c) => (c.protocol || 'sftp') === 'sftp').map((c) => ({ id: c.id, name: c.name, production: !!c.production }));
      },
      files: async () => {
        need('database', 'open databases');
        return dbFiles.map((f) => ({ ...f }));
      },
      forgetFile: async (f = {}) => {
        need('database', 'open databases');
        dbFiles = dbFiles.filter((x) => !(x.path === f.path && (x.connection ?? null) === (f.connection ?? null)));
      },
      pickFile: async () => {
        need('database', 'open databases');
        const path = database.pick?.file ?? null;
        if (!path) return null;
        dbFiles.unshift({ connection: null, path });
        return { connection: null, path };
      },
      open: async (spec = {}) => {
        need('database', 'open databases');
        return dbOpen(spec);
      },
      query: async (handle, sql, params, options = {}) => {
        need('database', 'open databases');
        const h = dbHandle(handle);
        record.db.queries.push({ handle, sql: String(sql), params: params ?? null });
        const r = database.query ? await database.query(String(sql), params ?? null, h.spec) : [];
        const list = Array.isArray(r) ? r : [r];
        const max = Number(options.maxRows) > 0 ? Number(options.maxRows) : 1000;
        return list.map((x) => {
          const rows = x.rows || [];
          return { columns: x.columns || [], rows: rows.slice(0, max), rowCount: x.rowCount ?? rows.length, truncated: rows.length > max, rowsAffected: x.rowsAffected ?? 0, lastInsertId: x.lastInsertId ?? null };
        });
      },
      cancel: async (handle) => {
        dbHandle(handle);
        // database.cancel(handle): the pretend server's answer (true: it took it).
        (record.db.cancelled ||= []).push(handle);
        return database.cancel ? !!(await database.cancel(handle)) : false;
      },
      close: async (handle) => {
        need('database', 'open databases');
        record.db.closed.push(handle);
        dbOpenHandles.delete(handle);
      },
      export: async (handle, options = {}) => {
        need('database', 'open databases');
        dbHandle(handle);
        const path = database.pick?.export === undefined ? `/picked/${options.name || 'export'}.${options.format || 'csv'}` : database.pick.export;
        if (!path) return null;
        if ((options.format || 'csv') === 'sql' && !options.table) throw new Error('An SQL export needs the table its rows go into');
        record.db.exports.push({ handle, path, ...JSON.parse(JSON.stringify(options)) });
        return { path, rows: 0 };
      },
      dump: async (handle, options = {}) => {
        need('database', 'open databases');
        dbHandle(handle);
        const path = database.pick?.dump === undefined ? `/picked/${options.name || 'database'}.sql.gz` : database.pick.dump;
        if (!path) return null;
        record.db.dumps.push({ handle, path, ...JSON.parse(JSON.stringify(options)) });
        return { path, tables: 0, rows: 0, views: 0, notes: [] };
      },
      import: async (handle, options = {}) => {
        need('database', 'open databases');
        dbHandle(handle);
        const path = database.pick?.import === undefined ? '/picked/import.sql' : database.pick.import;
        if (!path || database.confirmImport === false) return null;
        record.db.imports.push({ handle, path, keepGoing: options.keepGoing === true });
        return { path, statements: 0, failed: 0, errors: [] };
      },
      findConfigs: async (server) => {
        need('database', 'open databases');
        const c = connections.find((x) => x.id === server);
        if (!c) throw new Error('That saved connection is not there anymore');
        if ((c.protocol || 'sftp') !== 'sftp') throw new Error(`${c.name} is not an SSH (SFTP) connection: a database can only be reached through SSH`);
        return JSON.parse(JSON.stringify((database.configs || {})[server] || []));
      },
      snapshot: async (handle, options = {}) => {
        need('database', 'open databases');
        dbHandle(handle);
        const s = { file: `20261223-120000--${String(options.label || 'backup').replace(/[^A-Za-z0-9._-]/g, '_')}.sql.gz`, path: `/data/db-snapshots/${options.name}/x.sql.gz`, size: 1024, made: 1766491200, label: String(options.label || 'backup') };
        (record.db.snapshots[options.name] ||= []).unshift(s);
        record.db.snapshotTables = [...(record.db.snapshotTables || []), options.tables || null];
        return s;
      },
      snapshots: async (name) => {
        need('database', 'open databases');
        return JSON.parse(JSON.stringify(record.db.snapshots[name] || []));
      },
      restore: async (handle, options = {}) => {
        need('database', 'open databases');
        dbHandle(handle);
        if (database.confirm === false) return null;
        record.db.restored.push({ handle, ...options });
        return { statements: 10, failed: 0, errors: [] };
      },
      copy: async (from, to, options = {}) => {
        need('database', 'open databases');
        const a = dbHandle(from);
        const b = dbHandle(to);
        if ((a.spec.engine === 'mariadb' ? 'mysql' : a.spec.engine) !== (b.spec.engine === 'mariadb' ? 'mysql' : b.spec.engine)) throw new Error('Both databases must be of the same kind (MySQL with MySQL, PostgreSQL with PostgreSQL…)');
        if (from === to) throw new Error('Choose another database to copy into');
        if (database.confirm === false) return null;
        record.db.copies.push({ from, to, ...JSON.parse(JSON.stringify(options)) });
        if (database.copy) await database.copy(a.spec, b.spec, options);
        return { statements: 10, failed: 0, errors: [] };
      },
      readTable: async () => {
        need('database', 'open databases');
        return database.table === undefined ? null : JSON.parse(JSON.stringify(database.table));
      },
      saveBack: async (handle) => {
        need('database', 'open databases');
        const h = dbHandle(handle);
        if (!h.spec.connection) throw new Error('This database is not a copy of a file on a server');
        record.db.savedBack.push(handle);
        return h.spec.file;
      },
    }),
    http: async (url, options = {}) => {
      need('network', 'use the internet');
      if (options.viaRoute) {
        need('proxy', 'send requests through its route');
        if (!record.route) throw new Error('The plugin’s route is off: turn it on first');
      }
      record.requests.push({ url, ...options });
      const r = http ? await http(url, options) : { status: 200, body: '' };
      return { status: 200, ok: (r.status ?? 200) < 400, headers: {}, body: '', ...r };
    },
  });
  // What a plugin has in FilePilot: the language, FilePilotAPI, and (with
  // "network") fetch. No require, no file system, no process. `globals`: what
  // the test lends of the browser Node lacks, e.g. a stand-in OffscreenCanvas.
  // An older FilePilot: the calls it does not have are not there.
  const api = apiWithout.length ? Object.freeze(Object.fromEntries(Object.entries(FilePilotAPI).filter(([k]) => !apiWithout.includes(k)))) : FilePilotAPI;
  const sandbox = { FilePilotAPI: api, console, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout, atob, btoa, Blob, ...globals };
  if (permissions.has('network')) sandbox.fetch = fetch;
  vm.runInNewContext(code, sandbox, { filename: manifest.entry || 'index.js' });

  // Everything in the manifest has code, and the code adds nothing it does not list.
  const c = manifest.contributes || {};
  const lists = [
    ['contributes.steps', c.steps, registered.steps],
    ['contributes.commands', c.commands, registered.commands],
    ['contributes.previews', c.previews, registered.previews],
    ['contributes.folderViews', c.folderViews, registered.folderViews],
    ['panels', manifest.panels, registered.panels],
  ];
  for (const [kind, list, map] of lists) {
    const listed = (list || []).map((x) => x.id).sort();
    const coded = [...map.keys()].sort();
    if (JSON.stringify(listed) !== JSON.stringify(coded)) {
      throw new Error(`${kind} in manifest.json (${listed.join(', ') || 'none'}) and the code (${coded.join(', ') || 'none'}) differ`);
    }
  }
  if (!!manifest.protocol !== !!registered.protocol || (manifest.protocol && manifest.protocol.scheme !== registered.protocol.scheme)) {
    throw new Error(
      `protocol in manifest.json (${manifest.protocol?.scheme ?? 'none'}) and registerProtocol in the code (${registered.protocol?.scheme ?? 'none'}) differ`,
    );
  }

  /**
   * The context of one run: it may only touch the places it was given.
   * `run.answers`: what the person answers ctx.ask (null: cancels);
   * `run.stopAfter`: Stop is pressed after that many progress reports.
   */
  const sideOf = (o) => (o && o.pane === 'other' ? 'other' : 'this');
  const onSide = (p, side) => (p.side ?? 'this') === side;

  const context = (places, extra, sshServer = null, run = {}) => {
    const log = [];
    const progress = [];
    const asked = [];
    let stopped = false;
    const notStopped = () => {
      if (stopped) throw new Error('Stopped');
    };
    // A backup or export into a folder this run was given (a step's folder on this computer).
    const dbToFile = async (kind, handle, options) => {
      need('database', 'open databases');
      need('files:write', 'save files');
      dbHandle(handle);
      const to = String(options.to || '');
      const ok = places.some((p) => (p.side ?? 'this') === 'this' && !p.connection && (p.kind === 'folder' ? within(p.path, to) : norm(parentOf(p.path)) === norm(parentOf(to))));
      if (!ok) throw new Error(`${manifest.name} may only save into a folder on this computer it was given, not ${to}`);
      if (!/\.(sql|sql\.gz|gz|csv|json)$/i.test(to)) throw new Error('Save as .sql, .sql.gz, .csv or .json');
      if (kind === 'export' && (options.format || 'csv') === 'sql' && !options.table) throw new Error('An SQL export needs the table its rows go into');
      record.db[kind === 'dump' ? 'dumps' : 'exports'].push({ handle, path: to, ...JSON.parse(JSON.stringify(options)) });
      record.written[to] = `<${kind} of ${handle}>`;
      return kind === 'dump' ? { path: to, tables: 0, rows: 0, views: 0, notes: [] } : { path: to, rows: 0 };
    };
    // Workflow steps only: import a given .sql file, or copy a database; the one changed backed up first.
    const dbChange = async (kind, handle, arg, options) => {
      need('database', 'open databases');
      const fn = kind === 'import' ? 'importDatabase' : 'copyDatabase';
      if (!run.step) throw new Error(`${manifest.name}: ${fn} works in workflow steps; elsewhere use FilePilotAPI.db.${kind}, which asks first`);
      const target = kind === 'copy' ? arg : handle;
      const into = dbHandle(target);
      if (kind === 'copy') dbHandle(handle);
      if (kind === 'import') {
        need('files:read', 'read files');
        const given = places.some((p) => (p.side ?? 'this') === 'this' && !p.connection && (p.kind === 'folder' ? within(p.path, arg) : norm(p.path) === norm(arg)));
        if (!given) throw new Error(`${manifest.name} may only run a file on this computer it was given, not ${arg}`);
        if (!/\.(sql|sql\.gz|gz)$/i.test(arg)) throw new Error('Give a .sql or .sql.gz file');
      }
      if (into.production && !run.allowProduction) throw new Error(`${into.spec.database || 'The database'} is on a production server: this workflow may not change production servers (turn that on in its settings)`);
      const name = String(options.backupName || into.spec.database || into.spec.file || 'database');
      const backup = { file: `20261223-120000--before_a_workflow_${kind}.sql.gz`, path: `/data/db-snapshots/${name}/x.sql.gz`, size: 1024, made: 1766491200, label: `before a workflow ${kind}` };
      (record.db.snapshots[name] ||= []).unshift(backup);
      if (kind === 'import') record.db.imports.push({ handle, from: arg, ...JSON.parse(JSON.stringify(options)) });
      else {
        record.db.copies.push({ from: handle, to: arg, ...JSON.parse(JSON.stringify(options)) });
        // database.copy(fromSpec, toSpec, options): a test's real copy between its pretend databases.
        if (database.copy) await database.copy(dbHandle(handle).spec, into.spec, options);
      }
      return { statements: 10, failed: 0, errors: [], backup };
    };
    const ctx = Object.freeze({
      ...extra,
      log: async (m) => void log.push(String(m)),
      progress: async (done, total, text) => {
        progress.push({ done: Number(done) || 0, total: Number(total) || 0, text: text == null ? '' : String(text) });
        if (run.stopAfter !== undefined && progress.length > run.stopAfter) stopped = true;
        return !stopped;
      },
      ...(run.command
        ? {
            askWebsite: async (suggestion = {}) => {
              const conn = run.connection;
              if (!conn) throw new Error('Only a saved connection has a website (files on this computer have none)');
              if (run.website === null) return null;
              const site = { url: String((run.website || suggestion).url || ''), root: String((run.website || suggestion).root || '/') };
              record.websites.push({ connection: conn.name, ...site });
              conn.website = site;
              return site;
            },
            ask: async (form) => {
              if (!form || !Array.isArray(form.fields)) throw new Error('ctx.ask needs { title, fields: [...] }');
              asked.push(form);
              if (run.answers === null) return null;
              // Defaults for what the test does not answer, as the dialog starts with them.
              const values = {};
              for (const f of form.fields) values[f.key] = f.default ?? (f.type === 'toggle' ? false : '');
              return { ...values, ...(run.answers || {}) };
            },
          }
        : {
            ask: async () => {
              throw new Error(`${manifest.name} can only ask questions in a command you started (workflow steps have fields instead)`);
            },
          }),
      platform,
      readFile: async (path, options) => {
        notStopped();
        need('files:read', 'read files');
        if (!places.some((p) => onSide(p, sideOf(options)) && (p.kind === 'file' ? norm(p.path) === norm(path) : within(p.path, path)))) {
          throw new Error(`${manifest.name} may only read the files it was given, not ${path}`);
        }
        const bytes = store.get(norm(path));
        if (!bytes) throw new Error(`No such file: ${path}`);
        return bytes;
      },
      readText: async (path, options) => new TextDecoder().decode(await ctx.readFile(path, options)),
      list: async (path, options) => {
        notStopped();
        need('files:read', 'read files');
        if (!places.some((p) => onSide(p, sideOf(options)) && p.kind === 'folder' && within(p.path, path))) {
          throw new Error(`${manifest.name} may only list the folders it was given, not ${path}`);
        }
        // A folder the test made unreadable (noAccess), as a server without permission says it.
        if (noAccess.some((f) => norm(f).replace(/\/+$/, '') === norm(path).replace(/\/+$/, ''))) throw new Error(`Permission denied: ${path}`);
        // The files of the test, and the folders their paths go through.
        const base = norm(path).replace(/\/+$/, '');
        const out = new Map();
        for (const [file, bytes] of store) {
          if (!file.startsWith(`${base}/`)) continue;
          const [first, ...deeper] = file.slice(base.length + 1).split('/');
          const p = `${base}/${first}`;
          if (!out.has(p)) out.set(p, { name: first, path: p, isDir: deeper.length > 0, size: deeper.length ? 0 : bytes.length });
        }
        return [...out.values()];
      },
      writeFile: async (path, data, options) => {
        notStopped();
        need('files:write', 'save files');
        if (!places.some((p) => onSide(p, sideOf(options)) && (p.kind === 'folder' ? within(p.path, path) : norm(parentOf(p.path)) === norm(parentOf(path))))) {
          throw new Error(`${manifest.name} may only save files next to the files it was given, not ${path}`);
        }
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        store.set(norm(path), bytes);
        record.written[norm(path)] = bytes;
      },
      // The person picks a file or folder (0.9.1): it may be read in this run.
      pickFile: async (o = {}) => {
        if (run.step) throw new Error(`${manifest.name} can only ask for a file while someone uses it (a panel or a command), not in a workflow step`);
        need('files:read', 'read files');
        const path = pick.file ?? null;
        record.picked.push({ kind: 'file', asked: plainOf(o), path });
        if (!path) return null;
        places.push({ path, kind: 'file' });
        return { path, name: path.split('/').pop() };
      },
      pickFolder: async (o = {}) => {
        if (run.step) throw new Error(`${manifest.name} can only ask for a folder while someone uses it (a panel or a command), not in a workflow step`);
        need('files:read', 'read files');
        const path = pick.folder ?? null;
        record.picked.push({ kind: 'folder', asked: plainOf(o), path });
        if (!path) return null;
        places.push({ path, kind: 'folder' });
        return { path, name: path.split('/').pop() };
      },
      saveFile: async (name, data, o = {}) => {
        if (run.step) throw new Error(`${manifest.name} can only ask where to save while someone uses it (a panel or a command)`);
        need('files:write', 'save files');
        const path = pick.save === undefined ? `/picked/${name}` : pick.save;
        record.picked.push({ kind: 'save', asked: { name: String(name), ...plainOf(o) }, path });
        if (!path) return null;
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        store.set(norm(path), bytes);
        record.written[norm(path)] = bytes;
        return { path, name: path.split('/').pop() };
      },
      localCopy: async (path, options) => {
        notStopped();
        need('files:read', 'read files');
        const grant = places.find((p) => onSide(p, sideOf(options)) && (p.kind === 'file' ? norm(p.path) === norm(path) : within(p.path, path)));
        if (!grant) throw new Error(`${manifest.name} may only use the files it was given, not ${path}`);
        if (!store.has(norm(path))) throw new Error(`No such file: ${path}`);
        // A server's file is downloaded first: a path on "this computer".
        const server = sideOf(options) === 'other' ? run.otherServer : run.server;
        return server ? `/tmp/filepilot-launch/copies${norm(path)}` : path;
      },
      findProgram: async (candidates) => {
        need('programs', 'open programs');
        for (const c of Array.isArray(candidates) ? candidates : [candidates]) {
          const found = findOne(c);
          if (found) return { path: found, name: programName(found) };
        }
        return null;
      },
      launch: async (program, args = [], options = {}) => {
        notStopped();
        need('programs', 'open programs');
        const found = findOne(program);
        if (!found) throw new Error(`${program || 'That program'} is not on this computer`);
        if (!Array.isArray(args)) throw new Error('launch(program, args): args is a list');
        const details = run.connection && run.connection.details;
        // What FilePilot makes of each argument: text as it is, files it writes.
        const words = args.map((a) => {
          if (typeof a === 'string' || typeof a === 'number') return String(a);
          if (a && a.password === true) {
            if (!details || !details.hasPassword) throw new Error('This connection has no password FilePilot could hand over');
            return '<password file>';
          }
          if (a && typeof a.file === 'string') {
            if (a.file.includes('{{keyFile}}') && (!details || details.auth !== 'key')) throw new Error('This connection signs in without a private key');
            return `<file${a.name ? ` ${a.name}` : ''}: ${a.file.replace(/\{\{keyFile\}\}/g, `<key file: ${a.key === 'ppk' ? 'ppk' : 'openssh'}>`)}>`;
          }
          if (a && (a.key === 'ppk' || a.key === 'openssh')) {
            if (!details || details.auth !== 'key') throw new Error('This connection signs in without a private key');
            return `<key file: ${a.key}>`;
          }
          throw new Error('launch: each argument is text, { password: true }, { key: "ppk" | "openssh" } or { file: text, name?, executable?, key? }');
        });
        if (!allowPrograms) throw new Error(`You did not allow ${manifest.name} to open ${programName(found)}`);
        record.launches.push({ program: found, args: words, options: JSON.parse(JSON.stringify(options || {})) });
        if (!options || options.wait !== true) return null;
        const r = launch ? await launch(found, words, options) : {};
        return { code: 0, stdout: '', stderr: '', ...r };
      },
      git: async (args = [], options = {}) => {
        notStopped();
        need('git', 'run git');
        const list = Array.isArray(args) ? args.map(String) : [];
        const sub = list[0] || '';
        const forbidden = ['-c', '-C', '--output', '--no-index', '--upload-pack', '--exec-path', '--git-dir', '--work-tree', '-F', '--file'];
        if (list.some((a) => forbidden.some((f) => a === f || a.startsWith(`${f}=`)))) throw new Error(`git ${sub} is not allowed for plugins`);
        const change = ['pull', 'checkout', 'switch', 'commit', 'add', 'push', 'merge', 'restore'].includes(sub) || (['branch', 'tag'].includes(sub) && list.slice(1).some((a) => !a.startsWith('-') || ['-d', '-D', '-m', '-M', '-a'].includes(a)));
        const known = change || ['fetch', 'log', 'show', 'diff', 'status', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'blame', 'describe', 'shortlog', 'cat-file', 'for-each-ref', 'merge-base', 'name-rev', 'show-ref', 'branch', 'tag', 'remote', 'stash', 'symbolic-ref', 'reflog', 'grep'].includes(sub);
        if (!known) throw new Error(`git ${sub} is not one of the commands plugins may run`);
        const cwd = options.cwd || (run.folder && run.folder.root) || (places[0] && (places[0].kind === 'folder' ? places[0].path : parentOf(places[0].path)));
        if (!cwd || !places.some((p) => within(p.kind === 'folder' ? p.path : parentOf(p.path), cwd) || within(cwd, p.path))) {
          throw new Error(`${manifest.name} may only run git in folders it was given`);
        }
        // In a workflow step the step is the consent; elsewhere the person confirms.
        if (change && !run.step && !confirmGit) throw new Error('You did not allow that git command');
        const server = (run.folder && run.folder.server) || run.server || null;
        record.git.push({ args: list, cwd, server, confirmed: change && !run.step, change });
        const r = git ? await git(list, cwd, server) : '';
        const o = typeof r === 'string' ? { stdout: r } : r || {};
        return { code: o.code ?? 0, stdout: o.stdout ?? '', stderr: o.stderr ?? '', kind: change ? 'change' : 'read' };
      },
      showDiff: async (diff = {}) => {
        record.diffs.push(JSON.parse(JSON.stringify(diff)));
      },
      openTab: async (panelId, options = {}) => {
        if (!(manifest.panels || []).some((p) => p.id === panelId)) throw new Error(`${manifest.name} has no panel “${panelId}” (manifest "panels")`);
        const folder = options.folder ? { root: String(options.folder), path: String(options.folder), pane: run.folder ? run.folder.pane : 'local', server: run.folder ? run.folder.server : run.server || null, connection: null } : run.folder || null;
        if (options.server === true && !sshServer) throw new Error(`${manifest.name} has no server here to open a tab for`);
        record.tabs.push({ panelId, title: options.title, state: options.state === undefined ? null : JSON.parse(JSON.stringify(options.state)), folder, ...(options.server === true && !options.folder ? { server: sshServer } : {}) });
      },
      ssh: async (command) => {
        notStopped();
        need('ssh', 'run SSH commands');
        if (!sshServer) throw new Error(`${manifest.name} was given no server to run commands on`);
        record.commands.push(command);
        return ssh ? ssh(command) : '';
      },
      terminal: async (command, options = {}) => {
        need('ssh', 'run SSH commands');
        if (run.step) throw new Error(`${manifest.name} can only open a terminal while you are there`);
        if (!sshServer) throw new Error(`${manifest.name} was given no server to open a terminal on`);
        const c = String(command);
        if (!c.trim() || /[\r\n]/.test(c)) throw new Error('terminal(): give one command line');
        record.terminals.push({ server: sshServer, command: c, title: options.title ?? manifest.name });
      },
      /** FilePilot 0.9.1: the plugin's connection type in a file tab, through this server. */
      openConnection: async (options = {}) => {
        need('ssh', 'work on servers');
        if (run.step) throw new Error(`${manifest.name} can only open a connection while you are there`);
        if (!manifest.protocol) throw new Error(`${manifest.name} has no connection type (manifest "protocol")`);
        if (!sshServer) throw new Error(`${manifest.name} has no server here to open a connection through`);
        record.connections.push({ server: sshServer, ...JSON.parse(JSON.stringify(options)) });
      },
      openFolder: async (path) => {
        need('ssh', 'work on servers');
        if (run.step) throw new Error(`${manifest.name} can only open a folder while you are there`);
        if (!sshServer) throw new Error(`${manifest.name} has no server here to open a folder on`);
        if (!String(path).startsWith('/')) throw new Error('openFolder: give a full path on the server, e.g. /var/www');
        record.folders.push({ server: sshServer, path: String(path) });
      },
      // FilePilot 0.9.1: MongoDB in workflow steps (files the step was given; changes backed up first).
      ...(mongo
        ? Object.fromEntries(
            ['backup', 'export', 'restore', 'import', 'copy'].map((kind) => [
              `mongo${kind[0].toUpperCase()}${kind.slice(1)}`,
              async (handle, options = {}) => {
                need('database', 'open databases');
                const o = JSON.parse(JSON.stringify(options));
                if (kind === 'backup' || kind === 'export') {
                  need('files:write', 'save files');
                  const to = String(o.to || '');
                  const ok = places.some((p) => (p.side ?? 'this') === 'this' && !p.connection && (p.kind === 'folder' ? within(p.path, to) : norm(parentOf(p.path)) === norm(parentOf(to))));
                  if (!ok) throw new Error(`${manifest.name} may only save into a folder on this computer it was given, not ${to}`);
                  record.written[to] = `<mongo ${kind} of ${handle}>`;
                } else {
                  if (!run.step) throw new Error(`${manifest.name}: mongo${kind} works in workflow steps`);
                  if (kind !== 'copy') {
                    need('files:read', 'read files');
                    const from = String(o.from || '');
                    if (!places.some((p) => p.kind === 'file' && norm(p.path) === norm(from))) throw new Error(`${manifest.name} may only read a file it was given, not ${from}`);
                  }
                }
                record.mongoSteps.push({ kind, handle: String(handle), ...o });
                return mongo.step ? mongo.step(kind, String(handle), o) : { collections: 0, views: 0, documents: 0, indexes: 0, notes: [], path: o.to };
              },
            ]),
          )
        : {}),
      dumpDatabase: async (handle, options = {}) => dbToFile('dump', handle, options),
      importDatabase: async (handle, options = {}) => dbChange('import', handle, String(options.from || ''), options),
      copyDatabase: async (from, to, options = {}) => dbChange('copy', from, String(to || ''), options),
      exportRows: async (handle, options = {}) => dbToFile('export', handle, options),
      openDatabase: async (spec = {}) => {
        need('database', 'open databases');
        const own = places.find((p) => p.kind === 'file' && spec.file && norm(p.path) === norm(String(spec.file)));
        const given = String(spec.engine).toLowerCase() === 'sqlite' && own ? { connection: sshServer ? `profile-${sshServer}` : null, path: String(spec.file) } : null;
        return dbOpen(given ? { ...spec, connection: given.connection } : spec, given);
      },
    });
    return { ctx, log, progress, asked };
  };

  /** The ctx of a folder view, or of a panel shown for a folder or in a tab. */
  const folderCtx = (place = {}) => {
    const f = place.folder || null;
    const folder = f ? { root: f.root, path: f.path || f.root, pane: f.server ? 'remote' : 'local', server: f.server || null, connection: f.server ? { id: `profile-${f.server}`, name: f.server, production: !!f.production } : null } : null;
    const places = folder ? [{ path: folder.root, kind: 'folder' }] : [];
    // A panel that follows a server (manifest panel "server"): { server: 'Live' }.
    const server = folder?.server || place.server || null;
    const connection = folder ? folder.connection : place.server ? { id: `profile-${place.server}`, name: place.server, production: !!place.production } : null;
    return context(places, { folder, state: place.state === undefined ? null : place.state, connection }, server, { folder, server }).ctx;
  };
  const message = (r) => (r === undefined || r === null ? undefined : typeof r === 'string' ? r : (r.message ?? r.title));
  /** What FilePilot keeps of a result (a plain copy: the plugin's objects come from its sandbox). */
  const outcome = (r) => (r === undefined || r === null ? undefined : typeof r === 'string' ? { message: r } : JSON.parse(JSON.stringify(r)));

  return {
    manifest,
    registered,
    record,
    /** A "location" value, as a step receives it. */
    place: (path, server = null) => ({ path, server }),

    /** Run a step with its values; { message, log }. A test run only calls steps with "changes": false. */
    /** `without`: calls an older FilePilot does not have (e.g. ['importDatabase'] for 0.9.0); `stopAfter`: Stop after that many progress reports. */
    async runStep(id, params = {}, { testRun = false, changed = [], allowProduction = false, without = [], stopAfter } = {}) {
      const def = (c.steps || []).find((s) => s.id === id);
      if (testRun && def?.changes !== false) throw new Error(`FilePilot does not call “${id}” in test runs: it does not say "changes": false`);
      const places = [];
      let sshServer = null;
      for (const f of def?.fields || []) {
        const v = params[f.key];
        if (f.type === 'location' && v) {
          if (f.pick !== 'folder') places.push({ path: v.path, kind: 'file', connection: v.server || null });
          if (f.pick !== 'file') places.push({ path: v.path, kind: 'folder', connection: v.server || null });
        }
        if (f.type === 'connection' && v) sshServer ??= v;
      }
      const { ctx, log, progress } = context(places, { testRun, mayChangeProduction: !!allowProduction, changed: permissions.has('uploads') ? changed : [] }, sshServer, { connection: null, step: true, allowProduction, stopAfter });
      const given0 = without.length ? Object.freeze(Object.fromEntries(Object.entries(ctx).filter(([k]) => !without.includes(k)))) : ctx;
      const r = await registered.steps.get(id)(params, given0);
      // Values for later steps: only those manifest.json declares ("outputs").
      const declared = (def?.outputs || []).map((o) => o.key);
      const given = r && typeof r === 'object' && r.values && typeof r.values === 'object' ? r.values : {};
      for (const k of Object.keys(given)) {
        if (!declared.includes(k)) throw new Error(`The step “${id}” gives {${k}}, which its "outputs" in manifest.json do not list`);
      }
      const values = Object.fromEntries(declared.filter((k) => given[k] !== undefined && given[k] !== null).map((k) => [k, String(given[k])]));
      return { message: message(r), outcome: outcome(r), log, progress, values };
    },

    /**
     * Run a command on files (paths, or { path, isDir }). `answers`: what the
     * person answers its question (null: cancels); `stopAfter`: press Stop
     * after that many progress reports; `details`: the connection's
     * address (plugins with "programs"), e.g. { protocol: 'sftp', host,
     * port: 22, user, auth: 'password', hasPassword: true }; `otherPane`:
     * { path, server } for commands with "otherPane".
     * { message, outcome, log, progress, asked }.
     */
    async runCommand(id, files, { server = null, connection, answers, stopAfter, website, details, otherPane } = {}) {
      // The connection's website gives each file its web address, as in FilePilot.
      const conn = connection === undefined ? (server ? { id: `profile-${server}`, name: server, website: null, production: false } : null) : connection;
      if (conn && permissions.has('programs')) {
        conn.details = details
          ? { protocol: 'sftp', host: 'example.com', port: 22, user: null, auth: 'password', keyFormat: null, hasPassword: false, hostKey: null, jump: null, folder: null, ...details }
          : (conn.details ?? null);
      }
      const def = (c.commands || []).find((x) => x.id === id);
      if (def?.count && files.length !== def.count) throw new Error(`FilePilot offers “${id}” only when ${def.count} are chosen ("count"), not ${files.length}`);
      // "on": where FilePilot offers it.
      const place = server ? (conn?.details?.protocol ?? null) : 'local';
      if (def?.on?.length && place && !def.on.some((o) => o.toLowerCase() === place)) {
        throw new Error(`FilePilot does not offer “${id}” on ${place === 'local' ? 'this computer' : `${place} connections`} ("on": ${JSON.stringify(def.on)})`);
      }
      const urlOf = (path) => {
        const w = conn && conn.website;
        if (!w) return null;
        const n = (s) => '/' + s.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const root = n(w.root || '/');
        const p = n(path);
        const rel = root === '/' ? p.slice(1) : p === root ? '' : p.startsWith(`${root}/`) ? p.slice(root.length + 1) : null;
        if (rel === null) return null;
        return `${w.url.replace(/\/+$/, '')}/${rel.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
      };
      const list = files
        .map((f) => (typeof f === 'string' ? { path: f, isDir: false } : f))
        .map((f) => ({ name: f.path.split('/').pop(), ...f, url: urlOf(f.path) }));
      const places = list.map((f) => ({ path: f.path, kind: f.isDir ? 'folder' : 'file' }));
      // "parentFolder": the folder around each of them too (never a drive's or server's top).
      if ((c.commands || []).find((x) => x.id === id)?.parentFolder) {
        for (const f of list) {
          const parent = parentOf(f.path);
          if (parent !== '/' && !/^[A-Za-z]:$/.test(parent) && !places.some((p) => p.kind === 'folder' && norm(p.path) === parent)) places.push({ path: parent, kind: 'folder' });
        }
      }
      // "otherPane": the folder open in the other pane, read with { pane: 'other' }.
      const other = def?.otherPane && otherPane ? { path: otherPane.path, server: otherPane.server ?? null, connection: otherPane.server ? { id: `profile-${otherPane.server}`, name: otherPane.server, website: null, production: false } : null } : null;
      if (other) places.push({ path: other.path, kind: 'folder', side: 'other' });
      // `website`: what the person enters when the plugin asks for the connection's website (null: cancels).
      const { ctx, log, progress, asked } = context(places, { files: list, server, connection: conn, otherPane: other }, server, {
        command: true,
        answers,
        stopAfter,
        connection: conn,
        website,
        server,
        otherServer: other?.server ?? null,
      });
      const r = await registered.commands.get(id)(ctx);
      return { message: message(r), outcome: outcome(r), log, progress, asked };
    },

    /**
     * Files were uploaded: what the plugin's onUpload gets ({ path, isDir, url,
     * connection }), and what it reports ({ message, outcome }).
     */
    async upload(files) {
      if (!registered.onUpload) throw new Error('The plugin has no onUpload');
      const list = files.map((f) => ({ name: f.path.split('/').filter(Boolean).pop(), isDir: false, url: null, connection: null, ...f }));
      const r = await registered.onUpload(JSON.parse(JSON.stringify(list)));
      return { message: message(r), outcome: outcome(r) };
    },

    /** Files were changed on servers: what onChange gets ({ change, path, isDir, url, from, fromUrl, connection }). */
    async change(files) {
      if (!registered.onChange) throw new Error('The plugin has no onChange');
      const list = files.map((f) => ({ name: f.path.split('/').filter(Boolean).pop(), isDir: false, url: null, connection: null, change: 'upload', ...f }));
      const r = await registered.onChange(JSON.parse(JSON.stringify(list)));
      return { message: message(r), outcome: outcome(r) };
    },

    /** Press Test settings: { ok, message, details } (a thrown error is a failed test). */
    async check() {
      if (!registered.check) throw new Error('The plugin has no registerCheck');
      try {
        const r = await registered.check();
        if (r === undefined || r === null) return { ok: true, message: 'Everything works', details: [] };
        if (typeof r === 'string') return { ok: true, message: r, details: [] };
        return { ok: r.ok !== false, message: r.message ?? '', details: Array.from(r.details || [], String) };
      } catch (e) {
        return { ok: false, message: e && e.message ? e.message : String(e), details: [] };
      }
    },

    /** The choices of a "select" setting, as its list shows them (also when the plugin fills them in). */
    async settingChoices(key) {
      const o = registered.settings.get(key);
      if (!o) throw new Error(`No setting ${key}`);
      const list = typeof o.options === 'function' ? await o.options() : o.options || [];
      // Array.from: a plain array of this side (the plugin's comes from its sandbox).
      return Array.from(list, (c) => (c && typeof c === 'object' ? { value: String(c.value), label: String(c.label ?? c.value) } : { value: String(c), label: String(c) }));
    },

    /** The settings the user sees (manifest.json and registerSetting). */
    settings: () =>
      [...registered.settings.entries()].map(([key, o]) => ({
        key,
        label: o.label ?? key,
        type: o.type ?? 'text',
        default: o.default,
        required: o.required === true,
        help: o.help,
        group: o.group,
      })),
    /** Fill in a setting, as the user does on the plugin's page. */
    setSetting: (key, value) => void (record.settings[key] = String(value)),

    /** An app event, as FilePilot sends it to listeners (FilePilotAPI.events.on). */
    async emit(name, data) {
      for (const fn of eventFns.get(String(name)) || []) await fn(JSON.parse(JSON.stringify(data ?? null)));
    },

    /** The marks the plugin gives a folder's files (registerDecorations): { connection, path, files: [{ name, isDir, size }] }. */
    async decorate(folder) {
      if (!decorate) throw new Error(`${manifest.name} marks no files (registerDecorations)`);
      const r = await decorate(JSON.parse(JSON.stringify(folder)));
      if (!Array.isArray(r)) throw new Error('registerDecorations: return a list of { name, badge, tone, tip }');
      const names = new Set((folder.files || []).map((f) => f.name));
      return JSON.parse(JSON.stringify(r)).filter((m) => names.has(m.name) && m.badge);
    },

    /**
     * The HTML a panel shows now. `place`: { folder, state } for a panel
     * that follows a folder view or a tab opened with ctx.openTab; folder:
     * { root, path?, server? } (server: null for this computer); { server,
     * production?, state? } for a panel that follows a server.
     */
    async renderPanel(id, place) {
      const panel = registered.panels.get(id);
      if (!panel) throw new Error(`No panel ${id}`);
      if (typeof panel.render !== 'function') throw new Error(`The panel ${id} has no render()`);
      // Every panel gets a ctx (FilePilot 0.9.1): one that follows nothing is given no files.
      const drawn = await panel.render(folderCtx(place ?? {}));
      // { html, grids, trees, charts, lists, json, logs }: the data of its parts (record.grids, record.parts).
      if (drawn && typeof drawn === 'object' && typeof drawn.html === 'string') {
        record.grids = JSON.parse(JSON.stringify(drawn.grids || {}));
        record.code = JSON.parse(JSON.stringify(drawn.code || {}));
        for (const id of Object.keys(record.grids)) if (!drawn.html.includes(`data-grid="${id}"`)) throw new Error(`The grid "${id}" has no <fp-grid data-grid="${id}"> in the HTML`);
        record.parts = {};
        for (const [kind, tag, attr] of [['trees', 'fp-tree', 'data-tree'], ['charts', 'fp-chart', 'data-chart'], ['lists', 'fp-list', 'data-list'], ['json', 'fp-json', 'data-json'], ['logs', 'fp-log', 'data-log']]) {
          if (!drawn[kind]) continue;
          record.parts[kind] = JSON.parse(JSON.stringify(drawn[kind]));
          // Data without its element: shown nowhere (a typo, or a part drawn only sometimes).
          for (const id of Object.keys(record.parts[kind])) if (!drawn.html.includes(`${attr}="${id}"`)) record.warnings.push(`render() gave ${kind}.${id}, but the HTML has no <${tag} ${attr}="${id}">`);
        }
        return drawn.html;
      }
      if (typeof drawn !== 'string') throw new Error('render() must return an HTML string, or { html, grids }');
      // Plain HTML: no parts drawn from data now (none left from a render before).
      record.grids = {};
      record.parts = {};
      return drawn;
    },

    /**
     * Click a button with data-action="<action>" in a panel, with the
     * panel's inputs by name. { redraw, html }: the panel as drawn after.
     */
    async panelAction(id, action, values = {}, place) {
      const panel = registered.panels.get(id);
      if (!panel) throw new Error(`No panel ${id}`);
      const r = typeof panel.onAction === 'function' ? await panel.onAction(action, values, folderCtx(place ?? {})) : false;
      const redraw = typeof panel.onAction === 'function' && r !== false;
      // { toast }: a message after the action (record.toasts).
      const toast = r && typeof r === 'object' && r.toast ? JSON.parse(JSON.stringify(r.toast)) : undefined;
      if (toast) record.toasts.push(toast);
      return { redraw, ...(toast ? { toast } : {}), html: redraw ? await this.renderPanel(id, place) : undefined };
    },

    /** The bar a folder view shows above the file list for `folder` ({ root, path?, server? }). */
    async renderFolderView(id, folder) {
      const view = registered.folderViews.get(id);
      if (!view) throw new Error(`No folder view ${id}`);
      const html = await view.render(folderCtx({ folder }));
      if (typeof html !== 'string') throw new Error('A folder view must return an HTML string');
      return html;
    },

    /** Click a button of a folder view's bar. { redraw, html }. */
    async folderViewAction(id, action, values = {}, folder) {
      const view = registered.folderViews.get(id);
      if (!view) throw new Error(`No folder view ${id}`);
      const r = typeof view.onAction === 'function' ? await view.onAction(action, values, folderCtx({ folder })) : false;
      const redraw = typeof view.onAction === 'function' && r !== false;
      return { redraw, html: redraw ? await this.renderFolderView(id, folder) : undefined };
    },

    /**
     * Open a connection of the plugin's type, as FilePilot does for a saved
     * connection, and use it with the calls FilePilot makes.
     */
    async connect(config = {}) {
      if (!registered.protocol) throw new Error('This plugin has not registered a connection type');
      const handler = registered.protocol.handler;
      const cfg = { host: '', port: null, username: null, credential_id: null, options: {}, ...config };
      // FilePilot 0.9.1: open(config, conn) gives one object per connection; conn.ssh runs on the server it goes through.
      const opened = typeof handler.open === 'function';
      const h = opened
        ? await handler.open(cfg, {
            ssh: async (command) => {
              need('ssh', 'run SSH commands');
              record.commands.push(String(command));
              return ssh ? ssh(String(command)) : '';
            },
          })
        : handler;
      if (!h || typeof h !== 'object') throw new Error('open() must return the connection (an object with listDir, readFile…)');
      const need2 = (name) => {
        if (typeof h[name] !== 'function') throw new Error(`The plugin does not support ${name}`);
        return h[name].bind(h);
      };
      const r = opened ? h : (await need2('connect')(cfg)) || {};
      const self = {
        capabilities: { ...(r.capabilities ?? {}) },
        banner: opened && h.banner ? JSON.parse(JSON.stringify(h.banner)) : null,
        /** A button of the banner (onAction), as FilePilot presses it. */
        action: async (id) => need2('onAction')(String(id)),
        async list(path) {
          const entries = await need2('listDir')(path);
          if (!Array.isArray(entries)) throw new Error('listDir must return a list of entries');
          return Array.from(entries, (e, i) => checkEntry(e, `listDir('${path}')[${i}]`));
        },
        stat: async (path) => checkEntry(await need2('stat')(path), `stat('${path}')`),
        /** The whole file (from `offset`), through onChunk and onEnd. */
        async read(path, offset = 0) {
          const read = need2('readFile');
          const chunks = [];
          await new Promise((resolve, reject) => {
            let done = false;
            const finish = (fn, v) => {
              if (!done) {
                done = true;
                fn(v);
              }
            };
            // Like FilePilot: bytes (a Uint8Array, also from the plugin's realm) or a list of numbers.
            const onChunk = async (chunk) => {
              if (!ArrayBuffer.isView(chunk) && !Array.isArray(chunk)) throw new Error('readFile must send chunks of bytes (Uint8Array)');
              chunks.push(Uint8Array.from(/** @type {ArrayLike<number>} */ (chunk)));
            };
            try {
              const p = read(path, offset, onChunk, () => finish(resolve), (e) => finish(reject, e instanceof Error ? e : new Error(String(e))));
              if (p && typeof p.then === 'function') p.catch((e) => finish(reject, e));
            } catch (e) {
              finish(reject, e);
            }
            // A read that never ends would hang FilePilot's transfer.
            setTimeout(() => finish(reject, new Error(`readFile('${path}') did not call onEnd or onError within 5 s`)), 5000).unref?.();
          });
          const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
          let at = 0;
          for (const c of chunks) {
            out.set(c, at);
            at += c.length;
          }
          return out;
        },
        readText: async function (path) {
          return new TextDecoder().decode(await this.read(path));
        },
        /** Upload `data` in chunks of `chunkSize` bytes. */
        async write(path, data, { offset = 0, chunkSize = 64 * 1024 } = {}) {
          const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
          const session = await need2('writeFileStart')(path, offset, bytes.length);
          if (!session || typeof session.writeChunk !== 'function') throw new Error('writeFileStart must return { writeChunk, writeEnd }');
          for (let i = 0; i < bytes.length; i += chunkSize) await session.writeChunk(bytes.slice(i, i + chunkSize));
          if (typeof session.writeEnd === 'function') await session.writeEnd();
        },
        mkdir: (path, recursive = false) => need2('mkdir')(path, recursive),
        rmdir: (path, recursive = false) => need2('rmdir')(path, recursive),
        delete: (path) => need2('deleteFile')(path),
        rename: (from, to) => need2('rename')(from, to),
        disconnect: async () => {
          if (opened) {
            if (typeof h.close === 'function') await h.close();
          } else if (typeof h.disconnect === 'function') await h.disconnect();
        },
      };
      return self;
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
