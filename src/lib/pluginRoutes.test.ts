import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<[string, unknown]> = [];
const settings: Record<string, string> = {};
vi.mock('./tauri-api', () => ({
  setPluginRoute: vi.fn(async (id: string, route: unknown) => void calls.push(['route', { id, route }])),
  probeLocalSocks: vi.fn(async (port: number) => port === 9150),
  pluginDataFolder: vi.fn(async (id: string) => `C:/Users/me/AppData/Roaming/FilePilot/plugin-data/${id}`),
  programInfo: vi.fn(async (p: string) => (p.endsWith('tor.exe') ? { path: 'C:\\Tor\\tor.exe', name: 'tor', icon: null } : null)),
  startBackgroundProgram: vi.fn(async (key: string, program: string, args: unknown, options: unknown) => void calls.push(['start', { key, program, args, options }])),
  backgroundProgramStatus: vi.fn(async () => ({ running: true, code: null, lines: ['Bootstrapped 100% (done): Done'] })),
  stopBackgroundProgram: vi.fn(async (key: string) => {
    calls.push(['stop', key]);
    return true;
  }),
  getSetting: vi.fn(async (k: string) => settings[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => void (settings[k] = v)),
  listKnownHosts: vi.fn(async () => ({})),
  // A connection test through the route: the Shop server refuses Tor, the bucket answers.
  testConnection: vi.fn(async (request: { host: string; profile_id?: string }) => {
    calls.push(['test', request.profile_id]);
    if (request.host === 'shop.example.com') throw new Error('Through Tor (127.0.0.1:9150): shop.example.com refused the connection (it may block Tor addresses)');
  }),
}));
let listed: unknown[] = [{ owner: 'com.filepilot.tor', label: 'Tor', host: '127.0.0.1', port: 9150, all: false, profiles: ['p1'] }];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'list_routes' ? listed : null)),
}));

const TOR = 'com.filepilot.tor';
import { handleRouteCall, letGoOf } from './pluginRoutes';
import { routeFor, useRouteStore } from '../stores/routeStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

const call = (method: string, args: unknown[], perms = ['proxy', 'programs', 'network']) => handleRouteCall(TOR, 'Tor', perms, method, args);

beforeEach(() => {
  calls.length = 0;
  listed = [{ owner: TOR, label: 'Tor', host: '127.0.0.1', port: 9150, all: false, profiles: ['p1'] }];
  useConnectionStore.setState({ sessions: {}, lastFailures: {} });
  for (const k of Object.keys(settings)) delete settings[k];
  useConnectionStore.setState({
    profiles: [
      { id: 'p1', name: 'Shop', host: 'shop.example.com', protocol: 'sftp', options: {}, tags: [] },
      { id: 'p2', name: 'Bucket', host: 's3.example.com', protocol: 's3', options: {}, tags: [] },
    ] as never,
  });
});

