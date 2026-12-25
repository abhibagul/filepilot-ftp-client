import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings: Record<string, string> = {};
const invoked: Array<{ cmd: string; args: any }> = [];
vi.mock('./tauri-api', () => ({
  getSetting: vi.fn(async (k: string) => settings[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => {
    settings[k] = v;
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    invoked.push({ cmd, args });
    if (cmd === 'net_connect') {
      // The backend refuses this computer and the local network until the person allowed the address.
      if (!args.ssh && /^(192\.168\.|127\.|localhost)/.test(args.spec.host) && !args.spec.allowLocal) throw `LOCAL_ADDRESS ${args.spec.host}:${args.spec.port} ${args.spec.host === 'localhost' ? '127.0.0.1' : args.spec.host}`;
      return { id: `n${invoked.length}`, remote: `${args.spec.host}:${args.spec.port}`, tls: args.spec.tls, tunnel: !!args.ssh };
    }
    if (cmd === 'net_read') return { data: 'K1BPTkcNCg==', closed: false };
    return null;
  }),
}));
vi.mock('./macroSandbox', () => ({ resolveConnection: vi.fn(async () => 'c1') }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { closeNetOf, handleNetCall } from './pluginNet';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

const ID = 'com.example.redis';
const call = (method: string, ...args: unknown[]) => handleNetCall(ID, 'Redis', ['sockets'], method, args);
const last = (cmd: string) => [...invoked].reverse().find((i) => i.cmd === cmd)?.args;

beforeEach(async () => {
  for (const k of Object.keys(settings)) delete settings[k];
  invoked.length = 0;
  await closeNetOf(ID);
  useConnectionStore.setState({
    profiles: [{ id: 'p1', name: 'prod-web', host: 'shop.example.com', protocol: 'sftp', options: { ui_production: 'true' }, tags: [], folder: '/' }] as never,
    sessions: { c1: { info: { connection_id: 'c1', host: 'shop.example.com', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'shop.example.com', port: 22, username: 'deploy', password: 'kc:1', options: {} } } } as never,
  });
});

describe('network connections for plugins', () => {
  it('an internet address at once, with TLS; reads and writes as the plugin’s', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm');
    const info = (await call('netConnect', { host: 'redis.example.com', port: 6380, tls: true })) as any;
    expect(info).toMatchObject({ remote: 'redis.example.com:6380', tls: true, tunnel: false, production: false });
    expect(last('net_connect')).toMatchObject({ owner: ID, spec: { host: 'redis.example.com', port: 6380, tls: true, allowLocal: false }, ssh: null });
    expect(confirm).not.toHaveBeenCalled();
    await call('netWrite', info.id, 'UElORw0K');
    expect(last('net_write')).toEqual({ owner: ID, id: info.id, data: 'UElORw0K' });
    await call('netRead', info.id, { max: 100, timeout: 500 });
    expect(last('net_read')).toEqual({ owner: ID, id: info.id, max: 100, waitMs: 500 });
    confirm.mockRestore();
  });

  it('this computer or the local network: asked once for that address; refused when declined', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false);
    await expect(call('netConnect', { host: '192.168.1.5', port: 6379 })).rejects.toThrow(/did not allow Redis to connect to 192\.168\.1\.5:6379/);
    confirm.mockResolvedValueOnce(true);
    const info = (await call('netConnect', { host: '192.168.1.5', port: 6379 })) as any;
    expect(confirm.mock.calls[1][1]).toContain('192.168.1.5:6379, which is on this computer or your local network');
    expect(info.remote).toBe('192.168.1.5:6379');
    expect(last('net_connect').spec.allowLocal).toBe(true);
    // Remembered: not asked again, allowed at once.
    await call('netConnect', { host: '192.168.1.5', port: 6379 });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(last('net_connect').spec.allowLocal).toBe(true);
    // Another port is another question.
    confirm.mockResolvedValueOnce(true);
    await call('netConnect', { host: 'localhost', port: 3000 });
    expect(confirm.mock.calls[2][1]).toContain('localhost:3000 (127.0.0.1)');
    confirm.mockRestore();
  });

  it('through a saved SSH server once the person allowed it; production from the server', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    const info = (await call('netConnect', { host: '127.0.0.1', port: 6379, via: 'p1' })) as any;
    expect(confirm.mock.calls[0][1]).toContain('through prod-web (now 127.0.0.1:6379)');
    expect(info).toMatchObject({ tunnel: true, production: true });
    expect(last('net_connect').ssh).toBeTruthy();
    await call('netConnect', { host: '127.0.0.1', port: 6379, via: 'p1' });
    expect(confirm).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });

  it('lists the SSH servers it may go through by name only', async () => {
    const list = (await call('netServers')) as any[];
    expect(list).toEqual([{ id: 'p1', name: 'prod-web', production: true }]);
    expect(JSON.stringify(list)).not.toContain('shop.example.com');
  });

  it('needs the sockets permission and a host and port', async () => {
    await expect(handleNetCall(ID, 'Redis', ['network'], 'netServers', [])).rejects.toThrow(/needs "sockets"/);
    await expect(handleNetCall(ID, 'Redis', ['network'], 'netConnect', [{ host: 'h', port: 1 }])).rejects.toThrow(/needs "sockets"/);
    await expect(call('netConnect', { host: '', port: 1 })).rejects.toThrow(/Give the host/);
    await expect(call('netConnect', { host: 'h', port: 70000 })).rejects.toThrow(/Give the port/);
  });
});
