// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const catalogue = {
  url: 'https://example.com/registry.json',
  plugins: [
    { id: 'com.example.tools', name: 'Example tools', version: '2.0.0', download: 'https://x/t.zip', sha256: 'a'.repeat(64), description: 'Handy tools', permissions: ['network'], adds: ['Workflow step “Ping”'], verified: true },
    { id: 'com.example.new', name: 'Brand new', version: '1.0.0', download: 'https://x/n.zip', sha256: 'b'.repeat(64), description: 'Not installed yet' },
  ],
};

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'fetch_plugin_registry') return catalogue;
    if (cmd === 'get_setting') return null;
    return null;
  }),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.5.0' }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => {} }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { usePluginStore } from '../../stores/pluginStore';
import { usePluginCatalogStore } from '../../stores/pluginCatalogStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { PluginsView } from './PluginsView';
import { PluginDetailsTabPane } from './PluginDetailsTabPane';
import { Sidebar } from '../layout/Sidebar';

let root: Root;
let host: HTMLDivElement;
const render = async (node: React.ReactNode) => {
  await act(async () => root.render(node));
  // Let the catalogue load and effects settle.
  await act(async () => new Promise((r) => setTimeout(r, 20)));
};
const text = () => host.textContent ?? '';
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(label) || b.getAttribute('aria-label') === label) as HTMLButtonElement;

describe('plugins in the sidebar', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    usePluginStore.setState({
      plugins: [
        { manifest: { id: 'com.example.tools', name: 'Example tools', version: '1.0.0', description: 'Handy tools', permissions: ['network'] }, enabled: true },
        { manifest: { id: 'local.mine', name: 'My plugin', version: '0.1.0', permissions: [] }, enabled: true, dev: 'C:/dev/mine' },
      ],
      registeredPanels: [{ pluginId: 'com.example.tools', id: 'stats', title: 'Stats', icon: 'BarChart3' }],
      registeredSettings: [{ pluginId: 'com.example.tools', key: 'token', label: 'API token', type: 'password' }],
      loadErrors: { 'local.mine': 'index.js: SyntaxError' },
      logs: { 'com.example.tools': [{ at: new Date().toISOString(), level: 'info', message: 'pinged' }] },
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('lists installed plugins and the catalogue, with updates and problems', async () => {
    await render(<PluginsView />);
    expect(text()).toContain('Installed');
    expect(text()).toContain('Example tools');
    expect(text()).toContain('My plugin');
    expect(text()).toContain('Dev');
    // Installed plugins are not offered again; the others are.
    expect(text()).toContain('Brand new');
    expect(host.querySelectorAll('[aria-label="Install Example tools"]')).toHaveLength(0);
    expect(button('Install Brand new')).toBeTruthy();
    // 1.0.0 installed, 2.0.0 in the catalogue.
    expect(text()).toContain('Update 1 plugin');
    expect(host.querySelector('[aria-label="Not running"]')).toBeTruthy();
    expect(usePluginCatalogStore.getState().source).toBe(catalogue.url);
  });

  it('finds plugins by what they are', async () => {
    await render(<PluginsView />);
    const search = host.querySelector('input[type="search"]') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(search, 'handy');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(text()).toContain('Example tools');
    expect(text()).not.toContain('My plugin');
    expect(text()).not.toContain('Brand new');
  });

  it('opens a plugin in a details tab', async () => {
    await render(<PluginsView />);
    await act(async () => button('Example tools').click());
    const tab = useFileSystemStore.getState().tabs.find((t) => t.type === 'plugin-details');
    expect(tab?.pluginId).toBe('com.example.tools');
    expect(tab?.title).toBe('Example tools');
  });

  it('shows a plugin’s page: update, panels, settings and log', async () => {
    await render(<PluginDetailsTabPane pluginId="com.example.tools" />);
    expect(text()).toContain('Update to 2.0.0');
    expect(text()).toContain('Reviewed');
    expect(text()).toContain('Connect to the internet');
    expect(text()).toContain('Stats');
    await act(async () => button('Settings').click());
    expect(text()).toContain('API token');
    await act(async () => button('Log').click());
    expect(text()).toContain('pinged');
  });

  it('shows a catalogue plugin that is not installed, with Install', async () => {
    await render(<PluginDetailsTabPane pluginId="com.example.new" />);
    expect(text()).toContain('Brand new');
    expect(button('Install')).toBeTruthy();
    expect(text()).not.toContain('Log');
  });

  it('gives each plugin panel a button in the activity bar, opening in the side panel', async () => {
    localStorage.setItem('filepilot_sidebar', JSON.stringify({ section: 'plugins', open: true, width: 300 }));
    const noop = () => {};
    await render(<Sidebar onConnect={noop} onSettings={noop} onShortcuts={noop} onMigrate={noop} />);
    const aside = host.querySelector('#sidebar-panel') as HTMLElement;
    expect(aside.getAttribute('aria-label')).toBe('Plugins');
    expect(aside.style.width).toBe('300px');
    await act(async () => button('Stats').click());
    expect(host.querySelector('#sidebar-panel')?.getAttribute('aria-label')).toBe('Stats');
    expect(button('Open Stats in a tab')).toBeTruthy();
    await act(async () => button('Open Stats in a tab').click());
    expect(useFileSystemStore.getState().tabs.some((t) => t.type === 'plugin-panel' && t.pluginPanelId === 'stats')).toBe(true);
    // The choice is kept, panel included.
    expect(JSON.parse(localStorage.getItem('filepilot_sidebar')!).section).toBe('panel:com.example.tools:stats');
    // Arrow keys on the edge resize it.
    const edge = host.querySelector('[aria-label="Resize the side panel"]') as HTMLElement;
    await act(async () => edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect((host.querySelector('#sidebar-panel') as HTMLElement).style.width).toBe('316px');
  });
});
