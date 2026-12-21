import { beforeEach, describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';

const files: Record<string, string> = {};
const written: string[] = [];
const sshRun: string[] = [];
vi.mock('./tauri-api', () => ({
  readFileBinary: vi.fn(async (_conn: string, path: string) => {
    if (!(path in files)) throw new Error(`No such file: ${path}`);
    return btoa(files[path]);
  }),
  executeSshCommand: vi.fn(async (_cred: unknown, cmd: string) => {
    sshRun.push(cmd);
    return 'ok';
  }),
  getSetting: vi.fn(async () => 'true'),
  saveSetting: vi.fn(async () => {}),
  listLocalDirectory: vi.fn(async () => ({ entries: [] })),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: { path: string }) => {
    if (cmd === 'write_file_binary') written.push(args.path);
    return null;
  }),
}));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));

import { buildWorkerSource, describeAbilities } from './pluginHost';
import { checkContributions, commandApplies, commandGrants, contributionAbilities, readGrant, writeGrant, type ContributingManifest } from './pluginContributions';
import { connectBridge, handleContextCall, pluginStepDef, runPluginCommand } from './pluginBridge';
import { runWorkflow } from './workflows/engine';
import { registerStep, unregisterSteps } from './workflows/catalog';
import { useConnectionStore } from '../stores/connectionStore';
import type { Workflow } from './workflows/types';
import { usePluginUi } from './pluginUi';

describe('what plugins declare', () => {
  const manifest: ContributingManifest = {
    id: 'com.example.tools',
    name: 'Tools',
    permissions: ['files:read', 'files:write'],
    contributes: {
      steps: [{ id: 'purge', title: 'Clear the cache', fields: [{ key: 'zone', label: 'Zone', type: 'text' }] }],
      commands: [{ id: 'resize', title: 'Resize images…', files: '*.jpg, *.png' }],
      previews: [{ id: 'csv', extensions: ['csv'] }],
    },
  };

  it('accepts a good manifest and lists what it adds', () => {
    expect(checkContributions(manifest)).toEqual([]);
    expect(contributionAbilities(manifest)).toEqual([
      'Add the workflow step “Clear the cache”',
      'Add “Resize images…” to the right-click menu of files',
      'Show previews of .csv files',
    ]);
    expect(describeAbilities(manifest)).toContain('Read the files you run it on');
    expect(describeAbilities(manifest)).toContain('No internet access');
  });

  it('refuses unclear contributions', () => {
    const bad: ContributingManifest = {
      id: 'x',
      name: 'X',
      contributes: {
        steps: [{ id: 'a b', title: '' }, { id: 'ok', title: 'Ok', fields: [{ key: 'k', label: 'K', type: 'magic' as never }] }],
        previews: [{ id: 'p', extensions: ['csv'] }],
      },
    };
    const problems = checkContributions(bad);
    expect(problems.some((p) => p.includes('no valid id'))).toBe(true);
    expect(problems.some((p) => p.includes('unknown type “magic”'))).toBe(true);
    expect(problems.some((p) => p.includes('files:read'))).toBe(true);
  });

  it('says where commands are offered, and refuses unknown places', () => {
    const places: ContributingManifest = {
      id: 'p',
      name: 'P',
      contributes: {
        commands: [
          { id: 'a', title: 'A', where: ['toolbar'] },
          { id: 'b', title: 'B', where: ['file-menu', 'palette', 'toolbar'] },
        ],
      },
    };
    expect(checkContributions(places)).toEqual([]);
    expect(contributionAbilities(places)).toEqual([
      'Add “A” to the toolbar',
      'Add “B” to the right-click menu of files, the command palette and the toolbar',
    ]);
    const bad: ContributingManifest = { id: 'q', name: 'Q', contributes: { commands: [{ id: 'c', title: 'C', where: ['sidebar' as never] }] } };
    expect(checkContributions(bad).some((p) => p.includes('unknown place'))).toBe(true);
  });

  it('offers commands only for the files they are for', () => {
    const cmd = manifest.contributes!.commands![0];
    expect(commandApplies(cmd, [{ name: 'a.JPG', isDir: false }, { name: 'b.png', isDir: false }])).toBe(true);
    expect(commandApplies(cmd, [{ name: 'a.jpg', isDir: false }, { name: 'notes.txt', isDir: false }])).toBe(false);
    expect(commandApplies(cmd, [{ name: 'photos', isDir: true }])).toBe(false);
    expect(commandApplies({ id: 'any', title: 'Any' }, [{ name: 'x', isDir: false }])).toBe(true);
  });
});

