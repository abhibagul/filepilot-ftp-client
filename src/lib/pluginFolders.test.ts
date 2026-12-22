import { beforeEach, describe, expect, it, vi } from 'vitest';

const ran: Array<{ where: string; cwd: string; args: string[] }> = [];
vi.mock('./tauri-api', () => ({
  findUpward: vi.fn(async (path: string) => (path.replace(/\\/g, '/').startsWith('D:/work/site') ? 'D:/work/site' : null)),
  gitCommandKind: vi.fn(async (args: string[]) => {
    if (args[0] === 'config') throw new Error('git config is not one of the commands plugins may run');
    return ['pull', 'commit', 'push', 'checkout'].includes(args[0]) ? 'change' : 'read';
  }),
  runGit: vi.fn(async (cwd: string, args: string[]) => {
    ran.push({ where: 'local', cwd, args });
    return { code: 0, stdout: 'abc123 First\n', stderr: '', kind: 'read' };
  }),
  runGitRemote: vi.fn(async (_c: unknown, cwd: string, args: string[]) => {
    ran.push({ where: 'remote', cwd, args });
    return { code: 0, stdout: '', stderr: '', kind: 'read' };
  }),
  getSetting: vi.fn(async () => 'true'),
  saveSetting: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { matchFolder, useFolderViewStore, useTextDiffStore } from './pluginFolders';
import { connectBridge, handleContextCall, runInFolder } from './pluginBridge';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { useFileSystemStore } from '../stores/fileSystemStore';

const GIT = [{ pluginId: 'com.filepilot.git', id: 'bar', title: 'Git', has: '.git' }];

describe('finding Git folders', () => {
  beforeEach(() => useFolderViewStore.setState({ matches: { local: [], remote: [] }, roots: {} }));

  it('on this computer: the folder or one above it', async () => {
    const m = await matchFolder(GIT, 'local', null, 'local', 'D:/work/site/src/app', []);
    expect(m.map((x) => [x.root, x.path])).toEqual([['D:/work/site', 'D:/work/site/src/app']]);
    expect(await matchFolder(GIT, 'local', null, 'local', 'D:/other', [])).toEqual([]);
  });

  it('on a server: the folder holding .git, and folders inside it once seen; not over FTP', async () => {
    expect(await matchFolder(GIT, 'remote', 'c1', 'sftp', '/var/www/site/app', [])).toEqual([]);
    const top = await matchFolder(GIT, 'remote', 'c1', 'sftp', '/var/www/site', [{ name: '.git' }, { name: 'app' }]);
    expect(top[0].root).toBe('/var/www/site');
    const inside = await matchFolder(GIT, 'remote', 'c1', 'sftp', '/var/www/site/app', [{ name: 'index.php' }]);
    expect(inside[0].root).toBe('/var/www/site');
    expect(await matchFolder(GIT, 'remote', 'c1', 'sftp', '/var/www/sitex', [])).toEqual([]);
    expect(await matchFolder(GIT, 'remote', 'c2', 'ftp', '/repo', [{ name: '.git' }])).toEqual([]);
  });
});

describe('git, comparisons and tabs in a folder', () => {
  const manifest = { id: 'com.filepilot.git', name: 'Git - FilePilot', permissions: ['git', 'files:read'], panels: [{ id: 'history', title: 'History' }] };
  beforeEach(() => {
    ran.length = 0;
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request: vi.fn(), terminate() {} } as never, manifest }), () => {});
    useConnectionStore.setState({
      profiles: [{ id: 'p1', name: 'Shop', host: 'shop', protocol: 'sftp', options: {}, tags: [] }] as never,
      sessions: { c1: { info: { connection_id: 'c1', host: 'shop', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'shop' } } } as never,
      sshCredentials: () => ({ host: 'shop' }) as never,
    });
  });
  const local = { root: 'D:/work/site', path: 'D:/work/site/src', connectionId: null, pane: 'local' as const };
  const call = (inv: string, method: string, args: unknown[]) => handleContextCall(manifest.id, [inv, method, args]);

  it('reads history in the repository, and nowhere else', async () => {
    await runInFolder(manifest.id, local, async (inv, info) => {
      expect(info?.root).toBe('D:/work/site');
      const out = (await call(inv, 'git', [['log', '-n', '5']])) as { stdout: string };
      expect(out.stdout).toContain('First');
      await call(inv, 'git', [['status'], { cwd: 'D:/work/site/src' }]);
      await expect(call(inv, 'git', [['log'], { cwd: 'D:/elsewhere' }])).rejects.toThrow(/only run git in folders it was given/);
      await expect(call(inv, 'git', [['config', '--list']])).rejects.toThrow(/not one of the commands/);
    });
    expect(ran.map((r) => r.cwd)).toEqual(['D:/work/site', 'D:/work/site/src']);
  });

  it('asks before anything that changes the repository, every time', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await runInFolder(manifest.id, local, async (inv) => {
      await expect(call(inv, 'git', [['pull', '--ff-only']])).rejects.toThrow(/did not allow/);
      await call(inv, 'git', [['pull', '--ff-only']]);
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][1]).toContain('git pull --ff-only');
    expect(ran.map((r) => r.args[0])).toEqual(['pull']);
    confirm.mockRestore();
  });

  it('runs on a server over SSH', async () => {
    await runInFolder(manifest.id, { root: '/var/www/site', path: '/var/www/site', connectionId: 'c1', pane: 'remote' }, async (inv, info) => {
      expect(info?.server).toBe('Shop');
      await call(inv, 'git', [['log', '-n', '1']]);
    });
    expect(ran).toEqual([{ where: 'remote', cwd: '/var/www/site', args: ['log', '-n', '1'] }]);
  });

  it('needs the "git" permission', async () => {
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request: vi.fn(), terminate() {} } as never, manifest: { ...manifest, permissions: [] } }), () => {});
    await runInFolder(manifest.id, local, async (inv) => {
      await expect(call(inv, 'git', [['log']])).rejects.toThrow(/needs "git"/);
    });
  });

  it('shows a comparison and opens a tab for the folder', async () => {
    await runInFolder(manifest.id, local, async (inv) => {
      await call(inv, 'showDiff', [{ title: 'index.php in abc123', fileName: 'index.php', left: { title: 'Before', text: 'a' }, right: { title: 'After', text: 'b' } }]);
      await call(inv, 'openTab', ['history', { title: 'History of site', state: { commit: 'abc123' } }]);
      await expect(call(inv, 'openTab', ['nope', {}])).rejects.toThrow(/no panel/);
      await expect(call(inv, 'openTab', ['history', { folder: 'C:/Windows' }])).rejects.toThrow(/only open a tab for a folder it was given/);
    });
    expect(useTextDiffStore.getState().open?.right.text).toBe('b');
    const tab = useFileSystemStore.getState().tabs.find((t) => t.type === 'plugin-panel' && t.pluginPanelId === 'history');
    expect(tab?.title).toBe('History of site');
    expect(tab?.pluginPanelContext).toEqual({ folder: local, state: { commit: 'abc123' } });
  });
});

