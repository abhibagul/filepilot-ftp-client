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