describe('what a run may touch', () => {
  const grants = {
    places: [
      { connectionId: 'local', path: 'C:\\Photos\\beach.jpg', kind: 'file' as const },
      { connectionId: 'c1', path: '/var/www/uploads', kind: 'folder' as const },
    ],
  };
  it('reads the given files and what is in given folders', () => {
    expect(readGrant(grants, 'c:/photos/BEACH.jpg')?.connectionId).toBe('local');
    expect(readGrant(grants, '/var/www/uploads/2026/a.png')?.connectionId).toBe('c1');
    expect(readGrant(grants, 'C:\\Photos\\other.jpg')).toBeNull();
    expect(readGrant(grants, '/var/www/uploads-old/a.png')).toBeNull();
    expect(readGrant(grants, '/var/www/uploads/../config.php')).toBeNull();
  });
  it('saves next to given files and in given folders only', () => {
    expect(writeGrant(grants, 'C:\\Photos\\beach-small.jpg')?.connectionId).toBe('local');
    expect(writeGrant(grants, '/var/www/uploads/thumbs/a.png')?.connectionId).toBe('c1');
    expect(writeGrant(grants, 'C:\\Windows\\evil.dll')).toBeNull();
    expect(writeGrant(grants, '/var/www/index.php')).toBeNull();
  });
  it('gives a "parentFolder" command the folder around what was chosen, never a top', () => {
    const files = [
      { path: '/var/www/site/wp-config.php', isDir: false },
      { path: '/var/www/site/wp-content', isDir: true },
      { path: '/top.txt', isDir: false },
    ];
    expect(commandGrants(undefined, files, 'c1').map((g) => `${g.kind}:${g.path}`)).toEqual(['file:/var/www/site/wp-config.php', 'folder:/var/www/site/wp-content', 'file:/top.txt']);
    const g = { places: commandGrants({ parentFolder: true }, files, 'c1') };
    expect(g.places.filter((p) => p.kind === 'folder').map((p) => p.path)).toEqual(['/var/www/site/wp-content', '/var/www/site']);
    expect(readGrant(g, '/var/www/site/wp-includes/version.php')).not.toBeNull();
    expect(writeGrant(g, '/var/www/site/.maintenance')).not.toBeNull();
    expect(readGrant(g, '/var/www/other/wp-config.php')).toBeNull();
    expect(commandGrants({ parentFolder: true }, [{ path: 'C:\\notes.txt', isDir: false }], 'local')).toHaveLength(1);
    expect(contributionAbilities({ contributes: { commands: [{ id: 'x', title: 'Check', parentFolder: true }] } } as ContributingManifest)[0]).toMatch(/folder around/);
  });
});

describe('the plugin worker', () => {
  function worker(code: string) {
    const out: any[] = [];
    const ctx: Record<string, any> = { Promise, Error, Object, JSON, String, Map, Set, Uint8Array, TextEncoder, TextDecoder, setTimeout };
    ctx.self = ctx;
    ctx.postMessage = (m: unknown) => out.push(m);
    vm.createContext(ctx);
    vm.runInContext(buildWorkerSource(code, ['files:read']), ctx);
    return { out, send: (m: unknown) => ctx.onmessage({ data: m }) };
  }

  it('registers steps, commands and previews', () => {
    const w = worker(`
      FilePilotAPI.registerStep('s', async () => 'done');
      FilePilotAPI.registerCommand('c', async (ctx) => ctx.files.length + ' files');
      FilePilotAPI.registerPreview('p', (f) => '<b>' + f.text() + '</b>');
    `);
    expect(w.out.filter((m) => m.type === 'registerContribution').map((m) => `${m.kind}:${m.id}`)).toEqual(['step:s', 'command:c', 'preview:p']);
  });

  it('runs a step whose file reads go back to FilePilot', async () => {
    const w = worker(`FilePilotAPI.registerStep('count', async (params, ctx) => { const t = await ctx.readText(params.file.path); return t.length + ' chars'; });`);
    void w.send({ type: 'request', id: 1, method: 'step_run', params: { id: 'count', invocation: 'inv-1', params: { file: { path: '/a.txt' } } } });
    await new Promise((r) => setTimeout(r));
    const call = w.out.find((m) => m.type === 'call');
    expect(call).toMatchObject({ method: 'ctx', args: ['inv-1', 'readText', ['/a.txt', null]] });
    w.send({ type: 'result', id: call.id, ok: true, value: 'hello' });
    await new Promise((r) => setTimeout(r));
    expect(w.out.find((m) => m.type === 'response')).toMatchObject({ id: 1, ok: true, value: { message: '5 chars' } });
  });

  it('renders a preview', async () => {
    const w = worker(`FilePilotAPI.registerPreview('p', (f) => '<b>' + f.text() + '</b>');`);
    await w.send({ type: 'request', id: 2, method: 'preview_render', params: { id: 'p', name: 'a.csv', bytes: new TextEncoder().encode('x,y') } });
    expect(w.out.find((m) => m.type === 'response')).toMatchObject({ ok: true, value: '<b>x,y</b>' });
  });
});

