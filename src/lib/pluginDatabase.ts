/**
 * Plugin calls for databases ("database" permission). Every call is checked
 * here; the backend (commands/database) connects, runs SQL, and writes and
 * reads the files of exports, dumps and imports (always files the person
 * picked: a plugin never names a path on this computer).
 *
 * - Through a saved SSH connection only after the person allowed that
 *   connection for the plugin (asked once).
 * - SQLite files only when the person chose them (a file dialog, or a
 *   command run on the file); FilePilot remembers them for the plugin.
 * - A database a plugin opened is that plugin's (the backend checks).
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction } from './connectionMeta';
import { resolveConnection } from './macroSandbox';
import { endRun, reportProgress, runStopped, startRun } from './pluginUi';

export const ENGINES = ['mysql', 'mariadb', 'postgres', 'sqlite'] as const;

/** A SQLite file the person gave the plugin: on this computer (connection null) or on a saved connection. */
export interface DbFile {
  connection: string | null;
  path: string;
}

const filesKey = (pluginId: string) => `plugin-consent:${pluginId}:db-files`;
const viaKey = (pluginId: string, profileId: string) => `plugin-consent:${pluginId}:db-via:${profileId}`;

export async function rememberedFiles(pluginId: string): Promise<DbFile[]> {
  try {
    const v = JSON.parse((await api.getSetting(filesKey(pluginId))) || '[]');
    return Array.isArray(v) ? v.filter((f) => f && typeof f.path === 'string').map((f) => ({ connection: typeof f.connection === 'string' ? f.connection : null, path: f.path })) : [];
  } catch {
    return [];
  }
}

const sameFile = (a: DbFile, b: DbFile) => (a.connection ?? null) === (b.connection ?? null) && a.path === b.path;

export async function rememberFile(pluginId: string, file: DbFile) {
  const all = (await rememberedFiles(pluginId)).filter((f) => !sameFile(f, file));
  all.unshift(file);
  await api.saveSetting(filesKey(pluginId), JSON.stringify(all.slice(0, 50)));
}

export async function forgetFile(pluginId: string, file: DbFile) {
  const all = (await rememberedFiles(pluginId)).filter((f) => !sameFile(f, file));
  await api.saveSetting(filesKey(pluginId), JSON.stringify(all));
}

function need(perms: string[], pluginName: string) {
  if (!perms.includes('database')) throw new Error(`${pluginName} has no permission to open databases (it needs "database")`);
}

const text = (v: unknown, max = 500) => (v === undefined || v === null ? undefined : String(v).slice(0, max));

/** Saved connections a database can be reached through (SSH): ids and names only. */
export function sshServers() {
  return useConnectionStore
    .getState()
    .profiles.filter((p) => String(p.protocol).toLowerCase() === 'sftp')
    .map((p) => ({ id: p.id, name: p.name, production: isProduction(p) }));
}

function profileById(id: string) {
  return useConnectionStore.getState().profiles.find((p) => p.id === id);
}

/** The person allows the plugin to reach databases through `profileId` (asked once). */
export async function viaConsent(pluginId: string, pluginName: string, profileId: string, target: string) {
  const profile = profileById(profileId);
  if (!profile) throw new Error('That saved connection is not there anymore');
  if (String(profile.protocol).toLowerCase() !== 'sftp') throw new Error(`${profile.name} is not an SSH (SFTP) connection: a database can only be reached through SSH`);
  if ((await api.getSetting(viaKey(pluginId, profileId)).catch(() => null)) === 'true') return profile;
  const ok = await useModalStore
    .getState()
    .confirm(
      'Allow database connections?',
      `“${pluginName}” wants to reach databases through ${profile.name} (now ${target}), over its SSH connection.${isProduction(profile) ? ' It is marked as production.' : ''} Allow it for this plugin from now on?`,
      { confirmLabel: 'Allow' },
    );
  if (!ok) throw new Error(`You did not allow ${pluginName} to use ${profile.name}`);
  await api.saveSetting(viaKey(pluginId, profileId), 'true');
  return profile;
}

/** Connections a plugin may use for databases, to show (and take back) in its details. */
export async function allowedServers(pluginId: string): Promise<{ id: string; name: string }[]> {
  const out = [];
  for (const p of useConnectionStore.getState().profiles) {
    if ((await api.getSetting(viaKey(pluginId, p.id)).catch(() => null)) === 'true') out.push({ id: p.id, name: p.name });
  }
  return out;
}

