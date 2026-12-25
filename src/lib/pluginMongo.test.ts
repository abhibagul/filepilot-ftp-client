import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings: Record<string, string> = {};
const invoked: Array<{ cmd: string; args: any }> = [];
vi.mock('./tauri-api', () => ({
  getSetting: vi.fn(async (k: string) => settings[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => {
    settings[k] = v;
  }),
  executeSshCommand: vi.fn(async () => '\n@@FILEPILOT@@/var/www/shop/.env\nMONGODB_URI=mongodb://app:pw@127.0.0.1:27017/shop\n'),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    invoked.push({ cmd, args });
    if (cmd === 'mongo_connect')
      return { handle: args.ssh ? 'mongo-2' : 'mongo-1', server: 'MongoDB 8.0.4', version: '8.0.4', topology: 'standalone', database: null, atlas: false, tunnel: !!args.ssh, readOnly: !!args.spec.readOnly };
    if (cmd === 'get_plugin_secret') return args.key === 'atlas-pw' ? 's3cret' : null;
    if (cmd === 'db_pick_file') return args.save ? 'C:\\Users\\me\\Downloads\\shop.mongo.gz' : 'C:\\Users\\me\\orders.json';
    if (cmd === 'mongo_export') return 48;
    if (cmd === 'mongo_import') return { documents: 48, failed: 0, errors: [] };
    if (cmd === 'mongo_backup' || cmd === 'mongo_restore' || cmd === 'mongo_copy') return { collections: 3, views: 1, documents: 249, indexes: 4, notes: [] };
    if (cmd === 'mongo_snapshot') return { file: 'x.mongo.gz', path: 'C:/fp/x.mongo.gz', size: 9, made: 1, label: args.label };
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('./macroSandbox', () => ({ resolveConnection: vi.fn(async (id: string) => (id === 'p1' ? 'c1' : 'c2')) }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { handleMongoCall, hostOf, openMongo, stepMongo, closeMongoOf } from './pluginMongo';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

const ID = 'com.filepilot.mongodb';
const call = (method: string, ...args: unknown[]) => handleMongoCall(ID, 'MongoDB explorer', ['database', 'files:read', 'files:write'], method, args);
const last = (cmd: string) => [...invoked].reverse().find((i) => i.cmd === cmd)?.args;

beforeEach(async () => {
  for (const k of Object.keys(settings)) delete settings[k];
  invoked.length = 0;
  await closeMongoOf(ID);
  useConnectionStore.setState({
    profiles: [
      { id: 'p1', name: 'prod-web', host: 'shop.example.com', protocol: 'sftp', options: { ui_production: 'true' }, tags: [], folder: '/' },
      { id: 'p2', name: 'Files', host: 'ftp.example.com', protocol: 'ftp', options: {}, tags: [], folder: '/' },
    ] as never,
    sessions: {
      c1: { info: { connection_id: 'c1', host: 'shop.example.com', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'shop.example.com', port: 22, username: 'deploy', password: 'kc:1', options: {} } },
    } as never,
  });
});

describe('opening MongoDB', () => {
  it('a connection string with its password from the plugin’s secrets, named by its host (no user or password)', async () => {
    expect(hostOf('mongodb+srv://shop:p%40ss@cluster0.x1y2z.mongodb.net/shop?retryWrites=true')).toBe('cluster0.x1y2z.mongodb.net');
    expect(hostOf('mongodb://a,b:27018/x')).toBe('a');
    const info = await openMongo(ID, 'MongoDB explorer', { uri: 'mongodb+srv://shop@cluster0.x1y2z.mongodb.net/', secret: 'atlas-pw', readOnly: true });
    expect(last('mongo_connect')).toMatchObject({ owner: ID, spec: { uri: 'mongodb+srv://shop@cluster0.x1y2z.mongodb.net/', password: 's3cret', readOnly: true }, ssh: null });
    expect(info).toMatchObject({ name: 'cluster0.x1y2z.mongodb.net', production: false, readOnly: true });
    await expect(openMongo(ID, 'MongoDB explorer', { uri: 'https://example.com' })).rejects.toThrow(/mongodb:\/\//);
    await expect(openMongo(ID, 'MongoDB explorer', {})).rejects.toThrow(/connection string/);
  });

  it('through a saved SSH connection only once the person allowed it; production from the server, never lowered by the plugin', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false);
    await expect(openMongo(ID, 'MongoDB explorer', { host: '127.0.0.1', via: 'p1' })).rejects.toThrow(/did not allow/);
    confirm.mockResolvedValueOnce(true);
    const info = await openMongo(ID, 'MongoDB explorer', { host: '127.0.0.1', via: 'p1', production: false });
    expect(confirm.mock.calls[1][1]).toContain('MongoDB at 127.0.0.1:27017');
    expect(info).toMatchObject({ name: 'MongoDB on prod-web', production: true, tunnel: true });
    expect(last('mongo_connect').ssh).toBeTruthy();
    // Asked once.
    await openMongo(ID, 'MongoDB explorer', { host: '127.0.0.1', via: 'p1' });
    expect(confirm).toHaveBeenCalledTimes(2);
    // Atlas never through SSH; an FTP connection is no way there.
    await expect(openMongo(ID, 'MongoDB explorer', { uri: 'mongodb+srv://u@c.mongodb.net', via: 'p1' })).rejects.toThrow(/directly/);
    await expect(openMongo(ID, 'MongoDB explorer', { host: '127.0.0.1', via: 'p2' })).rejects.toThrow(/not an SSH/);
    confirm.mockRestore();
  });

  it('needs the database permission', async () => {
    await expect(handleMongoCall(ID, 'X', ['network'], 'mongoOpen', [{ host: 'h' }])).rejects.toThrow(/needs "database"/);
  });
});

describe('MongoDB calls', () => {
  it('reads and writes go to the backend as the plugin’s, with their arguments', async () => {
    const info = await openMongo(ID, 'MongoDB explorer', { host: 'db.example' });
    await call('mongoFind', info.handle, 'shop', 'orders', { status: 'paid' }, { limit: 20, sort: { createdAt: -1 } });
    expect(last('mongo_find')).toEqual({ owner: ID, handle: 'mongo-1', db: 'shop', collection: 'orders', filter: { status: 'paid' }, options: { limit: 20, sort: { createdAt: -1 } } });
    await call('mongoCount', info.handle, 'shop', 'orders', null, { estimate: true });
    expect(last('mongo_count')).toMatchObject({ estimate: true, filter: null });
    await call('mongoAggregate', info.handle, 'shop', null, [{ $currentOp: {} }], { limit: 5 });
    expect(last('mongo_aggregate')).toMatchObject({ collection: null, pipeline: [{ $currentOp: {} }], options: { limit: 5 } });
    await call('mongoWrite', info.handle, 'shop', 'orders', 'updateOne', { filter: { _id: 1 }, update: { $set: { a: 1 } } });
    expect(last('mongo_write')).toMatchObject({ op: 'updateOne', args: { filter: { _id: 1 }, update: { $set: { a: 1 } } } });
  });

  it('exports, imports, backups, restores and copies: files the person picks, changes asked first', async () => {
    const a = await openMongo(ID, 'MongoDB explorer', { host: 'db.example' });
    const exported = await call('mongoExport', a.handle, 'shop', 'orders', { format: 'csv', filter: { status: 'pending' } });
    expect(last('db_pick_file')).toMatchObject({ save: true, name: 'orders.csv' });
    expect(exported).toEqual({ path: 'C:\\Users\\me\\Downloads\\shop.mongo.gz', documents: 48 });
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false);
    expect(await call('mongoImport', a.handle, 'shop', 'orders', { dropFirst: true })).toBeNull();
    expect(confirm.mock.calls[0][1]).toContain('after every document there is removed');
    expect(invoked.some((i) => i.cmd === 'mongo_import')).toBe(false);
    confirm.mockResolvedValueOnce(true);
    expect(await call('mongoImport', a.handle, 'shop', 'orders', { mode: 'upsert' })).toMatchObject({ documents: 48 });
    expect(last('mongo_import').options).toEqual({ format: undefined, mode: 'upsert', dropFirst: false });
    await call('mongoBackup', a.handle, 'shop', { collections: ['orders'] });
    expect(last('db_pick_file').name).toMatch(/^shop-\d{4}-\d\d-\d\d-\d\d-\d\d\.mongo\.gz$/);
    expect(last('mongo_backup')).toMatchObject({ db: 'shop', collections: ['orders'] });
    confirm.mockResolvedValueOnce(true);
    await call('mongoRestore', a.handle, 'shop');
    expect(confirm.mock.calls[2][0]).toBe('Restore this backup?');
    const b = await openMongo(ID, 'MongoDB explorer', { uri: 'mongodb://staging.example/' });
    await expect(call('mongoCopy', a.handle, 'nope', { fromDb: 'shop' })).rejects.toThrow(/Open both/);
    confirm.mockResolvedValueOnce(true);
    await call('mongoCopy', a.handle, b.handle, { fromDb: 'shop', toDb: 'shop_staging' });
    expect(last('mongo_copy')).toMatchObject({ from: a.handle, to: b.handle, fromDb: 'shop', toDb: 'shop_staging' });
    // A snapshot before a change: no question.
    const before = confirm.mock.calls.length;
    await call('mongoSnapshot', a.handle, { db: 'shop', collections: ['orders'], filter: { _id: 1 }, label: 'before an edit' });
    expect(confirm.mock.calls.length).toBe(before);
    expect(last('mongo_snapshot')).toMatchObject({ db: 'shop', collections: ['orders'], filter: { _id: 1 }, label: 'before an edit' });
    confirm.mockRestore();
  });
});

describe('workflow steps', () => {
  it('back up first, without asking; a production connection only when the workflow may change production', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    const live = await openMongo(ID, 'MongoDB explorer', { host: '127.0.0.1', via: 'p1' });
    const staging = await openMongo(ID, 'MongoDB explorer', { host: 'staging.example' });
    const asked = confirm.mock.calls.length;
    await expect(stepMongo(ID, 'restore', live.handle, { db: 'shop', from: 'C:\\b\\shop.mongo.gz' }, false)).rejects.toThrow(/production/);
    invoked.length = 0;
    await stepMongo(ID, 'restore', live.handle, { db: 'shop', from: 'C:\\b\\shop.mongo.gz' }, true);
    expect(invoked.map((i) => i.cmd)).toEqual(['mongo_snapshot', 'mongo_restore']);
    invoked.length = 0;
    const r = await stepMongo(ID, 'copy', live.handle, { db: 'shop', to: staging.handle, toDb: 'shop_staging' }, false);
    expect(invoked.map((i) => i.cmd)).toEqual(['mongo_snapshot', 'mongo_copy']);
    expect(invoked[0].args).toMatchObject({ handle: staging.handle, db: 'shop_staging' });
    expect(r.backup).toBeTruthy();
    // Backups and exports into the step's file: no snapshot, no question.
    invoked.length = 0;
    await stepMongo(ID, 'backup', live.handle, { db: 'shop', to: 'C:\\b\\shop.mongo.gz' }, false);
    expect(invoked.map((i) => i.cmd)).toEqual(['mongo_backup']);
    expect(confirm.mock.calls.length).toBe(asked);
    await expect(stepMongo('other.plugin', 'backup', live.handle, { db: 'shop', to: 'x' }, true)).rejects.toThrow(/not open/);
    confirm.mockRestore();
  });
});
