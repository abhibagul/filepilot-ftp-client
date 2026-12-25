/**
 * Plugin calls for MongoDB ("database" permission). Every call is checked
 * here; the backend (commands/mongo) connects with the official driver,
 * reads and changes documents, and writes and reads the files of exports,
 * imports, backups and restores (always files the person picked: a plugin
 * never names a path on this computer outside a workflow step's folder).
 *
 * - Through a saved SSH connection only after the person allowed that
 *   connection for the plugin (asked once, as for SQL databases).
 * - Passwords from the plugin's secrets (secret: its name) are read here, not by the plugin.
 * - A deployment a plugin opened is that plugin's (the backend checks).
 */
import { invoke } from '@tauri-apps/api/core';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction } from './connectionMeta';
import { resolveConnection } from './macroSandbox';
import { asRun, findConfigs, safeName, sshServers, stamp, viaConsent } from './pluginDatabase';

const text = (v: unknown, max = 500) => (v === undefined || v === null ? undefined : String(v).slice(0, max));
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const fileName = (p: string) => p.split(/[\\/]/).pop() || p;

export interface MongoInfo {
  handle: string;
  server: string;
  version: string;
  topology: string;
  database: string | null;
  atlas: boolean;
  tunnel: boolean;
  readOnly: boolean;
}

/** What each open connection came from (for messages and the production flag). */
const opened = new Map<string, { pluginId: string; production: boolean; name: string; readOnly: boolean }>();

