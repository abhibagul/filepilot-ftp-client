// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const ran = vi.fn();
vi.mock('../../lib/pluginCommands', () => ({ runCommandHere: (c: { id: string }) => ran(c.id) }));
// No Tauri here: the plugin store listens for the backend's events as it is imported.
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { usePluginStore } from '../../stores/pluginStore';
import { PluginShortcuts, currentShortcuts } from './PluginShortcuts';

const manifest = (id: string, name: string) => ({ id, name, version: '1.0.0', entry: 'index.js' });

describe('plugin shortcuts in the window', () => {
  let host: HTMLDivElement;
  let root: Root;
  const shown: string[] = [];
  const onShow = (e: Event) => shown.push(String((e as CustomEvent).detail));
  const press = (init: KeyboardEventInit, target: EventTarget = document.body) =>
    act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));

  beforeEach(() => {
    ran.mockClear();
    shown.length = 0;
    window.addEventListener('show-sidebar-section', onShow);
    usePluginStore.setState({
      plugins: [{ manifest: manifest('com.example.db', 'Database') }, { manifest: manifest('com.example.other', 'Other') }] as never,
      registeredCommands: [
        { pluginId: 'com.example.db', pluginName: 'Database', id: 'open-site-db', title: 'Open this site’s database', shortcut: 'Ctrl+Alt+D' },
        { pluginId: 'com.example.db', pluginName: 'Database', id: 'palette', title: 'Command palette?', shortcut: 'Ctrl+K' },
        { pluginId: 'com.example.other', pluginName: 'Other', id: 'mine', title: 'Mine', shortcut: 'ctrl+alt+d' },
      ] as never,
      registeredPanels: [{ pluginId: 'com.example.db', id: 'databases', title: 'Databases', shortcut: 'Alt+Shift+B' }] as never,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<PluginShortcuts />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.removeEventListener('show-sidebar-section', onShow);
    document.body.innerHTML = '';
  });

  it('a command’s key runs it on what is selected; a panel’s shows it', async () => {
    await press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true });
    expect(ran).toHaveBeenCalledWith('open-site-db');
    await press({ key: 'B', code: 'KeyB', altKey: true, shiftKey: true });
    expect(shown).toEqual(['panel:com.example.db:databases']);
  });

  it('FilePilot’s own keys and the first plugin to ask come first; the rest are told why', async () => {
    await press({ key: 'k', code: 'KeyK', ctrlKey: true });
    expect(ran).not.toHaveBeenCalled();
    const why = Object.fromEntries(currentShortcuts().map((s) => [s.id, s.taken]));
    expect(why).toEqual({ 'open-site-db': null, palette: 'FilePilot uses Ctrl+K', mine: 'Database uses Ctrl+Alt+D', databases: null });
  });

  it('leaves editors, terminals, dialogs and AltGr typing alone', async () => {
    const term = document.createElement('div');
    term.className = 'xterm';
    const inside = document.createElement('textarea');
    term.append(inside);
    document.body.append(term);
    await press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true }, inside);
    // AltGr+Q types @ on a German keyboard.
    await press({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    await press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true });
    expect(ran).not.toHaveBeenCalled();
    dialog.remove();
    // A key held down runs it once.
    await press({ key: 'd', code: 'KeyD', ctrlKey: true, altKey: true, repeat: true });
    expect(ran).not.toHaveBeenCalled();
  });
});