export async function forgetServer(pluginId: string, profileId: string) {
  await api.saveSetting(viaKey(pluginId, profileId), '');
}

interface OpenInfo {
  handle: string;
  engine: string;
  server: string;
  version: string;
  database: string | null;
  tunnel: boolean;
}

/** What each open database came from (for messages and the production flag). */
const openedFrom = new Map<string, { pluginId: string; production: boolean; name: string }>();

/**
 * Open a database. `given`: the SQLite file is one the plugin was given in
 * this run (a command on the file), so it need not have been chosen before.
 */
export async function openDatabase(pluginId: string, pluginName: string, raw: unknown, given?: DbFile): Promise<OpenInfo & { production: boolean; name: string }> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const engine = String(o.engine ?? '').toLowerCase();
  if (!(ENGINES as readonly string[]).includes(engine)) throw new Error(`Open a mysql, mariadb, postgres or sqlite database (not "${engine}")`);
  let password = text(o.password, 1000);
  if (o.secret !== undefined && o.secret !== null) {
    password = (await invoke<string | null>('get_plugin_secret', { pluginId, key: String(o.secret) })) ?? '';
  }
  const tls = ['off', 'prefer', 'require', 'verify'].includes(String(o.tls)) ? String(o.tls) : undefined;
  const spec: Record<string, unknown> = {
    engine,
    host: text(o.host, 255),
    port: Number(o.port) > 0 && Number(o.port) < 65536 ? Math.floor(Number(o.port)) : undefined,
    user: text(o.user, 255),
    password,
    database: text(o.database, 255),
    tls,
    readOnly: o.readOnly === true,
  };
  let ssh: unknown = null;
  let production = false;
  let name = '';

  if (engine === 'sqlite') {
    const file: DbFile = { connection: typeof o.connection === 'string' && o.connection ? o.connection : null, path: String(o.file ?? '') };
    if (!file.path) throw new Error('Give the SQLite file (file), or let the person pick one (pickFile)');
    const known = (given && sameFile(given, file)) || (await rememberedFiles(pluginId)).some((f) => sameFile(f, file));
    if (!known) throw new Error(`${pluginName} may only open SQLite files you chose (pick one, or run it on the file)`);
    await rememberFile(pluginId, file);
    name = file.path.split(/[\\/]/).pop() || file.path;
    if (file.connection) {
      const profile = profileById(file.connection);
      if (!profile) throw new Error('The connection of that file is not saved anymore');
      production = isProduction(profile);
      const conn = await resolveConnection(profile.id);
      // A copy here; saveBack() puts it back on the server.
      spec.file = await api.localCopy(conn, file.path);
      spec.remoteConnection = conn;
      spec.remotePath = file.path;
      name = `${name} on ${profile.name}`;
    } else {
      spec.file = file.path;
    }
  } else if (typeof o.via === 'string' && o.via) {
    const target = `${spec.host || '127.0.0.1'}:${spec.port || (engine === 'postgres' ? 5432 : 3306)}`;
    const profile = await viaConsent(pluginId, pluginName, o.via, target);
    production = isProduction(profile);
    const conn = await resolveConnection(profile.id);
    ssh = useConnectionStore.getState().sshCredentials(conn);
    if (!ssh) throw new Error(`${profile.name} is not an SSH connection`);
    name = `${spec.database || engine} on ${profile.name}`;
  } else {
    if (!spec.host) throw new Error('Give the database server (host), or a saved SSH connection to reach it through (via)');
    name = `${spec.database || engine} on ${spec.host}`;
  }
  const info = await invoke<OpenInfo>('db_connect', { owner: pluginId, spec, ssh });
  openedFrom.set(info.handle, { pluginId, production, name });
  return { ...info, production, name };
}

// Progress of exports, dumps and imports, shown as the plugin's run card (with Stop).
const runsByHandle = new Map<string, string>();
let listening = false;
function listenProgress() {
  if (listening) return;
  listening = true;
  void listen<{ handle: string; done: number; total: number | null; text: string }>('db-progress', (e) => {
    const run = runsByHandle.get(e.payload.handle);
    if (run) reportProgress(run, e.payload.done, e.payload.total ?? 0, e.payload.text);
  }).catch(() => {
    listening = false;
  });
}

