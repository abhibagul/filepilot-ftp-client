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
 * `git`: what git answers (ctx.git), e.g. by its first argument;
 * `confirmGit: false`: the person declines git commands that change things.
 * `database`: what databases answer (FilePilotAPI.db): `query` gives the
 * results of SQL (a list of { columns, rows, rowsAffected } or one), `open`
 * may throw to fail a connection, `pick` is what the person picks in the
 * file dialogs (null: cancels), `confirmImport: false` declines imports.
 */
export async function loadPlugin({ files = {}, settings = {}, secrets = {}, http, ssh, dir, globals = {}, programs = [], platform = 'windows', launch, allowPrograms = true, connections = [], proxies = [], programOutput, git, confirmGit = true, database = {} } = {}) {
  // `dir`: another plugin folder (a URL or a path), e.g. a test fixture.
  const base = dir ? (dir instanceof URL ? dir : pathToFileURL(String(dir))) : root;
  const folder = base.href.endsWith('/') ? base : new URL(`${base.href}/`);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
  const code = await readFile(new URL(manifest.entry || 'index.js', folder), 'utf8');
  const permissions = new Set(manifest.permissions || []);
  const registered = { steps: new Map(), commands: new Map(), previews: new Map(), panels: new Map(), folderViews: new Map(), settings: new Map(), protocol: null, check: null, onUpload: null };
  // Settings listed in manifest.json come first; the code may add more.
  for (const st of manifest.settings || []) if (st?.key) registered.settings.set(st.key, st);
  const record = { logs: [], notifications: [], requests: [], commands: [], written: {}, settings: { ...settings }, secrets: { ...secrets }, websites: [], launches: [], route: null, reconnects: [], background: {}, git: [], diffs: [], tabs: [], terminals: [], folders: [], grids: {}, db: { opened: [], queries: [], exports: [], dumps: [], imports: [], closed: [], savedBack: [], snapshots: {}, restored: [], copies: [] }, code: {} };
  const store = new Map(Object.entries(files).map(([p, d]) => [norm(p), typeof d === 'string' ? new TextEncoder().encode(d) : d]));
  const need = (p, what) => {
    if (!permissions.has(p)) throw new Error(`${manifest.name} has no permission to ${what} (it needs "${p}" in manifest.json)`);
  };

  const programName = (p) => String(p).replace(/\\/g, '/').split('/').pop().replace(/\.(exe|cmd|bat|com|app)$/i, '');
  /** A program "on this computer": by its path, or by its name as on PATH. */
  const findOne = (c) => {
    const want = String(c);
    if (/[\\/]/.test(want)) return programs.find((p) => norm(p).toLowerCase() === norm(want).toLowerCase()) ?? null;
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
    dbOpenHandles.set(handle, { spec: JSON.parse(JSON.stringify(spec)) });
    record.db.opened.push({ handle, ...JSON.parse(JSON.stringify(spec)) });
    const server = { mysql: engine === 'mariadb' ? 'MariaDB 10.11' : 'MySQL 8.0', postgres: 'PostgreSQL 16', sqlite: 'SQLite 3.45' }[kind];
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
    refreshPanel: () => {},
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
      record.route = { label: route.label || manifest.name, type: route.type === 'http' ? 'http' : 'socks5', host: String(route.host), port: Number(route.port), username: route.username ?? null, password: route.password ?? null, all: route.all === true, connections: (route.connections || []).filter((id) => known.has(id)) };
    },
    connections: async () => {
      need('proxy', 'route your connections');
      return connections.map((c) => ({ id: c.id, name: c.name, protocol: c.protocol || 'sftp', routable: !['local', 'custom'].includes(c.protocol || 'sftp') }));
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
        return false;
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
        if (database.confirm === false) return null;
        record.db.copies.push({ from, to, ...JSON.parse(JSON.stringify(options)) });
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
  const sandbox = { FilePilotAPI, console, TextEncoder, TextDecoder, URL, URLSearchParams, setTimeout, clearTimeout, atob, btoa, Blob, ...globals };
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
      openFolder: async (path) => {
        need('ssh', 'work on servers');
        if (run.step) throw new Error(`${manifest.name} can only open a folder while you are there`);
        if (!sshServer) throw new Error(`${manifest.name} has no server here to open a folder on`);
        if (!String(path).startsWith('/')) throw new Error('openFolder: give a full path on the server, e.g. /var/www');
        record.folders.push({ server: sshServer, path: String(path) });
      },
      dumpDatabase: async (handle, options = {}) => dbToFile('dump', handle, options),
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
    async runStep(id, params = {}, { testRun = false, changed = [] } = {}) {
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
      const { ctx, log, progress } = context(places, { testRun, changed: permissions.has('uploads') ? changed : [] }, sshServer, { connection: null, step: true });
      const r = await registered.steps.get(id)(params, ctx);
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
      const drawn = await panel.render(place === undefined ? undefined : folderCtx(place));
      // { html, grids }: the spreadsheets of its <fp-grid data-grid="…"> (record.grids).
      if (drawn && typeof drawn === 'object' && typeof drawn.html === 'string') {
        record.grids = JSON.parse(JSON.stringify(drawn.grids || {}));
        record.code = JSON.parse(JSON.stringify(drawn.code || {}));
        for (const id of Object.keys(record.grids)) if (!drawn.html.includes(`data-grid="${id}"`)) throw new Error(`The grid "${id}" has no <fp-grid data-grid="${id}"> in the HTML`);
        return drawn.html;
      }
      if (typeof drawn !== 'string') throw new Error('render() must return an HTML string, or { html, grids }');
      record.grids = {};
      return drawn;
    },

    /**
     * Click a button with data-action="<action>" in a panel, with the
     * panel's inputs by name. { redraw, html }: the panel as drawn after.
     */
    async panelAction(id, action, values = {}, place) {
      const panel = registered.panels.get(id);
      if (!panel) throw new Error(`No panel ${id}`);
      const r = typeof panel.onAction === 'function' ? await panel.onAction(action, values, place === undefined ? undefined : folderCtx(place)) : false;
      const redraw = typeof panel.onAction === 'function' && r !== false;
      return { redraw, html: redraw ? await this.renderPanel(id, place) : undefined };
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
      const h = registered.protocol.handler;
      const need = (name) => {
        if (typeof h[name] !== 'function') throw new Error(`The plugin does not support ${name}`);
        return h[name].bind(h);
      };
      const r = (await need('connect')({ host: '', port: null, username: null, credential_id: null, options: {}, ...config })) || {};
      return {
        capabilities: { ...(r.capabilities ?? {}) },
        async list(path) {
          const entries = await need('listDir')(path);
          if (!Array.isArray(entries)) throw new Error('listDir must return a list of entries');
          return Array.from(entries, (e, i) => checkEntry(e, `listDir('${path}')[${i}]`));
        },
        stat: async (path) => checkEntry(await need('stat')(path), `stat('${path}')`),
        /** The whole file (from `offset`), through onChunk and onEnd. */
        async read(path, offset = 0) {
          const read = need('readFile');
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
          const session = await need('writeFileStart')(path, offset, bytes.length);
          if (!session || typeof session.writeChunk !== 'function') throw new Error('writeFileStart must return { writeChunk, writeEnd }');
          for (let i = 0; i < bytes.length; i += chunkSize) await session.writeChunk(bytes.slice(i, i + chunkSize));
          if (typeof session.writeEnd === 'function') await session.writeEnd();
        },
        mkdir: (path, recursive = false) => need('mkdir')(path, recursive),
        rmdir: (path, recursive = false) => need('rmdir')(path, recursive),
        delete: (path) => need('deleteFile')(path),
        rename: (from, to) => need('rename')(from, to),
        disconnect: async () => {
          if (typeof h.disconnect === 'function') await h.disconnect();
        },
      };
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
