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
    if (cmd === 'plugin_page')
      return { readme: '# Example tools\n\nDoes **useful** things.\n\n## Setup\n\nFill in the token. [Website](https://example.com)\n\n![tracker](https://evil.example/x.png)', changelog: '## 2.0.0\n- Faster pings' };
    if (cmd === 'preview_catalog_plugin')
      return {
        manifest: {
          id: 'com.example.new',
          name: 'Brand new',
          version: '1.0.0',
          permissions: [],
          contributes: { steps: [{ id: 'hello', title: 'Say hello', changes: false, fields: [{ key: 'who', label: 'Who', type: 'text', help: 'A name' }] }] },
        },
        readme: null,
      };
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
import { renderMarkdown } from './Markdown';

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
        {
          manifest: {
            id: 'com.example.tools',
            name: 'Example tools',
            version: '1.0.0',
            description: 'Handy tools',
            permissions: ['network'],
            contributes: { commands: [{ id: 'ping', title: 'Ping these files', where: ['file-menu', 'toolbar'], files: '*.html' }] },
          },
          enabled: true,
        },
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

  it('shows a plugin’s page: summary card, then one section at a time', async () => {
    await render(<PluginDetailsTabPane pluginId="com.example.tools" />);
    const open = async (label: string) => act(async () => button(label).click());
    // Summary card: actions, review, and what it adds, may do and needs.
    expect(button('Update to 2.0.0')).toBeTruthy();
    expect(text()).toContain('Reviewed');
    expect(host.querySelector('[aria-label="Remove"]')).toBeTruthy();
    expect(text()).toContain('1 command');
    expect(text()).toContain('Use the internet');
    // Overview: its README, without its title or anything from the internet.
    expect(host.querySelector('.fp-markdown h1')).toBeNull();
    expect(Array.from(host.querySelectorAll('.fp-markdown h2')).map((h) => h.textContent)).toContain('Setup');
    expect(host.querySelector('.fp-markdown strong')?.textContent).toBe('useful');
    expect(host.querySelector('.fp-markdown img')).toBeNull();
    await open('Features');
    expect(text()).toContain('Ping these files');
    expect(text()).toContain('Toolbar');
    expect(text()).toContain('*.html');
    await open('Permissions');
    expect(text()).toContain('Connect to the internet');
    expect(text()).toContain('It can never');
    expect(text()).toContain('See your passwords or saved connections');
    await open('Settings');
    expect(text()).toContain('API token');
    await open('Activity');
    expect(text()).toContain('pinged');
    await open('What’s new');
    expect(text()).toContain('Faster pings');
    await open('Details');
    expect(text()).toContain('com.example.tools');
    expect(text()).toContain('In the catalogue');
  });

  it('keeps a compact header with the actions once the summary card scrolls away', async () => {
    let report: (visible: boolean) => void = () => {};
    const Real = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        report = (visible) => cb([{ isIntersecting: visible }]);
      }
      observe() {}
      disconnect() {}
    };
    try {
      await render(<PluginDetailsTabPane pluginId="com.example.tools" />);
      const updates = () => Array.from(host.querySelectorAll('button')).filter((b) => b.textContent?.includes('Update to 2.0.0')).length;
      expect(updates()).toBe(1);
      await act(async () => report(false));
      // The card's actions, and the same in the header that stays on top.
      expect(updates()).toBe(2);
      expect(host.querySelector('[aria-hidden="false"]')?.textContent).toContain('Example tools');
      await act(async () => report(true));
      expect(updates()).toBe(1);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = Real;
    }
  });

  it('shows a catalogue plugin that is not installed, from its release zip', async () => {
    await render(<PluginDetailsTabPane pluginId="com.example.new" />);
    expect(text()).toContain('Brand new');
    expect(text()).toContain('Not reviewed');
    expect(button('Install')).toBeTruthy();
    expect(text()).toContain('Nothing extra');
    expect(text()).not.toContain('Activity');
    // No README: its description instead.
    expect(text()).toContain('Not installed yet');
    // What it adds, from the manifest in its zip: one line each, opened for more.
    await act(async () => button('Features').click());
    expect(text()).toContain('Say hello');
    expect(text()).toContain('Only looks');
    expect(text()).not.toContain('Asks for: Who');
    const row = Array.from(host.querySelectorAll('[role="button"]')).find((el) => el.textContent?.includes('Say hello')) as HTMLElement;
    await act(async () => row.click());
    expect(text()).toContain('Asks for: Who');
    expect(text()).toContain('Runs in test runs too');
    await act(async () => button('Permissions').click());
    expect(text()).toContain('Needs no extra permission');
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

  it('renders READMEs safely: HTML stays text, images become their description', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n![A diagram](https://x/y.png)\n\n[Docs](https://example.com)\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<img');
    expect(html).toContain('[A diagram]');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('<table>');
  });
});
