import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings: Record<string, string> = {};
const launched: Array<{ program: string; args: unknown[]; options: unknown }> = [];
vi.mock('./tauri-api', () => ({
  getSetting: vi.fn(async (k: string) => settings[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => {
    settings[k] = v;
  }),
  listKnownHosts: vi.fn(async () => ({ '[shop.example.com]:2222': { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:abc', added_at: '' } })),
  findProgram: vi.fn(async (c: string[]) => (c.includes('putty') ? { path: 'C:\\PuTTY\\putty.exe', name: 'putty', icon: null } : null)),
  programInfo: vi.fn(async (p: string) =>
    p === 'putty' || p.endsWith('putty.exe') ? { path: 'C:\\PuTTY\\putty.exe', name: 'putty', icon: null } : p === 'cmd' ? { path: 'C:\\Windows\\cmd.exe', name: 'cmd', icon: null } : null,
  ),
  launchProgram: vi.fn(async (program: string, args: unknown[], options: unknown) => {
    launched.push({ program, args, options });
    return null;
  }),
  localCopy: vi.fn(async (_c: string, p: string) => `C:\\Temp\\copy\\${p.split('/').pop()}`),
  readFileBinary: vi.fn(),
  listDirectory: vi.fn(async () => ({ entries: [{ name: 'a.txt', path: '/srv/a.txt', entry_type: 'file', size: 3 }] })),
  listLocalDirectory: vi.fn(async () => ({ entries: [{ name: 'a.txt', path: 'C:/work/a.txt', entry_type: 'file', size: 4 }] })),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { connectionDetails, launchArgs, launchConnection, programConsent, runsAnything } from './pluginPrograms';
import { connectBridge, handleContextCall, runPluginCommandOutcome } from './pluginBridge';
import { commandApplies, commandOn, readGrant, type PluginCommand } from './pluginContributions';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

const session = (options: Record<string, string>, password?: string) => ({
  info: { connection_id: 'c1', host: 'shop.example.com', protocol: 'sftp', connected: true },
  profileId: 'p1',
  request: { protocol: 'sftp', host: 'shop.example.com', port: 2222, username: 'deploy', password, options },
});

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  launched.length = 0;
  useConnectionStore.setState({
    profiles: [{ id: 'p1', name: 'Shop', host: 'shop.example.com', protocol: 'sftp', options: {}, tags: [], folder: '/var/www' }] as never,
    sessions: { c1: session({}, 'pw') } as never,
  });
});

describe('what a plugin learns of a connection', () => {
  it('gives the address, how it signs in and the trusted host key, never the password', async () => {
    const d = await connectionDetails('c1');
    expect(d).toEqual({
      protocol: 'sftp',
      host: 'shop.example.com',
      port: 2222,
      user: 'deploy',
      auth: 'password',
      keyFormat: null,
      hasPassword: true,
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:abc' },
      jump: null,
      folder: '/var/www',
    });
    expect(JSON.stringify(d)).not.toContain('pw"');
    useConnectionStore.setState({ sessions: { c1: session({ private_key_path: 'C:/keys/id.ppk', jump_host: 'bastion', jump_username: 'me' }) } as never });
    const k = await connectionDetails('c1');
    expect([k?.auth, k?.keyFormat, k?.hasPassword, k?.jump]).toEqual(['key', 'ppk', false, { host: 'bastion', port: 22, user: 'me' }]);
  });
});

describe('the words a program gets', () => {
  it('turns passwords, keys and texts into files FilePilot makes', () => {
    useConnectionStore.setState({ sessions: { c1: session({ private_key: 'PuTTY-User-Key-File-3: ssh-ed25519\n…', private_key_passphrase: 'x' }, 'pw') } as never });
    const { args, shown } = launchArgs(['-ssh', 22, { password: true }, { key: 'openssh' }, { file: 'cd /var/www', name: 'cd.sh' }], 'c1');
    // Only markers: the backend looks the password and key up (a saved one is a keychain reference).
    expect(args).toEqual([
      { kind: 'text', value: '-ssh' },
      { kind: 'text', value: '22' },
      { kind: 'password' },
      { kind: 'key', format: 'openssh' },
      { kind: 'tempFile', text: 'cd /var/www', name: 'cd.sh', executable: false },
    ]);
    expect(JSON.stringify(args)).not.toContain('pw');
    expect(launchConnection('c1')).toEqual({ password: 'pw', profileId: 'p1', options: { private_key: 'PuTTY-User-Key-File-3: ssh-ed25519\n…', private_key_passphrase: 'x' } });
    // A key kept in the keychain counts too.
    useConnectionStore.setState({ sessions: { c1: session({ secret_options: 'private_key,private_key_passphrase' }, 'cred-1') } as never });
    expect(launchArgs([{ key: 'ppk' }, { file: 'ssh -i "{{keyFile}}"', key: 'openssh' }], 'c1').args).toEqual([
      { kind: 'key', format: 'ppk' },
      { kind: 'tempFile', text: 'ssh -i "{{keyFile}}"', name: undefined, executable: false, keyFormat: 'openssh' },
    ]);
    // What the person sees never holds the password.
    expect(shown.join(' ')).not.toContain('pw');
    expect(shown[2]).toBe('(a file with the password)');
  });
  it('refuses what it cannot hand over', () => {
    useConnectionStore.setState({ sessions: { c1: session({}) } as never });
    expect(() => launchArgs([{ password: true }], 'c1')).toThrow(/no password/);
    expect(() => launchArgs([{ key: 'ppk' }], 'c1')).toThrow(/without a private key/);
    expect(() => launchArgs([{ run: 'rm -rf /' }], 'c1')).toThrow(/each argument is/);
    expect(() => launchArgs('a b', 'c1')).toThrow(/is a list/);
  });
});

describe('allowing programs', () => {
  const putty = { path: 'C:\\PuTTY\\putty.exe', name: 'putty', icon: null };
  it('asks once, then remembers, where the plugin cannot write', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    await programConsent('com.x', 'X', putty, ['-ssh', 'host'], true);
    // The same program again (on Windows, also when written in other letters).
    const { platformName } = await import('./platform');
    await programConsent('com.x', 'X', { ...putty, path: platformName() === 'windows' ? 'c:\\putty\\PUTTY.EXE' : putty.path }, [], true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(Object.keys(settings)).toEqual(['plugin-consent:com.x:programs']);
    confirm.mockRestore();
  });
  it('says so when a program runs anything, and refuses without a person', async () => {
    expect(runsAnything({ path: 'C:\\Windows\\cmd.exe', name: 'cmd', icon: null })).toBe(true);
    expect(runsAnything(putty)).toBe(false);
    await expect(programConsent('com.x', 'X', putty, [], false)).rejects.toThrow(/run it once by hand/);
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(false);
    await expect(programConsent('com.x', 'X', putty, [], true)).rejects.toThrow(/did not allow/);
    confirm.mockRestore();
  });
});

describe('commands where they fit', () => {
  const cmd: PluginCommand = { id: 'open', title: 'Open in PuTTY', folders: true, on: ['sftp'] };
  it('offers a command only on its places', () => {
    expect(commandOn(cmd, 'sftp')).toBe(true);
    expect(commandOn(cmd, 'SFTP')).toBe(true);
    expect(commandOn(cmd, 'local')).toBe(false);
    expect(commandApplies(cmd, [{ name: 'www', isDir: true }], 'ftp')).toBe(false);
    expect(commandApplies(cmd, [{ name: 'www', isDir: true }], 'sftp')).toBe(true);
    expect(commandOn({}, 'local')).toBe(true);
    const two: PluginCommand = { id: 'two', title: 'Compare these two', count: 2 };
    expect(commandApplies(two, [{ name: 'a', isDir: false }])).toBe(false);
    expect(commandApplies(two, [{ name: 'a', isDir: false }, { name: 'b', isDir: false }])).toBe(true);
  });
  it('reads the other pane only when asked for it', () => {
    const g = { places: [{ connectionId: 'c1', path: '/srv', kind: 'folder' as const }, { connectionId: 'local', path: 'C:/work', kind: 'folder' as const, side: 'other' as const }] };
    expect(readGrant(g, 'C:/work/a.txt')).toBeNull();
    expect(readGrant(g, 'C:/work/a.txt', 'other')?.connectionId).toBe('local');
    expect(readGrant(g, '/srv/a.txt', 'other')).toBeNull();
  });
});

describe('a command that opens a program', () => {
  const manifest = {
    id: 'com.example.putty',
    name: 'PuTTY connector',
    permissions: ['programs', 'files:read'],
    contributes: { commands: [{ id: 'open', title: 'Open', folders: true, otherPane: true }] },
  };
  let seen: any;
  const request = vi.fn(async (_m: string, p: any) => {
    seen = p;
    const call = (method: string, args: unknown[]) => handleContextCall(manifest.id, [p.invocation, method, args]);
    const found = await call('findProgram', [['putty']]);
    await call('launch', ['putty', ['-ssh', 'deploy@shop.example.com', '-pwfile', { password: true }]]);
    const other = await call('list', [p.otherPane.path, { pane: 'other' }]);
    const copy = await call('localCopy', ['/srv/a.txt']);
    return { message: JSON.stringify({ found, other, copy }) };
  });

  beforeEach(() => {
    request.mockClear();
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request, terminate() {} } as never, manifest }), () => {});
  });

  it('finds and starts it, with the details and the other pane', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValue(true);
    const outcome = await runPluginCommandOutcome(manifest.id, 'open', [{ name: 'srv', path: '/srv', isDir: true }], 'c1', { connectionId: null, path: 'C:/work' });
    const r = JSON.parse(outcome?.message ?? '{}');
    expect(r.found).toEqual({ path: 'C:\\PuTTY\\putty.exe', name: 'putty' });
    expect(r.other).toEqual([{ name: 'a.txt', path: 'C:/work/a.txt', isDir: false, size: 4 }]);
    expect(r.copy).toBe('C:\\Temp\\copy\\a.txt');
    expect(launched[0].program).toBe('C:\\PuTTY\\putty.exe');
    expect(launched[0].args).toEqual([
      { kind: 'text', value: '-ssh' },
      { kind: 'text', value: 'deploy@shop.example.com' },
      { kind: 'text', value: '-pwfile' },
      { kind: 'password' },
    ]);
    // The connection as the app holds it: the backend resolves its password.
    expect((launched[0].options as { connection: unknown }).connection).toEqual({ password: 'pw', profileId: 'p1', options: {} });
    expect(seen.connection.details.host).toBe('shop.example.com');
    expect(seen.otherPane).toEqual({ path: 'C:/work', server: null, connection: null });
    expect(['windows', 'mac', 'linux']).toContain(seen.platform);
    expect(confirm.mock.calls[0][1]).toContain('(a file with the password)');
    expect(confirm.mock.calls[0][1]).not.toContain('pw ');
    confirm.mockRestore();
  });

  it('gives no details or programs to a plugin without "programs"', async () => {
    const plain = { ...manifest, permissions: ['files:read'] };
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request, terminate() {} } as never, manifest: plain }), () => {});
    await expect(runPluginCommandOutcome(manifest.id, 'open', [{ name: 'srv', path: '/srv', isDir: true }], 'c1', null)).rejects.toThrow(/permission to open programs/);
    expect(seen.connection.details).toBeUndefined();
    expect(seen.otherPane).toBeNull();
    expect(launched).toEqual([]);
  });
});

describe('the installer and the plugin API', () => {
  it('know the same permissions', async () => {
    const { readFileSync } = await import('node:fs');
    const { PERMISSIONS } = await import('./pluginContributions');
    const rust = readFileSync(new URL('../../src-tauri/src/commands/plugin.rs', import.meta.url), 'utf8');
    const list = /KNOWN_PERMISSIONS: \[&str; \d+\] = \[([^\]]*)\]/.exec(rust)?.[1] ?? '';
    const known = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(known.sort()).toEqual([...PERMISSIONS].sort());
  });
});