let runSeq = 0;
export async function asRun<T>(pluginId: string, pluginName: string, handle: string, title: string, work: () => Promise<T>, cancel = 'db_cancel'): Promise<T> {
  listenProgress();
  const runId = `db-run-${++runSeq}`;
  startRun({ id: runId, pluginId, pluginName, title });
  runsByHandle.set(handle, runId);
  // Stop on the card: the backend stops the query and the file.
  const watch = setInterval(() => {
    if (runStopped(runId)) {
      clearInterval(watch);
      void invoke(cancel, { owner: pluginId, handle }).catch(() => {});
    }
  }, 300);
  try {
    return await work();
  } finally {
    clearInterval(watch);
    runsByHandle.delete(handle);
    endRun(runId);
  }
}

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 120) || 'export';
export const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

export async function handleDatabaseCall(pluginId: string, pluginName: string, perms: string[], method: string, args: unknown[]): Promise<unknown> {
  need(perms, pluginName);
  const handle = String(args[0] ?? '');
  const options = (args[1] && typeof args[1] === 'object' ? args[1] : {}) as Record<string, unknown>;
  switch (method) {
    case 'dbServers':
      return sshServers();
    case 'dbFiles':
      return rememberedFiles(pluginId);
    case 'dbForgetFile': {
      const f = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as Record<string, unknown>;
      await forgetFile(pluginId, { connection: typeof f.connection === 'string' ? f.connection : null, path: String(f.path ?? '') });
      return null;
    }
    case 'dbPickFile': {
      const path = await invoke<string | null>('db_pick_file', { save: false, title: 'Choose a SQLite database', extensions: ['sqlite', 'sqlite3', 'db', 'db3', 's3db', 'sl3'] });
      if (!path) return null;
      const file = { connection: null, path };
      await rememberFile(pluginId, file);
      return file;
    }
    case 'dbOpen':
      return openDatabase(pluginId, pluginName, args[0]);
    case 'dbQuery': {
      const params = Array.isArray(args[2]) ? args[2] : undefined;
      const o = (args[3] && typeof args[3] === 'object' ? args[3] : {}) as Record<string, unknown>;
      return invoke('db_query', { owner: pluginId, handle, sql: String(args[1] ?? ''), params, maxRows: Number(o.maxRows) > 0 ? Math.floor(Number(o.maxRows)) : undefined });
    }
    case 'dbCancel':
      return invoke('db_cancel', { owner: pluginId, handle });
    case 'dbClose':
      openedFrom.delete(handle);
      return invoke('db_close', { owner: pluginId, handle });
    case 'dbExport': {
      const format = ['csv', 'json', 'sql'].includes(String(options.format)) ? String(options.format) : 'csv';
      const name = `${safeName(String(options.name ?? 'export'))}.${format}`;
      const path = await invoke<string | null>('db_pick_file', { save: true, title: 'Export rows', name, extensions: [format, 'gz'] });
      if (!path) return null;
      const rows = await asRun(pluginId, pluginName, handle, `Exporting to ${path.split(/[\\/]/).pop()}`, () =>
        invoke<number>('db_export', { owner: pluginId, handle, sql: String(options.sql ?? ''), params: Array.isArray(options.params) ? options.params : undefined, format, path, table: text(options.table, 255) }),
      );
      return { path, rows };
    }
    case 'dbDump': {
      const name = `${safeName(String(options.name ?? 'database'))}-${stamp()}.sql.gz`;
      const path = await invoke<string | null>('db_pick_file', { save: true, title: 'Back up the database', name, extensions: ['gz', 'sql'] });
      if (!path) return null;
      const tables = Array.isArray(options.tables) ? options.tables.map(String) : undefined;
      const summary = await asRun(pluginId, pluginName, handle, `Backing up to ${path.split(/[\\/]/).pop()}`, () =>
        invoke<Record<string, unknown>>('db_dump', { owner: pluginId, handle, path, tables, data: options.data !== false }),
      );
      return { path, ...summary };
    }
    case 'dbImport': {
      const path = await invoke<string | null>('db_pick_file', { save: false, title: 'Choose a .sql file to run', extensions: ['sql', 'gz'] });
      if (!path) return null;
      const from = openedFrom.get(handle);
      const file = path.split(/[\\/]/).pop();
      const ok = await useModalStore
        .getState()
        .confirm(
          'Run this file on the database?',
          `${file} will run on ${from?.name ?? 'the database'}: it can change or remove data.${from?.production ? ' This server is marked as production.' : ''}`,
          { confirmLabel: 'Run it', danger: true },
        );
      if (!ok) return null;
      const summary = await asRun(pluginId, pluginName, handle, `Importing ${file}`, () =>
        invoke<Record<string, unknown>>('db_import', { owner: pluginId, handle, path, keepGoing: options.keepGoing === true }),
      );
      return { path, ...summary };
    }
    case 'dbSnapshot': {
      const r = await asRun(pluginId, pluginName, handle, `Backing up ${text(options.name, 80) ?? 'the database'} first`, () =>
        invoke('db_snapshot', { owner: pluginId, handle, name: String(options.name ?? 'database'), label: text(options.label, 80), tables: Array.isArray(options.tables) ? options.tables.map(String) : undefined }),
      );
      return r;
    }
    case 'dbSnapshots':
      return invoke('db_snapshots', { owner: pluginId, name: String(args[0] ?? 'database') });
    case 'dbRestore': {
      const from = openedFrom.get(handle);
      const ok = await useModalStore
        .getState()
        .confirm('Restore this backup?', `${String(options.file ?? '')} will run on ${from?.name ?? 'the database'}: its tables are made again as they were then, and what changed since is lost.${from?.production ? ' This server is marked as production.' : ''}`, { confirmLabel: 'Restore', danger: true });
      if (!ok) return null;
      return asRun(pluginId, pluginName, handle, 'Restoring a backup', () => invoke('db_restore_snapshot', { owner: pluginId, handle, name: String(options.name ?? 'database'), file: String(options.file ?? '') }));
    }
    case 'dbCopy': {
      const to = String(args[1] ?? '');
      const o = (args[2] && typeof args[2] === 'object' ? args[2] : {}) as Record<string, unknown>;
      const a = openedFrom.get(handle);
      const b = openedFrom.get(to);
      const tables = Array.isArray(o.tables) ? o.tables.map(String) : undefined;
      const ok = await useModalStore
        .getState()
        .confirm(
          'Copy into the other database?',
          `${tables ? `${tables.length} table${tables.length === 1 ? '' : 's'}` : 'Every table'} of ${a?.name ?? 'the first database'} will be copied into ${b?.name ?? 'the other database'}, replacing tables there with the same names.${b?.production ? ' That one is on a production server.' : ''}`,
          { confirmLabel: 'Copy', danger: true },
        );
      if (!ok) return null;
      return asRun(pluginId, pluginName, to, `Copying into ${b?.name ?? 'the database'}`, () => invoke('db_copy', { owner: pluginId, from: handle, to, tables, data: o.data !== false }));
    }
    case 'dbReadTable': {
      const picked = await invoke<[string, string] | null>('db_pick_text_file', { title: 'Choose a CSV file to import', extensions: ['csv', 'tsv', 'txt'] });
      if (!picked) return null;
      const [name, body] = picked;
      return { name, ...parseDelimited(body) };
    }
    case 'dbFindConfigs':
      return findConfigs(pluginId, pluginName, String(args[0] ?? ''));
    case 'dbSaveBack':
      return invoke('db_save_back', { owner: pluginId, handle });
    default:
      throw new Error(`Unknown database call ${method}`);
  }
}