describe('workflow steps of plugins', () => {
  it('give values to later steps, and may change a repository (the step is the consent)', async () => {
    const { pluginStepDef } = await import('./pluginBridge');
    const { registerStep, unregisterSteps } = await import('./workflows/catalog');
    const { runWorkflow } = await import('./workflows/engine');
    const manifest = { id: 'com.filepilot.git', name: 'Git - FilePilot', permissions: ['git'] };
    const seen: string[] = [];
    const request = vi.fn(async (_m: string, p: any) => {
      if (p.id === 'pull') {
        await handleContextCall(manifest.id, [p.invocation, 'git', [['pull', '--ff-only']]]);
        return { message: 'Pulled', values: { gitCommit: 'abc1234', notDeclared: 'x' } };
      }
      seen.push(String(p.params.text));
      return 'ok';
    });
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request, terminate() {} } as never, manifest }), () => {});
    unregisterSteps((k) => k.startsWith('plugin:'));
    registerStep(pluginStepDef(manifest, { id: 'pull', title: 'Git: pull', fields: [{ key: 'repo', label: 'Repository', type: 'location', pick: 'folder' }], outputs: [{ key: 'gitCommit', label: 'The commit' }] }));
    registerStep(pluginStepDef(manifest, { id: 'say', title: 'Say', fields: [{ key: 'text', label: 'Text', type: 'text' }], changes: false }));
    const confirm = vi.spyOn(useModalStore.getState(), 'confirm');
    ran.length = 0;
    const run = await runWorkflow({
      id: 'w', name: 'W', enabled: true, trigger: { type: 'manual' }, mode: 'blocks', createdAt: '', updatedAt: '',
      steps: [
        { id: 's1', kind: 'plugin:com.filepilot.git/pull', params: { repo: { connection: 'local', path: 'D:/work/site' } }, enabled: true, onError: 'stop' },
        { id: 's2', kind: 'plugin:com.filepilot.git/say', params: { text: 'Deployed {gitCommit} {notDeclared}' }, enabled: true, onError: 'stop' },
      ],
    } as never);
    expect(run.status).toBe('success');
    expect(seen).toEqual(['Deployed abc1234 {notDeclared}']);
    expect(ran.map((r) => r.args)).toEqual([['pull', '--ff-only']]);
    expect(confirm).not.toHaveBeenCalled();
    expect(run.log.some((l) => l.includes('Changes the repository: git pull --ff-only'))).toBe(true);
    confirm.mockRestore();
    unregisterSteps((k) => k.startsWith('plugin:'));
  });
});
