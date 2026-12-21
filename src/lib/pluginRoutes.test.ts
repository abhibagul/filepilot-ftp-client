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
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'list_routes' ? [{ owner: 'com.filepilot.tor', label: 'Tor', host: '127.0.0.1', port: 9150, all: false, profiles: ['p1'] }] : null)),
}));

import { handleRouteCall, letGoOf } from './pluginRoutes';
import { routeFor, useRouteStore } from '../stores/routeStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

const TOR = 'com.filepilot.tor';
const call = (method: string, args: unknown[], perms = ['proxy', 'programs', 'network']) => handleRouteCall(TOR, 'Tor', perms, method, args);

beforeEach(() => {
  calls.length = 0;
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
    expect(calls[0]).toEqual(['route', { id: TOR, route: { label: 'Tor', proxyType: 'socks5', host: '127.0.0.1', port: 9150, username: 'c-1', password: undefined, all: false, profiles: ['p1'] } }]);
    // The store reloaded what the backend keeps.
    expect(routeFor('p1')?.label).toBe('Tor');
    expect(routeFor('p2')).toBeNull();
    await call('setRoute', [null]);
    expect(calls[1]).toEqual(['route', { id: TOR, route: null }]);
  });

  it('show a plugin names of connections, never their addresses', async () => {
    const list = (await call('connections', [])) as unknown[];
    expect(list).toEqual([
      { id: 'p1', name: 'Shop', protocol: 'sftp', routable: true },
      { id: 'p2', name: 'Bucket', protocol: 's3', routable: true },
    ]);
    expect(JSON.stringify(list)).not.toContain('example.com');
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