describe('routes', () => {
  it('need the "proxy" permission', async () => {
    await expect(call('setRoute', [{ host: '127.0.0.1', port: 9150 }], ['network'])).rejects.toThrow(/needs "proxy"/);
    await expect(call('connections', [], [])).rejects.toThrow(/needs "proxy"/);
    await expect(call('probeProxy', [9150], [])).rejects.toThrow(/needs "proxy"/);
  });

  it('carry only saved connections that exist, and are kept by the backend', async () => {
    await call('setRoute', [{ label: 'Tor', host: '127.0.0.1', port: 9150, username: 'c-1', connections: ['p1', 'nope'] }]);
    expect(calls[0]).toEqual(['route', { id: TOR, route: { label: 'Tor', proxyType: 'socks5', host: '127.0.0.1', port: 9150, username: 'c-1', password: undefined, all: false, profiles: ['p1'], except: [] } }]);
    // The store reloaded what the backend keeps.
    expect(routeFor('p1')?.label).toBe('Tor');
    expect(routeFor('p2')).toBeNull();
    await call('setRoute', [null]);
    expect(calls[1]).toEqual(['route', { id: TOR, route: null }]);
  });

  it('show a plugin names of connections, never their addresses', async () => {
    const list = (await call('connections', [])) as unknown[];
    expect(list).toEqual([
      { id: 'p1', name: 'Shop', protocol: 'sftp', routable: true, open: false, failure: null },
      { id: 'p2', name: 'Bucket', protocol: 's3', routable: true, open: false, failure: null },
    ]);
    expect(JSON.stringify(list)).not.toContain('example.com');
  });

  it('all but some: those go directly, every other (new ones too) through the route', async () => {
    await call('setRoute', [{ label: 'Tor', host: '127.0.0.1', port: 9150, all: true, except: ['p1', 'nope'] }]);
    expect((calls[0][1] as { route: { except: string[] } }).route.except).toEqual(['p1']);
    // Not with a chosen list: there "except" means nothing.
    await call('setRoute', [{ label: 'Tor', host: '127.0.0.1', port: 9150, connections: ['p2'], except: ['p1'] }]);
    expect((calls[1][1] as { route: { except: string[] } }).route.except).toEqual([]);
    const all = [{ owner: TOR, label: 'Tor', host: 'h', port: 1, all: true, profiles: [], except: ['p1'] }];
    expect(routeFor('p1', all)).toBeNull();
    expect(routeFor('p2', all)?.label).toBe('Tor');
    expect(routeFor(null, all)?.label).toBe('Tor');
  });

  it('say which connections are open, and why one failed through the route (its address left out)', async () => {
    useConnectionStore.setState({ sessions: { c1: { info: {}, profileId: 'p2', request: {} } } as never });
    await useRouteStore.getState().load();
    // A failure through Tor, and an older one without it (not Tor's doing: not said).
    useConnectionStore.getState().noteOutcome('p1', new Error('Through Tor (127.0.0.1:9150): shop.example.com refused the connection'));
    useConnectionStore.getState().noteOutcome('p2', new Error('Authentication failed'));
    const list = (await call('connections', [])) as Array<{ id: string; open: boolean; failure: string | null }>;
    expect(list.map((x) => [x.id, x.open, x.failure])).toEqual([
      ['p1', false, 'Through Tor (127.0.0.1:9150): Shop refused the connection'],
      ['p2', true, null],
    ]);
    useConnectionStore.getState().noteOutcome('p1', null);
    expect(((await call('connections', [])) as Array<{ failure: string | null }>)[0].failure).toBeNull();
  });

  it('try a connection the route carries through it, and only such a one', async () => {
    await useRouteStore.getState().load();
    const r = (await call('tryConnection', ['p1'])) as { ok: boolean; error?: string };
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Through Tor (127.0.0.1:9150): Shop refused the connection (it may block Tor addresses)');
    expect(calls).toContainEqual(['test', 'p1']);
    // Not one the route does not carry, nor one that is not saved.
    await expect(call('tryConnection', ['p2'])).rejects.toThrow(/does not go through Tor’s route/);
    await expect(call('tryConnection', ['nope'])).rejects.toThrow(/No saved connection/);
    await expect(call('tryConnection', ['p1'], ['network'])).rejects.toThrow(/needs "proxy"/);
    listed = [{ owner: TOR, label: 'Tor', host: '127.0.0.1', port: 9150, all: true, profiles: [] }];
    await useRouteStore.getState().load();
    expect(await call('tryConnection', ['p2'])).toEqual({ ok: true });
  });

  it('find a local SOCKS proxy', async () => {
    expect(await call('probeProxy', [9150])).toBe(true);
    expect(await call('probeProxy', [9050])).toBe(false);
    await expect(call('probeProxy', [70000])).rejects.toThrow(/port/);
  });
});

describe('background programs', () => {
  it('are allowed once, start only in the plugin’s own folder, and stop with the plugin', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    const folder = (await call('dataFolder', [])) as string;
    await call('startProgram', ['tor', 'C:\\Tor\\tor.exe', ['--SocksPort', '127.0.0.1:9350', '--DataDirectory', `${folder}/tor`], { cwd: folder }]);
    expect(calls[0][0]).toBe('start');
    expect((calls[0][1] as { key: string }).key).toBe(`${TOR}:tor`);
    expect(confirm).toHaveBeenCalledTimes(1);
    await expect(call('startProgram', ['tor', 'C:\\Tor\\tor.exe', [], { cwd: 'C:/Windows' }])).rejects.toThrow(/its own folder/);
    // The program's own folder is allowed too (Tor finds its bridge helpers from there).
    await call('stopProgram', ['tor']);
    await call('startProgram', ['tor2', 'C:\\Tor\\tor.exe', [], { cwd: 'C:\\Tor\\' }]);
    expect(calls.find((c) => c[0] === 'start' && (c[1] as { key: string }).key === `${TOR}:tor2`)?.[1]).toMatchObject({ options: { cwd: 'C:\\Tor\\' } });
    await expect(call('startProgram', ['../x', 'C:\\Tor\\tor.exe', []])).rejects.toThrow(/name/);
    // Passwords and keys belong to connections: a background program gets none.
    await expect(call('startProgram', ['tor', 'C:\\Tor\\tor.exe', [{ password: true }]])).rejects.toThrow(/no password/);
    expect(((await call('programStatus', ['tor'])) as { running: boolean }).running).toBe(true);
    await letGoOf(TOR);
    expect(calls.slice(-2)).toEqual([
      ['route', { id: TOR, route: null }],
      ['stop', `${TOR}:`],
    ]);
    confirm.mockRestore();
  });

  it('need the "programs" permission', async () => {
    await expect(call('startProgram', ['tor', 'C:\\Tor\\tor.exe', []], ['proxy'])).rejects.toThrow(/needs "programs"/);
    await expect(call('dataFolder', [], ['proxy'])).rejects.toThrow(/needs "programs"/);
  });
});

describe('the route store', () => {
  it('knows which saved connections a route carries', async () => {
    await useRouteStore.getState().load();
    expect(routeFor('p1')?.owner).toBe(TOR);
    expect(routeFor('p2')).toBeNull();
    expect(routeFor(null, [{ owner: 'x', label: 'Tor', host: 'h', port: 1, all: true, profiles: [] }])?.label).toBe('Tor');
  });
});
