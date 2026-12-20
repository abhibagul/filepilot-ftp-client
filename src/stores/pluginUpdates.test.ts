import { beforeEach, describe, expect, it, vi } from 'vitest';

const installed: { id: string; sha256: string }[] = [];
const saved: Record<string, string> = {};
let catalog: any[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    if (cmd === 'fetch_plugin_registry') return { url: 'http://127.0.0.1:8787/registry.json', plugins: catalog };
    if (cmd === 'install_plugin_from_url') installed.push({ id: args.pluginId, sha256: args.sha256 });
    return null;
  }),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.7.0' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/tauri-api', () => ({
  getSetting: vi.fn(async (k: string) => saved[k] ?? null),
  saveSetting: vi.fn(async (k: string, v: string) => void (saved[k] = v)),
}));

import { updateKind, updateLabel, usePluginCatalogStore } from './pluginCatalogStore';
import { usePluginStore } from './pluginStore';

const entry = (id: string, version: string, sha: string, permissions: string[] = []) => ({ id, name: id, version, download: `https://x/${id}.zip`, sha256: sha, permissions });
const plugin = (id: string, version: string, sha?: string, extra: Record<string, unknown> = {}) => ({
  enabled: true,
  installed_sha256: sha,
  manifest: { id, name: id, version, permissions: ['network'] },
  ...extra,
});

describe('plugin updates', () => {
  beforeEach(() => {
    installed.length = 0;
    for (const k of Object.keys(saved)) delete saved[k];
    usePluginStore.setState({
      isLoaded: true,
      initializePlugins: vi.fn(async () => {}),
      plugins: [plugin('cf', '1.1.0', 'a'.repeat(64)), plugin('chat', '1.0.0', 'b'.repeat(64)), plugin('img', '1.0.0', 'c'.repeat(64)), plugin('dev', '1.0.0', undefined, { dev: 'D:/dev' })] as never,
    });
  });

  it('sees a newer version, or a new build of the same version', () => {
    expect(updateKind(entry('cf', '1.1.0', 'a'.repeat(64)) as never)).toBeNull();
    expect(updateKind(entry('cf', '1.1.0', 'f'.repeat(64)) as never)).toBe('build');
    expect(updateLabel(entry('cf', '1.1.0', 'f'.repeat(64)) as never)).toBe('Update (new build of 1.1.0)');
    expect(updateKind(entry('chat', '1.1.0', 'b'.repeat(64)) as never)).toBe('version');
    expect(updateKind(entry('chat', '0.9.0', 'f'.repeat(64)) as never)).toBeNull();
    // A plugin loaded from its folder is not updated from the catalogue.
    expect(updateKind(entry('dev', '2.0.0', 'f'.repeat(64)) as never)).toBeNull();
  });

  it('installs updates by itself, but not those asking for more, and not when turned off', async () => {
    catalog = [entry('cf', '1.1.0', 'f'.repeat(64), ['network']), entry('chat', '1.1.0', 'e'.repeat(64), ['network']), entry('img', '1.1.0', 'd'.repeat(64), ['network', 'ssh'])];
    await usePluginCatalogStore.getState().checkForUpdates();
    expect(installed.map((i) => i.id)).toEqual(['cf', 'chat']);
    expect(usePluginStore.getState().initializePlugins).toHaveBeenCalledTimes(1);

    installed.length = 0;
    await usePluginCatalogStore.getState().setAutoUpdate(false);
    expect(saved.plugin_auto_update).toBe('false');
    await usePluginCatalogStore.getState().checkForUpdates();
    expect(installed).toEqual([]);
    expect(usePluginCatalogStore.getState().autoUpdate).toBe(false);
  });
});
