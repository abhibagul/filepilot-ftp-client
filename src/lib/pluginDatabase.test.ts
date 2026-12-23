import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings: Record<string, string> = {};
const invoked: Array<{ cmd: string; args: any }> = [];
vi.mock('./tauri-api', () => ({
  getSetting: vi.fn(async (k: string) => settings[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => {
    settings[k] = v;
  }),
  localCopy: vi.fn(async (_c: string, p: string) => `C:\\Temp\\copies\\${p.split('/').pop()}`),
  executeSshCommand: vi.fn(async () => "\n@@FILEPILOT@@/home/u/public_html/wp-config.php\n<?php define('DB_NAME','shop');\n@@FILEPILOT@@/home/u/app/.env\nDB_DATABASE=app\n"),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    invoked.push({ cmd, args });
    if (cmd === 'db_connect') return { handle: args.spec.host === 'staging.test' ? 'db-2' : 'db-1', engine: args.spec.engine === 'mariadb' ? 'mysql' : args.spec.engine, server: 'MySQL 8.0', version: '8.0', database: args.spec.database ?? null, tunnel: !!args.ssh };
    if (cmd === 'get_plugin_secret') return args.key === 'pw-1' ? 's3cret' : null;
    if (cmd === 'db_pick_file') return args.save ? 'C:\\Users\\me\\Downloads\\out.csv' : 'C:\\data\\app.sqlite';
    if (cmd === 'db_export') return 7;
    if (cmd === 'db_dump') return { tables: 2, rows: 9, views: 0, notes: [] };
    if (cmd === 'db_snapshot') return { file: 'x.sql.gz', path: 'C:/fp/x.sql.gz', size: 9, made: 1, label: args.label };
    if (cmd === 'db_import' || cmd === 'db_copy') return { statements: 4, failed: 0, errors: [] };
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('./macroSandbox', () => ({ resolveConnection: vi.fn(async (id: string) => (id === 'p1' ? 'c1' : 'c2')) }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { handleDatabaseCall, openDatabase, rememberedFiles, parseConfigs, stepDatabaseChange } from './pluginDatabase';
import * as api from './tauri-api';
import { connectBridge, handleContextCall, runPluginCommandOutcome, runInFolder } from './pluginBridge';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { takeTerminalRuns } from './terminalHere';

const ID = 'com.example.db';
const call = (method: string, ...args: unknown[]) => handleDatabaseCall(ID, 'Databases', ['database'], method, args);

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  invoked.length = 0;
  useConnectionStore.setState({
    profiles: [
      { id: 'p1', name: 'Live', host: 'shop.example.com', protocol: 'sftp', options: { ui_production: 'true' }, tags: [], folder: '/' },
      { id: 'p2', name: 'Files', host: 'ftp.example.com', protocol: 'ftp', options: {}, tags: [], folder: '/' },
    ] as never,
    sessions: {
      c1: { info: { connection_id: 'c1', host: 'shop.example.com', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'shop.example.com', port: 22, username: 'deploy', password: 'kc:1', options: {} } },
    } as never,
  });
});

describe('workflow steps changing a database', () => {
  it('back the database up first, then import or copy, without asking; production only when the workflow may', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    // Opened through Live (a production server), and a staging database directly.
    const live = await openDatabase(ID, 'Databases', { engine: 'mysql', via: 'p1', host: '127.0.0.1', database: 'shop' });
    const staging = await openDatabase(ID, 'Databases', { engine: 'mysql', host: 'staging.test', database: 'shop_staging' });
    confirm.mockClear();
    invoked.length = 0;
    const r = await stepDatabaseChange(ID, 'copy', live.handle, staging.handle, { backupName: 'shop_staging' }, false);
    expect(invoked.map((x) => x.cmd)).toEqual(['db_snapshot', 'db_copy']);
    expect(invoked[0].args).toMatchObject({ handle: 'db-2', name: 'shop_staging', label: 'before a workflow copy' });
    expect(invoked[1].args).toMatchObject({ from: 'db-1', to: 'db-2', data: true });
    expect(r).toMatchObject({ statements: 4, backup: { label: 'before a workflow copy' } });
    expect(confirm).not.toHaveBeenCalled();
    // Into production: refused unless the workflow may change production servers.
    invoked.length = 0;
    await expect(stepDatabaseChange(ID, 'import', live.handle, 'C:/backups/x.sql.gz', {}, false)).rejects.toThrow(/production server: this workflow may not change production/);
    expect(invoked).toEqual([]);
    await stepDatabaseChange(ID, 'import', live.handle, 'C:/backups/x.sql.gz', {}, true);
    expect(invoked.map((x) => x.cmd)).toEqual(['db_snapshot', 'db_import']);
    expect(invoked[1].args).toMatchObject({ handle: 'db-1', path: 'C:/backups/x.sql.gz', keepGoing: false });
    // Another plugin's databases are not this one's.
    await expect(stepDatabaseChange('com.other', 'import', live.handle, 'C:/x.sql', {}, true)).rejects.toThrow(/not open/);
    confirm.mockRestore();
  });
});

describe('opening databases', () => {
  it('needs the permission', async () => {
    await expect(handleDatabaseCall(ID, 'Databases', [], 'dbServers', [])).rejects.toThrow(/needs "database"/);
  });

  it('lists SSH connections by name only', async () => {
    const list = (await call('dbServers')) as any[];
    expect(list.map((s) => s.id)).toEqual(['p1']);
    expect(JSON.stringify(list)).not.toContain('shop.example.com');
  });

  it('reaches a database through a server only once the person allows it, with the password from the keychain', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false);
    await expect(openDatabase(ID, 'Databases', { engine: 'mysql', via: 'p1', host: '127.0.0.1', user: 'shop', secret: '1' })).rejects.toThrow(/did not allow/);
    expect(invoked.some((x) => x.cmd === 'db_connect')).toBe(false);
    confirm.mockResolvedValueOnce(true);
    const info = await openDatabase(ID, 'Databases', { engine: 'mysql', via: 'p1', host: '127.0.0.1', user: 'shop', secret: 'pw-1', database: 'shop' });
    expect(confirm.mock.calls[1][1]).toContain('Live');
    expect(confirm.mock.calls[1][1]).toContain('production');
    const c = invoked.find((x) => x.cmd === 'db_connect')!;
    expect(c.args.owner).toBe(ID);
    expect(c.args.spec.password).toBe('s3cret');
    expect(c.args.ssh).toMatchObject({ host: 'shop.example.com', username: 'deploy' });
    expect(info).toMatchObject({ handle: 'db-1', production: true, tunnel: true, name: 'shop on Live' });
    // Asked once: the next time it just opens.
    await openDatabase(ID, 'Databases', { engine: 'mysql', via: 'p1', host: '127.0.0.1' });
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });

  it('refuses a connection without SSH, and a direct one without a host', async () => {
    await expect(openDatabase(ID, 'Databases', { engine: 'mysql', via: 'p2' })).rejects.toThrow(/not an SSH/);
    await expect(openDatabase(ID, 'Databases', { engine: 'mysql' })).rejects.toThrow(/Give the database server/);
    await expect(openDatabase(ID, 'Databases', { engine: 'oracle', host: 'x' })).rejects.toThrow(/mysql, mariadb, postgres or sqlite/);
  });

  it('opens SQLite files only once the person chose them', async () => {
    await expect(openDatabase(ID, 'Databases', { engine: 'sqlite', file: 'C:\\data\\app.sqlite' })).rejects.toThrow(/files you chose/);
    const picked = await call('dbPickFile');
    expect(picked).toEqual({ connection: null, path: 'C:\\data\\app.sqlite' });
    await openDatabase(ID, 'Databases', { engine: 'sqlite', file: 'C:\\data\\app.sqlite' });
    expect(invoked.find((x) => x.cmd === 'db_connect')!.args.spec.file).toBe('C:\\data\\app.sqlite');
    // Another plugin's choices are not this one's.
    expect(await rememberedFiles('com.other')).toEqual([]);
  });

  it('exports and backs up only to files the person picks', async () => {
    const r = await call('dbExport', 'db-1', { sql: 'SELECT * FROM t WHERE a = ?', params: ['x'], format: 'csv', name: 't' });
    expect(r).toEqual({ path: 'C:\\Users\\me\\Downloads\\out.csv', rows: 7 });
    const e = invoked.find((x) => x.cmd === 'db_export')!;
    expect(e.args).toMatchObject({ owner: ID, handle: 'db-1', params: ['x'], format: 'csv', path: 'C:\\Users\\me\\Downloads\\out.csv' });
    expect(invoked.find((x) => x.cmd === 'db_pick_file')!.args.save).toBe(true);
  });
});

describe('sites’ database settings on a server', () => {
  it('are read only on a server the person allowed, and only those files', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false);
    await expect(call('dbFindConfigs', 'p1')).rejects.toThrow(/did not allow/);
    expect(api.executeSshCommand).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    const found = await call('dbFindConfigs', 'p1');
    expect(found).toEqual([
      { path: '/home/u/public_html/wp-config.php', text: "<?php define('DB_NAME','shop');" },
      { path: '/home/u/app/.env', text: 'DB_DATABASE=app\n' },
    ]);
    const cmd = (api.executeSshCommand as any).mock.calls[0][1] as string;
    expect(cmd).toContain('-name wp-config.php -o -name .env -o -name configuration.php');
    expect(cmd).toContain('head -c 65536');
    await expect(call('dbFindConfigs', 'p2')).rejects.toThrow(/not an SSH/);
    confirm.mockRestore();
  });

  it('are split by their marker, paths with spaces kept', () => {
    expect(parseConfigs('\n@@FILEPILOT@@/home/u/My Site/.env\nA=1\n')).toEqual([{ path: '/home/u/My Site/.env', text: 'A=1\n' }]);
    expect(parseConfigs('')).toEqual([]);
  });
});