/**
 * A workflow step changing a database without asking (the workflow is the
 * consent): run a .sql / .sql.gz file into it, or copy another database into it.
 * The database changed is backed up into FilePilot's backups first; a
 * production one only when the workflow may change production servers.
 */
export async function stepDatabaseChange(
  pluginId: string,
  kind: 'import' | 'copy',
  handle: string,
  arg: string,
  options: Record<string, unknown>,
  allowProduction: boolean,
): Promise<Record<string, unknown>> {
  const target = kind === 'copy' ? arg : handle;
  const into = openedFrom.get(target);
  if (!into || into.pluginId !== pluginId) throw new Error('That database is not open');
  if (kind === 'copy' && (!openedFrom.get(handle) || openedFrom.get(handle)!.pluginId !== pluginId)) throw new Error('The database to copy from is not open');
  if (into.production && !allowProduction) throw new Error(`${into.name} is on a production server: this workflow may not change production servers (turn that on in its settings)`);
  const name = text(options.backupName, 120) ?? into.name;
  const snapshot = await invoke<Record<string, unknown>>('db_snapshot', { owner: pluginId, handle: target, name, label: kind === 'import' ? 'before a workflow import' : 'before a workflow copy' });
  const tables = Array.isArray(options.tables) ? options.tables.map(String) : undefined;
  const summary =
    kind === 'import'
      ? await invoke<Record<string, unknown>>('db_import', { owner: pluginId, handle, path: arg, keepGoing: options.keepGoing === true })
      : await invoke<Record<string, unknown>>('db_copy', { owner: pluginId, from: handle, to: arg, tables, data: options.data !== false });
  return { ...summary, backup: snapshot };
}

