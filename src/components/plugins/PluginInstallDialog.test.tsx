// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

type Handler = (cmd: string, args: any) => unknown;
let handle: Handler = () => null;
const calls: Array<[string, any]> = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    calls.push([cmd, args]);
    return handle(cmd, args);
  }),
}));
// Listeners by event name. Hoisted with the mock: the plugin store listens as it is imported, before this file's
// own lines run.
const heard = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
const progress = (e: { payload: unknown }) => heard.get('plugin-install-progress')?.(e);
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    heard.set(name, fn);
    return () => {
      if (heard.get(name) === fn) heard.delete(name);
    };
  },
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.9.1' }));
vi.mock('../../lib/tauri-api', () => ({ getSetting: vi.fn(async () => null), saveSetting: vi.fn(async () => {}) }));

import { PluginInstallHost } from './PluginInstallDialog';
import { usePluginInstallStore } from '../../stores/pluginInstallStore';
import { usePluginCatalogStore } from '../../stores/pluginCatalogStore';
import { usePluginStore } from '../../stores/pluginStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useToastStore } from '../../stores/toastStore';
import { usePluginDetailsSection } from '../../stores/pluginDetailsSection';

const SHA = (c: string) => c.repeat(64);
const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'step', title: `Step ${i + 1}` }));
const cloudflare = {
  id: 'cf',
  name: 'Cloudflare',
  version: '1.1.1',
  author: 'FilePilot',
  description: 'Clear Cloudflare’s cache after you upload.',
  download: 'https://x/cf.zip',
  sha256: SHA('a'),
  size: 35817,
  verified: true,
  permissions: ['network', 'uploads'],
  permission_reasons: { network: 'To reach Cloudflare’s API with your token.' },
  features: [...steps(10), { kind: 'panel', title: 'Cloudflare' }, { kind: 'command', title: 'Clear from cache', where: ['file-menu'] }, { kind: 'command', title: 'Clear a site', where: ['palette'] }],
};
const torManifest = {
  id: 'tor',
  name: 'Tor',
  version: '1.0.1',
  permissions: ['network', 'programs', 'proxy'],
  panels: [{ id: 'tor', title: 'Tor' }],
  contributes: { steps: [{ id: 'new', title: 'Tor: new address' }] },
};
const tor = {
  id: 'tor',
  name: 'Tor',
  version: '1.1.0',
  download: 'https://x/tor.zip',
  sha256: SHA('b'),
  verified: true,
  permissions: ['network', 'programs', 'proxy'],
  features: [{ kind: 'step', title: 'Tor: new address' }, { kind: 'panel', title: 'Tor' }],
  changes: [
    { title: 'A new look', text: 'In Tor’s purple, with a map.' },
    { title: '', text: 'Notices when Tor stops.' },
  ],
};

let root: Root;
let host: HTMLDivElement;
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';
const button = (label: string | RegExp) => {
  const found = [...document.querySelectorAll('button')].find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent?.trim() ?? '')));
  if (!found) throw new Error(`No button "${label}" in: ${text()}`);
  return found as HTMLButtonElement;
};
const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLElement).click();
  });
};
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