describe('a command with a database, a terminal and a folder', () => {
  const manifest = {
    id: 'com.example.dbtool',
    name: 'DB tool',
    permissions: ['database', 'files:read', 'files:write', 'ssh'],
    contributes: { commands: [{ id: 'go', title: 'Go' }] },
  };
  let result: any;
  const request = vi.fn(async (_m: string, p: any) => {
    const c = (method: string, args: unknown[]) => handleContextCall(manifest.id, [p.invocation, method, args]);
    result = {};
    // The SQLite file it was run on opens without being chosen first.
    result.opened = await c('openDatabase', [{ engine: 'sqlite', file: '/srv/app/data.db' }]);
    result.dumpOutside = await c('dumpDatabase', ['db-1', { to: 'C:/elsewhere/x.sql.gz' }]).catch((e: Error) => e.message);
    await c('terminal', ['docker exec -it web sh', { title: 'web' }]);
    result.twoLines = await c('terminal', ['ls\nrm -rf /']).catch((e: Error) => e.message);
    await c('openFolder', ['/srv/app']);
    result.relative = await c('openFolder', ['srv']).catch((e: Error) => e.message);
    return { message: 'ok' };
  });

  beforeEach(() => {
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request, terminate() {} } as never, manifest }), () => {});
  });

  it('checks each of them', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    const nav = vi.spyOn(useFileSystemStore.getState(), 'navigateRemote').mockResolvedValue();
    await runPluginCommandOutcome(manifest.id, 'go', [{ name: 'data.db', path: '/srv/app/data.db', isDir: false }], 'c1');
    // A copy of the server's file, remembered as the person's choice.
    const conn = invoked.find((x) => x.cmd === 'db_connect')!;
    expect(conn.args.spec).toMatchObject({ engine: 'sqlite', file: 'C:\\Temp\\copies\\data.db', remoteConnection: 'c1', remotePath: '/srv/app/data.db' });
    expect(await rememberedFiles(manifest.id)).toEqual([{ connection: 'p1', path: '/srv/app/data.db' }]);
    expect(result.dumpOutside).toMatch(/only save into a folder on this computer it was given/);
    const runs = takeTerminalRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ title: 'web', command: 'docker exec -it web sh', credentials: { host: 'shop.example.com', username: 'deploy' } });
    expect(result.twoLines).toMatch(/one command line/);
    expect(nav).toHaveBeenCalledWith('c1', '/srv/app');
    expect(result.relative).toMatch(/full path/);
    nav.mockRestore();
    confirm.mockRestore();
  });

  it('a panel that follows a server gets its name and runs there', async () => {
    let seen: any;
    await runInFolder(manifest.id, null, async (_inv, _folder, connection) => (seen = connection), 'c1');
    expect(seen).toEqual({ id: 'p1', name: 'Live', production: true });
    await runInFolder(manifest.id, null, async (_inv, _folder, connection) => (seen = connection), null);
    expect(seen).toBeNull();
  });
});
