// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoked: Array<{ cmd: string; args: any }> = [];
const stored = new Map<string, string>();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    invoked.push({ cmd, args });
    if (cmd === 'plugin_store_get') return stored.get(args.key) ?? null;
    if (cmd === 'plugin_store_set') {
      if (args.value === null) stored.delete(args.key);
      else stored.set(args.key, args.value);
      return null;
    }
    if (cmd === 'plugin_store_keys') return [...stored.keys()];
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
const opened: string[] = [];
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async (u: string) => void opened.push(u)) }));
vi.mock('../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }), subscribe: () => () => {} } }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn() }));
const sent: Array<{ id: string; name: string; data: unknown }> = [];
vi.mock('../stores/pluginStore', async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, sendPluginEvent: (id: string, name: string, data: unknown) => sent.push({ id, name, data }) };
});

import { handleKitCall, forgetKitOf } from './pluginKitApi';
import { usePluginStore } from '../stores/pluginStore';
import { useModalStore } from '../stores/modalStore';
import { useThemeStore } from '../stores/themeStore';
import { useToastStore } from '../stores/toastStore';
import { stopAllEvents } from './pluginEvents';
import { cleanMarks } from './pluginFileMarks';
import { accentStyle } from '../components/plugins/panelMarkup';

const ID = 'com.ada.uptime';
const call = (method: string, ...args: unknown[]) => handleKitCall(ID, 'Uptime', ['files:read'], method, args);

beforeEach(() => {
  invoked.length = 0;
  stored.clear();
  sent.length = 0;
  opened.length = 0;
  stopAllEvents();
  usePluginStore.setState({
    plugins: [{ manifest: { id: ID, name: 'Uptime', version: '1.0.0', panels: [{ id: 'checks', title: 'Checks' }], contributes: { commands: [{ id: 'check', title: 'Check now' }] } }, enabled: true }] as never,
    statusItems: [],
    panelMeta: {},
    decorators: [],
  });
});