/** "cluster0.x1y2z.mongodb.net" from a connection string (no user or password). */
export function hostOf(uri: string): string {
  const rest = uri.replace(/^mongodb(\+srv)?:\/\//i, '');
  const hosts = rest.slice(rest.lastIndexOf('@', rest.indexOf('/') >= 0 ? rest.indexOf('/') : rest.length) + 1).split(/[/?]/)[0];
  return hosts.split(',')[0] || 'MongoDB';
}

/** Open a deployment: a connection string, or a host; directly or through a saved SSH connection (via). */
export async function openMongo(pluginId: string, pluginName: string, raw: unknown): Promise<MongoInfo & { production: boolean; name: string }> {
  const o = obj(raw);
  const uri = text(o.uri, 4000)?.trim() || undefined;
  if (uri && !/^mongodb(\+srv)?:\/\//i.test(uri)) throw new Error('Give a mongodb:// or mongodb+srv:// address');
  let password = text(o.password, 1000);
  if (o.secret !== undefined && o.secret !== null) {
    password = (await invoke<string | null>('get_plugin_secret', { pluginId, key: String(o.secret) })) ?? '';
  }
  const port = Number(o.port) > 0 && Number(o.port) < 65536 ? Math.floor(Number(o.port)) : undefined;
  const spec = {
    uri,
    host: text(o.host, 255),
    port,
    user: text(o.user, 255),
    password,
    authSource: text(o.authSource, 255),
    tls: ['off', 'on', 'insecure'].includes(String(o.tls)) ? String(o.tls) : undefined,
    readOnly: o.readOnly === true,
  };
  let ssh: unknown = null;
  // The plugin may say a connection is production (to be more careful), never that one is not.
  let production = o.production === true;
  let name: string;
  if (typeof o.via === 'string' && o.via) {
    if (uri && /^mongodb\+srv:/i.test(uri)) throw new Error('A mongodb+srv:// address (Atlas) is reached directly, not through an SSH server');
    const target = uri ? hostOf(uri) : `${spec.host || '127.0.0.1'}:${port || 27017}`;
    const profile = await viaConsent(pluginId, pluginName, o.via, `MongoDB at ${target}`);
    production = production || isProduction(profile);
    const conn = await resolveConnection(profile.id);
    ssh = useConnectionStore.getState().sshCredentials(conn);
    if (!ssh) throw new Error(`${profile.name} is not an SSH connection`);
    name = `MongoDB on ${profile.name}`;
  } else {
    if (!uri && !spec.host) throw new Error('Give a connection string (uri) or a host, or a saved SSH connection to reach it through (via)');
    name = uri ? hostOf(uri) : `${spec.host}:${port || 27017}`;
  }
  const info = await invoke<MongoInfo>('mongo_connect', { owner: pluginId, spec, ssh });
  opened.set(info.handle, { pluginId, production, name, readOnly: info.readOnly });
  return { ...info, production, name };
}

const run = <T>(pluginId: string, pluginName: string, handle: string, title: string, work: () => Promise<T>) => asRun(pluginId, pluginName, handle, title, work, 'mongo_cancel');

const pick = (save: boolean, title: string, extensions: string[], name?: string) => invoke<string | null>('db_pick_file', { save, title, name, extensions });

export async function handleMongoCall(pluginId: string, pluginName: string, perms: string[], method: string, args: unknown[]): Promise<unknown> {
  if (!perms.includes('database')) throw new Error(`${pluginName} has no permission to open databases (it needs "database")`);
  const handle = String(args[0] ?? '');
  const db = String(args[1] ?? '');
  const owner = pluginId;
  const from = () => opened.get(handle);
  switch (method) {
    case 'mongoServers':
      return sshServers();
    case 'mongoFindConfigs':
      return findConfigs(pluginId, pluginName, String(args[0] ?? ''));
    case 'mongoOpen':
      return openMongo(pluginId, pluginName, args[0]);
    case 'mongoDatabases':
      return invoke('mongo_databases', { owner, handle });
    case 'mongoCollections':
      return invoke('mongo_collections', { owner, handle, db });
    case 'mongoFind':
      return invoke('mongo_find', { owner, handle, db, collection: String(args[2] ?? ''), filter: args[3] ?? null, options: obj(args[4]) });
    case 'mongoCount': {
      const o = obj(args[4]);
      return invoke('mongo_count', { owner, handle, db, collection: String(args[2] ?? ''), filter: args[3] ?? null, estimate: o.estimate === true, maxTimeMs: Number(o.maxTimeMS) > 0 ? Number(o.maxTimeMS) : undefined });
    }
    case 'mongoAggregate': {
      const o = obj(args[4]);
      return invoke('mongo_aggregate', {
        owner,
        handle,
        db,
        collection: args[2] ? String(args[2]) : null,
        pipeline: Array.isArray(args[3]) ? args[3] : [],
        options: { limit: Number(o.limit) > 0 ? Math.floor(Number(o.limit)) : undefined, maxTimeMs: Number(o.maxTimeMS) > 0 ? Number(o.maxTimeMS) : undefined },
      });
    }
    case 'mongoWrite':
      return invoke('mongo_write', { owner, handle, db, collection: String(args[2] ?? ''), op: String(args[3] ?? ''), args: obj(args[4]) });
    case 'mongoCommand':
      return invoke('mongo_command', { owner, handle, db, command: obj(args[2]) });
    case 'mongoCancel':
      return invoke('mongo_cancel', { owner, handle });
    case 'mongoClose':
      opened.delete(handle);
      return invoke('mongo_close', { owner, handle });
    case 'mongoExport': {
      const o = obj(args[3]);
      const collection = String(args[2] ?? '');
      const format = ['json', 'jsonl', 'csv'].includes(String(o.format)) ? String(o.format) : 'json';
      const path = await pick(true, 'Export documents', [format, 'gz'], `${safeName(String(o.name ?? collection))}.${format}`);
      if (!path) return null;
      const documents = await run(pluginId, pluginName, handle, `Exporting to ${fileName(path)}`, () =>
        invoke<number>('mongo_export', {
          owner,
          handle,
          db,
          collection,
          format,
          path,
          options: { filter: o.filter ?? null, sort: o.sort ?? null, projection: o.projection ?? null, pipeline: Array.isArray(o.pipeline) ? o.pipeline : null, fields: Array.isArray(o.fields) ? o.fields.map(String) : null },
        }),
      );
      return { path, documents };
    }
    case 'mongoImport': {
      const o = obj(args[3]);
      const collection = String(args[2] ?? '');
      const path = await pick(false, 'Choose a file to import', ['json', 'jsonl', 'ndjson', 'csv', 'tsv', 'gz']);
      if (!path) return null;
      const ok = await useModalStore
        .getState()
        .confirm(
          'Import into this collection?',
          `The documents of ${fileName(path)} will be added to ${db}.${collection} on ${from()?.name ?? 'the server'}${o.dropFirst === true ? ', after every document there is removed' : o.mode === 'upsert' ? ', replacing those with the same _id' : ''}.${from()?.production ? ' This connection is marked as production.' : ''}`,
          { confirmLabel: 'Import', danger: o.dropFirst === true || !!from()?.production },
        );
      if (!ok) return null;
      const summary = await run(pluginId, pluginName, handle, `Importing ${fileName(path)}`, () =>
        invoke<Record<string, unknown>>('mongo_import', { owner, handle, db, collection, path, options: { format: text(o.format, 10), mode: o.mode === 'upsert' ? 'upsert' : 'insert', dropFirst: o.dropFirst === true } }),
      );
      return { path, ...summary };
    }
    case 'mongoBackup': {
      const o = obj(args[2]);
      const path = await pick(true, 'Back up the database', ['gz'], `${safeName(String(o.name ?? db))}-${stamp()}.mongo.gz`);
      if (!path) return null;
      const collections = Array.isArray(o.collections) ? o.collections.map(String) : undefined;
      const summary = await run(pluginId, pluginName, handle, `Backing up to ${fileName(path)}`, () => invoke<Record<string, unknown>>('mongo_backup', { owner, handle, db, collections, path }));
      return { path, ...summary };
    }
    case 'mongoRestore': {
      const path = await pick(false, 'Choose a backup to restore', ['gz']);
      if (!path) return null;
      const ok = await useModalStore
        .getState()
        .confirm('Restore this backup?', `The collections in ${fileName(path)} will be made again in ${db} on ${from()?.name ?? 'the server'}, as they were then: what changed in them since is lost.${from()?.production ? ' This connection is marked as production.' : ''}`, { confirmLabel: 'Restore', danger: true });
      if (!ok) return null;
      const summary = await run(pluginId, pluginName, handle, `Restoring ${fileName(path)}`, () => invoke<Record<string, unknown>>('mongo_restore', { owner, handle, db, path }));
      return { path, ...summary };
    }
    case 'mongoCopy': {
      // copy(from, to, { fromDb, toDb, collections })
      const to = String(args[1] ?? '');
      const o = obj(args[2]);
      const a = opened.get(handle);
      const b = opened.get(to);
      if (!a || a.pluginId !== pluginId || !b || b.pluginId !== pluginId) throw new Error('Open both connections first');
      const fromDb = String(o.fromDb ?? '');
      const toDb = String(o.toDb ?? fromDb);
      if (!fromDb) throw new Error('Say which database to copy (fromDb)');
      const collections = Array.isArray(o.collections) ? o.collections.map(String) : undefined;
      const ok = await useModalStore
        .getState()
        .confirm(
          'Copy into the other database?',
          `${collections ? `${collections.length} collection${collections.length === 1 ? '' : 's'}` : 'Every collection'} of ${fromDb} on ${a.name} will be copied into ${toDb} on ${b.name}, replacing collections there with the same names.${b.production ? ' That one is marked as production.' : ''}`,
          { confirmLabel: 'Copy', danger: true },
        );
      if (!ok) return null;
      return run(pluginId, pluginName, to, `Copying into ${toDb}`, () => invoke('mongo_copy', { owner, from: handle, to, fromDb, toDb, collections }));
    }
    case 'mongoSnapshot': {
      const o = obj(args[1]);
      const name = text(o.name, 120) ?? from()?.name ?? 'mongodb';
      return run(pluginId, pluginName, handle, `Backing up ${name} first`, () =>
        invoke('mongo_snapshot', {
          owner,
          handle,
          name,
          db: String(o.db ?? ''),
          label: text(o.label, 80),
          collections: Array.isArray(o.collections) ? o.collections.map(String) : undefined,
          filter: o.filter ?? null,
        }),
      );
    }
    case 'mongoSnapshots':
      return invoke('mongo_snapshots', { owner, name: String(args[0] ?? 'mongodb') });
    case 'mongoRestoreSnapshot': {
      const o = obj(args[1]);
      const ok = await useModalStore
        .getState()
        .confirm('Put this backup back?', `${String(o.file ?? '')} will be restored into ${String(o.db ?? '')} on ${from()?.name ?? 'the server'}: what it holds is put back as it was then.${from()?.production ? ' This connection is marked as production.' : ''}`, { confirmLabel: 'Restore', danger: true });
      if (!ok) return null;
      return run(pluginId, pluginName, handle, 'Restoring a backup', () => invoke('mongo_restore_snapshot', { owner, handle, name: String(o.name ?? ''), db: String(o.db ?? ''), file: String(o.file ?? '') }));
    }
    default:
      throw new Error(`Unknown MongoDB call ${method}`);
  }
}

/**
 * A workflow step (the workflow is the consent, nothing is asked): back up or export into a file in a
 * folder the step was given (`to`, checked by the caller), restore or import a file it was given (`from`),
 * or copy into another connection. What is changed is backed up into FilePilot's backups first; a
 * production connection only when the workflow may change production servers.
 */
export async function stepMongo(
  pluginId: string,
  kind: 'backup' | 'export' | 'restore' | 'import' | 'copy',
  handle: string,
  options: Record<string, unknown>,
  allowProduction: boolean,
): Promise<Record<string, unknown>> {
  const owner = pluginId;
  const mine = (h: string) => {
    const o = opened.get(h);
    if (!o || o.pluginId !== pluginId) throw new Error('That MongoDB connection is not open');
    return o;
  };
  mine(handle);
  const db = String(options.db ?? '');
  if (!db) throw new Error('Say which database (db)');
  const collections = Array.isArray(options.collections) ? options.collections.map(String) : undefined;
  if (kind === 'backup') {
    const path = String(options.to ?? '');
    return { path, ...(await invoke<Record<string, unknown>>('mongo_backup', { owner, handle, db, collections, path })) };
  }
  if (kind === 'export') {
    const path = String(options.to ?? '');
    const format = ['json', 'jsonl', 'csv'].includes(String(options.format)) ? String(options.format) : 'json';
    const documents = await invoke<number>('mongo_export', {
      owner,
      handle,
      db,
      collection: String(options.collection ?? ''),
      format,
      path,
      options: { filter: options.filter ?? null, sort: options.sort ?? null, projection: options.projection ?? null, pipeline: Array.isArray(options.pipeline) ? options.pipeline : null },
    });
    return { path, documents };
  }
  const target = kind === 'copy' ? String(options.to ?? '') : handle;
  const into = mine(target);
  const toDb = kind === 'copy' ? String(options.toDb ?? db) : db;
  if (into.production && !allowProduction) throw new Error(`${into.name} is marked as production: this workflow may not change production servers (turn that on in its settings)`);
  const backup = await invoke('mongo_snapshot', { owner, handle: target, name: text(options.backupName, 120) ?? into.name, db: toDb, label: `before a workflow ${kind}`, collections: kind === 'import' ? [String(options.collection ?? '')] : collections });
  let summary: Record<string, unknown>;
  if (kind === 'restore') summary = await invoke('mongo_restore', { owner, handle, db, path: String(options.from ?? '') });
  else if (kind === 'import')
    summary = await invoke('mongo_import', { owner, handle, db, collection: String(options.collection ?? ''), path: String(options.from ?? ''), options: { mode: options.mode === 'upsert' ? 'upsert' : 'insert', dropFirst: options.dropFirst === true } });
  else summary = await invoke('mongo_copy', { owner, from: handle, to: target, fromDb: db, toDb, collections });
  return { ...summary, backup };
}

/** A plugin turned off or removed: its MongoDB connections close. */
export async function closeMongoOf(pluginId: string) {
  for (const [h, o] of opened) if (o.pluginId === pluginId) opened.delete(h);
  await invoke('mongo_close_owner', { owner: pluginId }).catch(() => {});
}
