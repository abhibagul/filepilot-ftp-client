import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildWorkerSource, describeAbilities } from './pluginHost';

/** Run a plugin's worker script in a bare context shaped like a worker. */
function runWorker(code: string, permissions: string[]) {
  const messages: any[] = [];
  const ctx: Record<string, unknown> = {
    fetch: () => 'network!',
    XMLHttpRequest: function () {},
    WebSocket: function () {},
    indexedDB: {},
    Uint8Array,
    Promise,
    Error,
    Object,
    JSON,
    String,
    Map,
    Set,
    Array,
    Number,
    Date,
    Math,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
  };
  ctx.self = ctx;
  ctx.postMessage = (m: unknown) => messages.push(m);
  vm.createContext(ctx);
  vm.runInContext(buildWorkerSource(code, permissions), ctx);
  return { messages, ctx };
}

describe('plugin worker', () => {
  it('removes internet access unless the plugin asks for it', () => {
    const probe = 'FilePilotAPI.log("info", [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof indexedDB].join(","));';
    const without = runWorker(probe, []);
    expect(without.messages.find((m) => m.type === 'log')?.message).toBe('undefined,undefined,undefined,undefined');
    const withNet = runWorker(probe, ['network']);
    expect(withNet.messages.find((m) => m.type === 'log')?.message).toBe('function,function,function,undefined');
  });

  it('reports registrations and finishes loading', () => {
    const { messages } = runWorker(
      `FilePilotAPI.registerProtocol("demo", { listDir: async () => [] });
       FilePilotAPI.registerPanel("p", { title: "Panel", render: () => "<b>hi</b>" });`,
      []
    );
    expect(messages.map((m) => m.type)).toEqual(['registerProtocol', 'registerPanel', 'ready']);
    expect(messages[0].scheme).toBe('demo');
  });

  it('sends settings with their hints, and answers for choices and the Test', async () => {
    const { messages, ctx } = runWorker(
      `FilePilotAPI.registerSetting("token", { label: "API token", type: "password", required: true, help: "From the dashboard", link: { label: "Create one", url: "https://example.com/t" } });
       FilePilotAPI.registerSetting("site", { label: "Site", type: "select", options: async () => [{ value: "a1", label: "example.com" }, "b2"] });
       FilePilotAPI.registerCheck(async () => ({ ok: false, message: "Token refused", details: ["401"] }));`,
      ['network']
    );
    const token = messages.find((m) => m.type === 'registerSetting' && m.setting.key === 'token').setting;
    expect(token).toMatchObject({ label: 'API token', type: 'password', required: true, help: 'From the dashboard', link: { label: 'Create one', url: 'https://example.com/t' }, dynamicOptions: false });
    expect(messages.find((m) => m.type === 'registerSetting' && m.setting.key === 'site').setting.dynamicOptions).toBe(true);
    expect(messages.some((m) => m.type === 'registerCheck')).toBe(true);
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      await (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'request', id, method, params } });
      return messages.find((m) => m.type === 'response' && m.id === id);
    };
    expect((await ask(1, 'setting_options', { key: 'site' })).value).toEqual([
      { value: 'a1', label: 'example.com' },
      { value: 'b2', label: 'b2' },
    ]);
    expect((await ask(2, 'check_run', {})).value).toEqual({ ok: false, message: 'Token refused', details: ['401'] });
  });

  it('hears about uploads only with the permission', async () => {
    const code = `FilePilotAPI.onUpload(async (files) => 'Got ' + files.length);`;
    const { messages, ctx } = runWorker(code, ['uploads']);
    expect(messages.some((m) => m.type === 'registerUploads')).toBe(true);
    await (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'request', id: 7, method: 'uploads_done', params: { files: [{ path: '/a' }, { path: '/b' }] } } });
    expect(messages.find((m) => m.type === 'response' && m.id === 7).value).toEqual({ message: 'Got 2' });
  });

  it('keeps each connection made with open() apart, gives it ssh, and runs its banner buttons', async () => {
    const code = `FilePilotAPI.registerProtocol("box", {
      async open(config, conn) {
        const name = config.options.container;
        return {
          capabilities: { can_rename: true },
          banner: { text: 'Inside ' + name, tone: 'warn', actions: [{ id: 'restart', label: 'Restart ' + name }] },
          async listDir(path) { return [{ name: name + path, path, entry_type: 'file', size: 1, modified: null }]; },
          async onAction(id) { return id + ' ' + (await conn.ssh('docker restart ' + name)); },
          close() { FilePilotAPI.log('info', 'closed ' + name); },
        };
      },
    });`;
    const { messages, ctx } = runWorker(code, ['ssh']);
    const send = (id: number, method: string, params: Record<string, unknown>) =>
      (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'request', id, method, params } });
    const reply = (id: number) => messages.find((m) => m.type === 'response' && m.id === id);
    await send(1, 'connect', { session: 's1', options: { container: 'web' } });
    await send(2, 'connect', { session: 's2', options: { container: 'db' } });
    expect(reply(1).value).toEqual({
      capabilities: { can_rename: true },
      banner: { text: 'Inside web', tone: 'warn', actions: [{ id: 'restart', label: 'Restart web', confirm: undefined }] },
    });
    await send(3, 'list_dir', { session: 's2', path: '/etc' });
    expect(reply(3).value[0].name).toBe('db/etc');
    await send(4, 'list_dir', { session: 'nope', path: '/' });
    expect(reply(4)).toMatchObject({ ok: false, error: 'This connection is closed' });
    // conn.ssh asks FilePilot with the connection's session.
    const action = send(5, 'connection_action', { session: 's1', action: 'restart' });
    await new Promise((r) => setTimeout(r, 0));
    const call = messages.find((m) => m.type === 'call' && m.method === 'connectionSsh');
    expect(call.args).toEqual(['s1', 'docker restart web']);
    await (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'result', id: call.id, ok: true, value: 'web' } });
    await action;
    expect(reply(5).value).toEqual({ message: 'restart web', banner: undefined });
    await send(6, 'disconnect', { session: 's1' });
    expect(messages.some((m) => m.type === 'log' && m.message === 'closed web')).toBe(true);
    await send(7, 'list_dir', { session: 's1', path: '/' });
    expect(reply(7).ok).toBe(false);
  });

  it('does not use eval for plugin code', () => {
    const src = buildWorkerSource('/* plugin */', []);
    expect(src).not.toMatch(/new Function|\beval\(/);
    expect(src).toContain('/* plugin */');
  });

  it('describes what a plugin can do', () => {
    expect(
      describeAbilities({
        id: 'x',
        name: 'X',
        protocol: { scheme: 'vault', name: 'Vault' },
        panels: [{ id: 'p', title: 'Stats' }],
        permissions: ['network', 'unknown'],
      })
    ).toEqual(['Add Vault connections (vault://)', 'Add the “Stats” panel', 'Connect to the internet']);
    expect(describeAbilities({ id: 'y', name: 'Y' })).toEqual(['No internet access']);
  });

  it('network connections: written as bytes, read buffered (a line, exact bytes, up to a delimiter, the end)', async () => {
    const code = `(async () => {
      const s = await FilePilotAPI.net.connect({ host: 'redis.example.com', port: 6380, tls: true });
      await s.write('PING\\r\\n');
      await s.write(new Uint8Array([1, 2, 255]));
      const line = await s.readLine();
      const two = await s.readExact(2);
      const until = await s.readUntil('END');
      const rest = await s.read();
      const after = await s.read();
      FilePilotAPI.log('info', JSON.stringify([s.remote, line, Array.from(two), new TextDecoder().decode(until), rest === null ? 'closed' : Array.from(rest), after]));
      await s.close();
    })();`;
    const { messages, ctx } = runWorker(code, ['sockets']);
    const chunks = ['+PO', 'NG\r\nAB', 'xyzEND', 'tail'];
    const written: number[][] = [];
    const answer = (id: number, value: unknown) => (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'result', id, ok: true, value } });
    for (let round = 0; round < 40; round++) {
      await new Promise((r) => setTimeout(r, 0));
      for (const m of messages.filter((x) => x.type === 'call' && !x.done)) {
        m.done = true;
        if (m.method === 'netConnect') {
          expect(m.args[0]).toEqual({ host: 'redis.example.com', port: 6380, tls: true });
          await answer(m.id, { id: 'n1', remote: 'redis.example.com:6380', tls: true, tunnel: false, production: false });
        } else if (m.method === 'netWrite') {
          written.push(Array.from(Buffer.from(m.args[1], 'base64')));
          await answer(m.id, 1);
        } else if (m.method === 'netRead') {
          const c = chunks.shift();
          await answer(m.id, c === undefined ? { data: '', closed: true } : { data: Buffer.from(c).toString('base64'), closed: false });
        } else if (m.method === 'netClose') await answer(m.id, null);
      }
      if (messages.some((x) => x.type === 'log')) break;
    }
    expect(written).toEqual([[...Buffer.from('PING\r\n')], [1, 2, 255]]);
    const log = JSON.parse(messages.find((m) => m.type === 'log').message);
    expect(log).toEqual(['redis.example.com:6380', '+PONG', [65, 66], 'xyzEND', [...Buffer.from('tail')], null]);
  });

  it('the kit: ui, storage, badges, the status bar, events, file marks, and parts’ data from render()', async () => {
    const code = `
      FilePilotAPI.registerPanel('checks', { render: () => ({ html: '<fp-tree data-tree="t"></fp-tree>', trees: { t: [{ id: 'a', label: 'A' }] }, charts: { c: { type: 'line' } }, nope: 1 }),
        onAction: (a) => (a === 'save' ? { toast: { text: 'Saved', tone: 'ok' } } : undefined) });
      FilePilotAPI.events.on('theme-changed', (d) => FilePilotAPI.log('info', 'theme ' + d.theme));
      FilePilotAPI.registerDecorations(({ files }) => files.filter((f) => f.name.endsWith('.env')).map((f) => ({ name: f.name, badge: 'secret', tone: 'info' })));
      (async () => {
        const ok = await FilePilotAPI.ui.confirm({ title: 'Remove?', danger: true });
        await FilePilotAPI.storage.set('checks', [1, 2]);
        await FilePilotAPI.storage.set('gone', undefined);
        const back = await FilePilotAPI.storage.get('missing', 'fallback');
        await FilePilotAPI.panel('checks').setBadge(3, 'error');
        await FilePilotAPI.statusBar.set('down', { text: '1 down', tone: 'error', panel: 'checks' });
        FilePilotAPI.log('info', JSON.stringify([ok, back]));
      })();`;
    const { messages, ctx } = runWorker(code, ['files:read']);
    const calls: { method: string; args: unknown[] }[] = [];
    const answer = (id: number, value: unknown) => (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'result', id, ok: true, value } });
    for (let round = 0; round < 20; round++) {
      await new Promise((r) => setTimeout(r, 0));
      for (const m of messages.filter((x) => x.type === 'call' && !x.done)) {
        m.done = true;
        calls.push({ method: m.method, args: m.args });
        await answer(m.id, m.method === 'uiConfirm' ? { ok: true, checked: false } : m.method === 'storageGet' ? 'fallback' : null);
      }
      if (messages.some((x) => x.type === 'log' && x.message.startsWith('['))) break;
    }
    expect(calls.map((c) => c.method)).toEqual(['eventsOn', 'decorationsOn', 'uiConfirm', 'storageSet', 'storageDelete', 'storageGet', 'panelMeta', 'statusSet']);
    expect(calls.find((c) => c.method === 'storageSet')!.args).toEqual(['checks', [1, 2]]);
    expect(calls.find((c) => c.method === 'storageGet')!.args).toEqual(['missing', 'fallback']);
    expect(calls.find((c) => c.method === 'panelMeta')!.args).toEqual(['checks', { badge: '3', tone: 'error' }]);
    expect(messages.find((m) => m.type === 'log' && m.message.startsWith('[')).message).toBe('[{"ok":true,"checked":false},"fallback"]');
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      await (ctx.onmessage as (e: unknown) => Promise<void>)({ data: { type: 'request', id, method, params } });
      return messages.find((m) => m.type === 'response' && m.id === id);
    };
    // render()'s parts' data comes back as plain data; what is not a part does not.
    const drawn = (await ask(101, 'panel_render', { id: 'checks' })).value;
    expect(drawn.trees).toEqual({ t: [{ id: 'a', label: 'A' }] });
    expect(drawn.charts).toEqual({ c: { type: 'line' } });
    expect(drawn.nope).toBeUndefined();
    expect((await ask(102, 'panel_action', { id: 'checks', action: 'save', values: {} })).value).toEqual({ rerender: true, toast: { text: 'Saved', tone: 'ok' } });
    // The app's events reach the listener; the file list asks for marks.
    await ask(103, 'app_event', { name: 'theme-changed', data: { theme: 'light' } });
    expect(messages.some((m) => m.type === 'log' && m.message === 'theme light')).toBe(true);
    expect((await ask(104, 'decorate', { path: '/srv', files: [{ name: '.env' }, { name: 'a.php' }] })).value).toEqual([{ name: '.env', badge: 'secret', tone: 'info' }]);
  });

  it('while inspected, a call says where in the plugin’s own code it was made', async () => {
    const code = ['// line 1', 'async function save() {', "  await FilePilotAPI.getSetting('token');", '}', "FilePilotAPI.registerPanel('p', { render: () => '', onAction: () => save() });"].join('\n');
    const { messages, ctx } = runWorker(code, []);
    const send = (data: unknown) => (ctx.onmessage as (e: unknown) => Promise<void>)({ data });
    void send({ type: 'request', id: 1, method: 'panel_action', params: { id: 'p', action: 'go', values: {} } });
    await new Promise((r) => setTimeout(r, 0));
    expect(messages.find((m) => m.type === 'call').at).toBeUndefined();
    await send({ type: 'request', id: 2, method: 'inspect', params: { on: true } });
    void send({ type: 'request', id: 3, method: 'panel_action', params: { id: 'p', action: 'go', values: {} } });
    await new Promise((r) => setTimeout(r, 0));
    const call = messages.filter((m) => m.type === 'call').at(-1);
    expect(call.method).toBe('getSetting');
    expect(call.at[0]).toBe('save  line 3');
  });
});