/**
 * A dump or export into a folder a workflow step or command was given (no
 * dialog): `to` is the file's full path on this computer, checked by the caller.
 */
export async function writeDatabaseFile(pluginId: string, kind: 'dump' | 'export', handle: string, to: string, options: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (kind === 'dump') {
    const tables = Array.isArray(options.tables) ? options.tables.map(String) : undefined;
    const summary = await invoke<Record<string, unknown>>('db_dump', { owner: pluginId, handle, path: to, tables, data: options.data !== false });
    return { path: to, ...summary };
  }
  const format = ['csv', 'json', 'sql'].includes(String(options.format)) ? String(options.format) : 'csv';
  const rows = await invoke<number>('db_export', { owner: pluginId, handle, sql: String(options.sql ?? ''), params: Array.isArray(options.params) ? options.params : undefined, format, path: to, table: text(options.table, 255) });
  return { path: to, rows };
}

/** The command that finds sites' database settings on a server and prints each (64 KB at most). */
export const FIND_CONFIGS =
  "find \"$HOME\" -maxdepth 6 -type f \\( -name wp-config.php -o -name .env -o -name configuration.php \\) -not -path '*/node_modules/*' -not -path '*/vendor/*' -not -path '*/.git/*' -not -path '*/cache/*' 2>/dev/null | head -n 40 | while IFS= read -r f; do printf '\\n@@FILEPILOT@@%s\\n' \"$f\"; head -c 65536 -- \"$f\"; done";

/** The files FIND_CONFIGS printed: [{ path, text }]. */
export function parseConfigs(out: string): { path: string; text: string }[] {
  const parts = String(out).split('\n@@FILEPILOT@@').slice(1);
  return parts.map((p) => {
    const nl = p.indexOf('\n');
    return nl < 0 ? { path: p.trim(), text: '' } : { path: p.slice(0, nl).trim(), text: p.slice(nl + 1) };
  });
}

/**
 * Sites' database settings (wp-config.php, .env, configuration.php) on a
 * server the person allowed for databases: what the plugin needs to offer
 * those databases too.
 */
export async function findConfigs(pluginId: string, pluginName: string, profileId: string) {
  const profile = await viaConsent(pluginId, pluginName, profileId, 'its sites’ database settings');
  const conn = await resolveConnection(profile.id);
  const creds = useConnectionStore.getState().sshCredentials(conn);
  if (!creds) throw new Error(`${profile.name} is not an SSH connection`);
  return parseConfigs(await api.executeSshCommand(creds, FIND_CONFIGS));
}

/**
 * A CSV or tab-separated text as rows: quotes, "" inside them, line ends
 * inside quotes, and the separator Excel used (comma, semicolon, tab).
 */
export function parseDelimited(text: string, maxRows = 200_000): { columns: string[]; rows: string[][] } {
  const firstLine = text.slice(0, text.search(/\r?\n/) >= 0 ? text.search(/\r?\n/) : text.length);
  const sep = ['\t', ';', ',', '|'].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const columns = (rows.shift() ?? []).map((c) => c.trim());
  return { columns, rows: rows.slice(0, maxRows) };
}

/** A plugin turned off or removed: its databases close. */
export async function closeDatabasesOf(pluginId: string) {
  for (const [h, o] of openedFrom) if (o.pluginId === pluginId) openedFrom.delete(h);
  await invoke('db_close_owner', { owner: pluginId }).catch(() => {});
}