describe('the kit’s API', () => {
  it('confirm: FilePilot’s dialog, saying who asks; the answer and the box', async () => {
    const confirm = vi.spyOn(useModalStore.getState(), 'confirmWithCheckbox').mockResolvedValue({ ok: true, checked: true });
    expect(await call('uiConfirm', { title: 'Remove status?', text: 'Its history goes too', danger: true, confirmLabel: 'Remove', checkbox: 'Remove alerts' })).toEqual({ ok: true, checked: true });
    expect(confirm.mock.calls[0]).toEqual(['Remove status?', 'Its history goes too', { danger: true, confirmLabel: 'Remove', cancelLabel: undefined, checkbox: { label: 'Remove alerts', neutral: false }, source: 'Uptime' }]);
    confirm.mockRestore();
  });

  it('toast: words, the plugin’s name, and the button chosen comes back', async () => {
    const p = call('uiToast', { title: 'mail is down', text: 'No answer', tone: 'error', actions: [{ id: 'open', label: 'Open it' }] });
    const t = useToastStore.getState().toasts.at(-1)!;
    expect(t).toMatchObject({ message: 'No answer', title: 'mail is down', source: 'Uptime', type: 'error' });
    t.actions![0].onClick();
    useToastStore.getState().removeToast(t.id);
    expect(await p).toBe('open');
    // Closed without a choice: null.
    const q = call('uiToast', 'Saved');
    useToastStore.getState().removeToast(useToastStore.getState().toasts.at(-1)!.id);
    expect(await q).toBeNull();
  });

  it('links: http(s) and mailto only, one every 2 seconds', async () => {
    await expect(call('uiOpenLink', 'file:///etc/passwd')).rejects.toThrow(/http\(s\) and mailto/);
    await expect(call('uiOpenLink', 'javascript:alert(1)')).rejects.toThrow(/http\(s\) and mailto/);
    await call('uiOpenLink', 'https://status.example.com');
    await expect(call('uiOpenLink', 'https://example.com')).rejects.toThrow(/every 2 seconds/);
    expect(opened).toEqual(['https://status.example.com']);
  });

  it('storage: JSON by name, a fallback, removing, the names', async () => {
    await call('storageSet', 'checks', [{ url: 'https://a' }]);
    expect(await call('storageGet', 'checks')).toEqual([{ url: 'https://a' }]);
    expect(await call('storageGet', 'nope', { none: true })).toEqual({ none: true });
    expect(await call('storageGet', 'nope')).toBeNull();
    expect(await call('storageKeys')).toEqual(['checks']);
    await call('storageDelete', 'checks');
    expect(await call('storageKeys')).toEqual([]);
    expect(invoked.every((i) => i.args.pluginId === ID)).toBe(true);
  });

  it('a panel’s badge and title, for its own panels only', async () => {
    await call('panelMeta', 'checks', { badge: '3', tone: 'error' });
    await call('panelMeta', 'checks', { title: 'Uptime · 1 down' });
    expect(usePluginStore.getState().panelMeta[`${ID}:checks`]).toEqual({ badge: '3', tone: 'error', title: 'Uptime · 1 down' });
    await call('panelMeta', 'checks', { badge: 0 });
    expect(usePluginStore.getState().panelMeta[`${ID}:checks`].badge).toBeUndefined();
    await expect(call('panelMeta', 'other', { badge: 1 })).rejects.toThrow(/no panel “other”/);
  });

  it('the status bar: up to 3 items, each opening its panel or command; gone with the plugin', async () => {
    await call('statusSet', 'down', { text: '1 down', tone: 'error', icon: 'Activity', panel: 'checks' });
    await call('statusSet', 'down', { text: '2 down', tone: 'error', panel: 'checks' });
    await call('statusSet', 'b', { text: 'b', command: 'check' });
    await call('statusSet', 'c', { text: 'c' });
    await expect(call('statusSet', 'd', { text: 'd' })).rejects.toThrow(/at most 3/);
    await expect(call('statusSet', 'e', { text: 'e', panel: 'nope' })).rejects.toThrow(/no panel/);
    await expect(call('statusSet', 'e', { text: 'e', command: 'nope' })).rejects.toThrow(/no command/);
    expect(usePluginStore.getState().statusItems.map((i) => i.text)).toEqual(['2 down', 'b', 'c']);
    await call('decorationsOn');
    forgetKitOf(ID);
    expect(usePluginStore.getState().statusItems).toEqual([]);
    expect(usePluginStore.getState().decorators).toEqual([]);
  });

  it('events and file marks need what they show', async () => {
    await expect(handleKitCall(ID, 'Uptime', [], 'eventsOn', ['folder-changed'])).rejects.toThrow(/needs "files:read"/);
    await expect(handleKitCall(ID, 'Uptime', [], 'eventsOn', ['connection-opened'])).rejects.toThrow(/"files:read", "ssh" or "proxy"/);
    await expect(handleKitCall(ID, 'Uptime', [], 'decorationsOn', [])).rejects.toThrow(/needs "files:read"/);
    await expect(call('eventsOn', 'nope')).rejects.toThrow(/No event “nope”/);
    await call('eventsOn', 'theme-changed');
    useThemeStore.setState({ theme: useThemeStore.getState().theme === 'dark' ? 'light' : 'dark' });
    expect(sent).toEqual([{ id: ID, name: 'theme-changed', data: { theme: useThemeStore.getState().theme } }]);
  });

  it('file marks keep only files in the folder, with short words', () => {
    const marks = cleanMarks('p', [{ name: '.env', badge: 'secret-and-very-long', tone: 'info', tip: 'Holds passwords' }, { name: 'other', badge: 'x' }, { name: '.env', badge: '' }], new Set(['.env', 'a']));
    expect(marks).toEqual({ '.env': [{ pluginId: 'p', badge: 'secret-and-ver', tone: 'info', tip: 'Holds passwords' }] });
  });

  it('a plugin’s accent: the colour, readable text on it, a tint for what is chosen', () => {
    expect(accentStyle('#DC382C')).toEqual({ '--fp-accent': '#DC382C', '--fp-accent-on': '#ffffff', '--fp-accent-selected': 'color-mix(in srgb, #DC382C 16%, transparent)' });
    expect(accentStyle('#f5c542')!['--fp-accent-on']).toBe('#04131b');
    expect(accentStyle('red')).toBeUndefined();
    expect(accentStyle('#fff;background:url(x)')).toBeUndefined();
  });
});