describe('plugins in workflows and menus', () => {
  const manifest = { id: 'com.example.lines', name: 'Lines', permissions: ['files:read', 'ssh'] };
  // A plugin that reads its file through FilePilot, as a real one would.
  const request = vi.fn(async (method: string, p: any): Promise<any> => {
    if (method === 'step_run') {
      const text = (await handleContextCall(manifest.id, [p.invocation, 'readText', [p.params.file.path]])) as string;
      return { message: `${text.split('\n').length} lines in ${p.params.file.path}` };
    }
    if (method === 'command_run') {
      await handleContextCall(manifest.id, [p.invocation, 'readText', [p.files[0].path]]);
      return { message: await handleContextCall(manifest.id, [p.invocation, 'ssh', ['uptime']]) };
    }
    return {};
  });

  beforeEach(() => {
    request.mockClear();
    written.length = 0;
    sshRun.length = 0;
    Object.assign(files, { 'C:/logs/app.log': 'a\nb\nc', 'C:/secret.txt': 'no' });
    connectBridge(() => ({ runtime: { pluginId: manifest.id, request, terminate() {} } as never, manifest }), () => {});
    useConnectionStore.setState({
      profiles: [{ id: 'p1', name: 'Shop', host: 'shop', protocol: 'sftp', options: {}, tags: [] }] as never,
      sessions: { c1: { info: { connection_id: 'c1', host: 'shop', protocol: 'sftp', connected: true }, profileId: 'p1' } } as never,
      sshCredentials: () => ({ host: 'shop' }) as never,
    });
    unregisterSteps((k) => k.startsWith('plugin:'));
    registerStep(
      pluginStepDef(manifest, {
        id: 'count',
        title: 'Count lines',
        summary: 'Count the lines of {file}',
        changes: false,
        fields: [{ key: 'file', label: 'File', type: 'location', pick: 'file' }],
      })
    );
  });

  const wf = (path: string): Workflow => ({
    id: 'w',
    name: 'W',
    enabled: true,
    trigger: { type: 'manual' },
    mode: 'blocks',
    steps: [{ id: 's1', kind: 'plugin:com.example.lines/count', params: { file: { connection: 'local', path } }, enabled: true, onError: 'stop' }],
    createdAt: '',
    updatedAt: '',
  });

  it('runs a plugin step and reads only its file', async () => {
    const run = await runWorkflow(wf('C:/logs/app.log'));
    expect(run.status).toBe('success');
    expect(run.steps[0].title).toBe('Count the lines of C:/logs/app.log');
    expect(run.steps[0].message).toBe('3 lines in C:/logs/app.log');
  });

  it('stops a plugin from reading what it was not given', async () => {
    request.mockImplementationOnce(async (_m: string, p: any) => handleContextCall(manifest.id, [p.invocation, 'readText', ['C:/secret.txt']]));
    const run = await runWorkflow(wf('C:/logs/app.log'));
    expect(run.status).toBe('failed');
    expect(run.message).toMatch(/may only read the files it was given/);
  });

  it('refuses calls after the run ended, and without the permission', async () => {
    await expect(handleContextCall(manifest.id, ['inv-gone', 'readText', ['C:/logs/app.log']])).rejects.toThrow('This run has ended');
    request.mockImplementationOnce(async (_m: string, p: any) => handleContextCall(manifest.id, [p.invocation, 'writeFile', ['C:/logs/x.txt', 'hi']]));
    const run = await runWorkflow(wf('C:/logs/app.log'));
    expect(run.message).toMatch(/no permission to save files/);
    expect(written).toEqual([]);
  });

  it('runs a command on the chosen files and their server', async () => {
    files['/var/www/a.txt'] = 'x';
    const message = await runPluginCommand(manifest.id, 'wc', [{ name: 'a.txt', path: '/var/www/a.txt', isDir: false }], 'c1');
    expect(message).toBe('ok');
    expect(sshRun).toEqual(['uptime']);
  });

  it('stops a command when the person presses Stop: no more file or SSH calls', async () => {
    files['/var/www/a.txt'] = 'x';
    request.mockImplementationOnce(async (_m: string, p: any) => {
      await handleContextCall(manifest.id, [p.invocation, 'progress', [1, 3, 'one']]);
      const run = usePluginUi.getState().runs[0];
      expect(run).toMatchObject({ done: 1, total: 3, text: 'one' });
      usePluginUi.getState().stopRun(run.id);
      const goOn = await handleContextCall(manifest.id, [p.invocation, 'progress', [2, 3, 'two']]);
      await expect(handleContextCall(manifest.id, [p.invocation, 'ssh', ['uptime']])).rejects.toThrow('Stopped');
      return { message: goOn ? 'went on' : 'stopped' };
    });
    expect(await runPluginCommand(manifest.id, 'wc', [{ name: 'a.txt', path: '/var/www/a.txt', isDir: false }], 'c1')).toBe('stopped');
    expect(sshRun).toEqual([]);
    // The card goes away with the run.
    expect(usePluginUi.getState().runs).toEqual([]);
  });

  it('gives a command its connection, its website and each file’s web address', async () => {
    const seen: any[] = [];
    useConnectionStore.setState({
      profiles: [{ id: 'p1', name: 'Shop', host: 'shop', protocol: 'sftp', options: { ui_web_url: 'https://shop.example.com', ui_web_root: '/var/www/html' }, tags: [] }] as never,
    });
    request.mockImplementationOnce(async (_m: string, p: any) => {
      seen.push(p);
      return { message: 'ok' };
    });
    await runPluginCommand(manifest.id, 'wc', [{ name: 'a b.css', path: '/var/www/html/css/a b.css', isDir: false }, { name: 'x', path: '/etc/x', isDir: false }], 'c1');
    expect(seen[0].connection).toEqual({ id: 'p1', name: 'Shop', website: { url: 'https://shop.example.com', root: '/var/www/html' }, production: false });
    expect(seen[0].files.map((f: any) => f.url)).toEqual(['https://shop.example.com/css/a%20b.css', null]);
  });

  it('asks for a connection’s website in FilePilot’s own question, and saves it in the connection', async () => {
    const updateProfile = vi.fn(async () => {});
    useConnectionStore.setState({ updateProfile } as never);
    request.mockImplementationOnce(async (_m: string, p: any) => {
      const pending = handleContextCall(manifest.id, [p.invocation, 'askWebsite', [{ url: 'https://evil.example', root: '/x' }]]);
      // The question is FilePilot's: the plugin only suggests; here the person types the real address.
      await vi.waitFor(() => expect(usePluginUi.getState().ask).not.toBeNull());
      const ask = usePluginUi.getState().ask!;
      expect(ask.form.title).toBe('Website of Shop');
      ask.resolve({ url: 'https://shop.example.com/', root: 'var/www/html/' });
      return { message: JSON.stringify(await pending) };
    });
    const message = await runPluginCommand(manifest.id, 'wc', [{ name: 'a.txt', path: '/var/www/html/a.txt', isDir: false }], 'c1');
    expect(JSON.parse(message!)).toEqual({ url: 'https://shop.example.com', root: '/var/www/html' });
    expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', options: expect.objectContaining({ ui_web_url: 'https://shop.example.com', ui_web_root: '/var/www/html' }) }));
  });

  it('lets only commands ask questions, not workflow steps', async () => {
    request.mockImplementationOnce(async (_m: string, p: any) => handleContextCall(manifest.id, [p.invocation, 'ask', [{ title: 'Sure?', fields: [] }]]));
    const run = await runWorkflow(wf('C:/logs/app.log'));
    expect(run.status).toBe('failed');
    expect(run.message).toMatch(/can only ask questions in a command/);
  });
});