beforeEach(() => {
  calls.length = 0;
  handle = () => null;
  usePluginInstallStore.setState({ single: null, updates: null });
  usePluginCatalogStore.setState({ busyId: null, autoUpdate: true, catalog: [], appVersion: '0.9.1' });
  useToastStore.setState({ toasts: [] });
  usePluginStore.setState({ plugins: [], registeredPanels: [], registeredSettings: [], initializePlugins: vi.fn(async () => {}) } as never);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<PluginInstallHost />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('installing from the catalogue', () => {
  it('shows what it adds and may do, then the steps with the download, then what to do first', async () => {
    let finish!: () => void;
    handle = (cmd) => (cmd === 'install_plugin_from_url' ? new Promise<void>((r) => (finish = r)) : null);
    (usePluginStore.getState().initializePlugins as any).mockImplementation(async () => {
      usePluginStore.setState({
        registeredPanels: [{ pluginId: 'cf', id: 'cloudflare', title: 'Cloudflare' }],
        registeredSettings: [{ pluginId: 'cf', key: 'token', label: 'API token', type: 'password', required: true }],
      } as never);
    });
    await act(async () => usePluginCatalogStore.getState().install(cloudflare as never));
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true');
    expect(text()).toContain('Install Cloudflare');
    expect(text()).toContain('1.1.1· by FilePilot· 35 KB');
    expect(text()).toContain('Reviewed by FilePilot');
    // Tiles: 10 workflow steps, a panel, a right-click item, a command; the steps listed.
    expect(text()).toContain('10workflow steps');
    expect(text()).toContain('1right-click item');
    expect(text()).toContain('Step 10');
    // Its own reason for the internet, FilePilot's words for the other; nothing risky.
    expect(text()).toContain('Connect to the internetTo reach Cloudflare’s API with your token.');
    expect(text()).toContain('Know which files you upload, delete or renamePaths, server and web addresses');
    // FilePilot's limit once, not its long description too.
    expect(text()).not.toContain('After such changes on servers');
    expect(text()).not.toContain('Higher risk');
    expect(text()).not.toContain('I trust where it came from');

    await click(button(/^Install$/));
    expect(calls.find(([c]) => c === 'install_plugin_from_url')?.[1]).toMatchObject({ pluginId: 'cf', sha256: SHA('a'), permissions: ['network', 'uploads'] });
    expect(text()).toContain('Installing Cloudflare…');
    await act(async () => progress({ payload: { pluginId: 'cf', step: 'download', received: 20000, total: 35817 } }));
    expect(text()).toContain('Downloading20 KB of 35 KB');
    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('14');
    // Another plugin's progress is not this one's.
    await act(async () => progress({ payload: { pluginId: 'other', step: 'install', received: 1, total: 1 } }));
    expect(text()).toContain('Downloading');
    await act(async () => progress({ payload: { pluginId: 'cf', step: 'check', received: 35817, total: 35817 } }));
    expect(text()).toContain('DownloadedChecking it is the catalogue’s copy');
    expect(usePluginCatalogStore.getState().busyId).toBe('cf');

    await act(async () => finish());
    await settle();
    expect(text()).toContain('Cloudflare is ready');
    expect(text()).toContain('Added 10 workflow steps, a panel, a right-click item and a command.');
    expect(text()).toContain('Set it upIt needs: API token.');
    expect(text()).toContain('Open Cloudflare');
    expect(text()).toContain('Use it in a workflow');
    expect(usePluginCatalogStore.getState().busyId).toBeNull();

    await click(button(/^Set it up/));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(useFileSystemStore.getState().tabs.some((t) => t.type === 'plugin-details' && t.pluginId === 'cf')).toBe(true);
    expect(usePluginDetailsSection.getState().wanted.cf).toBe('settings');
  });

  it('a failure stays in the dialog, at its step, with Try again', async () => {
    let tries = 0;
    handle = (cmd) => {
      if (cmd !== 'install_plugin_from_url') return null;
      tries++;
      if (tries === 1) throw new Error('The downloaded file does not match the catalogue (SHA-256 …). It was not installed.');
      return null;
    };
    await act(async () => usePluginInstallStore.getState().openEntry(cloudflare as never));
    await click(button(/^Install$/));
    await settle();
    expect(text()).toContain('Could not install Cloudflare');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('does not match the catalogue');
    await click(button(/Try again/));
    await settle();
    expect(tries).toBe(2);
    expect(text()).toContain('Cloudflare is ready');
  });

  it('hidden while it works: it carries on, and a toast says how it ended; a second install waits', async () => {
    let finish!: () => void;
    handle = (cmd) => (cmd === 'install_plugin_from_url' ? new Promise<void>((r) => (finish = r)) : null);
    await act(async () => usePluginInstallStore.getState().openEntry(cloudflare as never));
    await click(button(/^Install$/));
    await click(button('Hide'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => usePluginInstallStore.getState().openEntry(tor as never));
    expect(useToastStore.getState().toasts.map((t) => t.message)).toContain('Wait until Cloudflare is installed.');
    await act(async () => finish());
    await settle();
    expect(useToastStore.getState().toasts.map((t) => t.message)).toContain('Cloudflare installed.');
    expect(usePluginInstallStore.getState().single).toBeNull();
  });

  it('Escape closes it', async () => {
    await act(async () => usePluginInstallStore.getState().openEntry(cloudflare as never));
    await act(async () => {
      document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('updating', () => {
  beforeEach(() => {
    usePluginStore.setState({ plugins: [{ enabled: true, installed_sha256: SHA('c'), manifest: torManifest }] } as never);
  });

  it('what changed, nothing new asked, the same features; Update to 1.1.0', async () => {
    await act(async () => usePluginInstallStore.getState().openEntry(tor as never));
    expect(text()).toContain('Update Tor');
    expect(text()).toContain('1.0.11.1.0');
    expect(text()).toContain('What’s new');
    expect(text()).toContain('A new lookIn Tor’s purple, with a map.');
    expect(text()).toContain('Notices when Tor stops.');
    expect(text()).toContain('Asks for nothing newThe same as the version you have.');
    expect(text()).toContain('Already allowed:Connect to the internetOpen programs on this computerSend your connections through a proxy');
    expect(text()).toContain('No change: a workflow step and a panel, as before.');
    expect(text()).toContain('Update plugins by themselves');
    expect(button(/Update to 1\.1\.0/)).toBeTruthy();
    expect(calls.some(([c]) => c === 'preview_catalog_plugin')).toBe(false);
  });

  it('new permissions and features said; what changed read from its changelog when the catalogue does not say', async () => {
    handle = (cmd) => (cmd === 'preview_catalog_plugin' ? { changelog: '# Changes\n\n## 1.1.0\n\n- **Bridges** for blocked networks.\n\n## 1.0.1\n\n- Old.\n' } : null);
    const more = { ...tor, changes: undefined, permissions: [...tor.permissions, 'ssh'], features: [...tor.features, { kind: 'step', title: 'Tor: check it is on' }] };
    await act(async () => usePluginInstallStore.getState().openEntry(more as never));
    await settle();
    expect(text()).toContain('BridgesFor blocked networks.');
    expect(text()).not.toContain('Old.');
    expect(text()).toContain('This update asks for more than the version you have.');
    expect(text()).toContain('Run commands on the server you run it onNewHigher risk');
    expect(text()).toContain('New:Tor: check it is on');
  });
});

describe('installing from a folder', () => {
  it('not reviewed: a warning, its path, and Install anyway only once you say you trust it', async () => {
    handle = () => null;
    await act(async () =>
      usePluginInstallStore
        .getState()
        .openFolder({ id: 'dh', name: 'Deploy helper', version: '0.3.0', permissions: ['ssh'], permission_reasons: { ssh: 'To run the deploy script.' } } as never, 'D:\\plugins\\deploy-helper'),
    );
    expect(text()).toContain('Install Deploy helper');
    expect(text()).toContain('Not reviewed');
    expect(text()).toContain('FilePilot’s maintainers have not looked at this plugin.');
    expect(text()).toContain('D:\\plugins\\deploy-helper');
    expect(text()).toContain('Run commands on the server you run it onHigher riskTo run the deploy script.Only on the server it is given');
    const install = button('Install anyway');
    expect(install.disabled).toBe(true);
    await click(install);
    expect(calls.some(([c]) => c === 'install_plugin')).toBe(false);
    await click(document.querySelector('footer input[type="checkbox"]')!);
    expect(button('Install anyway').disabled).toBe(false);
    await click(button('Install anyway'));
    await settle();
    expect(calls.find(([c]) => c === 'install_plugin')?.[1]).toEqual({ srcPath: 'D:\\plugins\\deploy-helper' });
    expect(text()).toContain('Deploy helper is ready');
  });
});

describe('the list of updates', () => {
  beforeEach(() => {
    usePluginStore.setState({
      plugins: [
        { enabled: true, installed_sha256: SHA('1'), manifest: { id: 'a', name: 'Alpha', version: '1.0.0', permissions: [] } },
        { enabled: true, installed_sha256: SHA('2'), manifest: { id: 'b', name: 'Beta', version: '1.0.0', permissions: [] } },
        { enabled: true, installed_sha256: SHA('3'), manifest: { id: 'c', name: 'Gamma', version: '2.0.0', permissions: [] } },
      ],
    } as never);
    usePluginCatalogStore.setState({
      catalog: [
        { id: 'a', name: 'Alpha', version: '1.1.0', download: 'https://x/a.zip', sha256: SHA('4'), permissions: [], changes: [{ title: 'Faster', text: 'Twice as fast.' }] },
        { id: 'b', name: 'Beta', version: '1.1.0', download: 'https://x/b.zip', sha256: SHA('5'), permissions: ['ssh'] },
        { id: 'c', name: 'Gamma', version: '2.0.0', download: 'https://x/c.zip', sha256: SHA('6'), permissions: [] },
      ],
    } as never);
  });

  it('those that ask for more wait to be reviewed; the others update one after the other', async () => {
    await act(async () => usePluginCatalogStore.getState().updateAll());
    expect(text()).toContain('3 plugin updates');
    expect(text()).toContain('2 are ready. One asks for more, so it waits for you.');
    expect(text()).toContain('Faster: Twice as fast.');
    expect(text()).toContain('Gamma2.0.0New build');
    expect(text()).toContain('Asks for more');
    const boxes = [...document.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
    // Leave one out, and back in.
    await click(boxes[2]);
    expect(button('Update 1')).toBeTruthy();
    await click(document.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')[2]);
    await click(button('Update both'));
    await settle();
    expect(calls.filter(([c]) => c === 'install_plugin_from_url').map(([, a]) => a.pluginId)).toEqual(['a', 'c']);
    expect(usePluginStore.getState().initializePlugins).toHaveBeenCalledTimes(1);
    expect(text()).toContain('2 updated.');
    await click(button('Done'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('Review opens the one that asks for more on its own', async () => {
    await act(async () => usePluginInstallStore.getState().openUpdates());
    await click(button('Review'));
    expect(text()).toContain('Update Beta');
    expect(text()).toContain('Run commands on the server you run it onNewHigher risk');
  });
});
