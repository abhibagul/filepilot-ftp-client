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
});
