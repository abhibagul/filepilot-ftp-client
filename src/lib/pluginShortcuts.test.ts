import { describe, expect, it } from 'vitest';
import { appShortcuts, normalizeShortcut, resolveShortcuts, shortcutOfEvent, shortcutLabel } from './pluginShortcuts';

const ev = (key: string, code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean; altGraph?: boolean } = {}) => ({
  key,
  code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: !!mods.meta,
  getModifierState: (k: string) => k === 'AltGraph' && !!mods.altGraph,
});

describe('plugin shortcuts', () => {
  it('reads what a manifest says, in one form', () => {
    expect(normalizeShortcut('Ctrl+Alt+D')).toBe('ctrl+alt+d');
    expect(normalizeShortcut('shift + alt + ctrl + d')).toBe('ctrl+alt+shift+d');
    expect(normalizeShortcut('Cmd+Shift+9')).toBe('ctrl+shift+9');
    expect(normalizeShortcut('F7')).toBe('f7');
    expect(normalizeShortcut('Alt+,')).toBe('alt+,');
  });

  it('never takes typing: a modifier is needed, F-keys excepted', () => {
    for (const bad of ['d', 'Shift+D', 'Ctrl', 'Ctrl+Alt', 'Ctrl+Enter', 'Ctrl+Super+D', 'Hyper+D', '', 'Ctrl+Ctrl+D', 42]) expect(normalizeShortcut(bad)).toBeNull();
  });

  it('knows the key pressed, also on other keyboard layouts', () => {
    expect(shortcutOfEvent(ev('d', 'KeyD', { ctrl: true, alt: true }))).toBe('ctrl+alt+d');
    // On a Mac, ⌥D types ∂: still Alt+D.
    expect(shortcutOfEvent(ev('∂', 'KeyD', { alt: true }))).toBe('alt+d');
    expect(shortcutOfEvent(ev('⌘', 'KeyK', { meta: true }))).toBe('ctrl+k');
    expect(shortcutOfEvent(ev('!', 'Digit1', { ctrl: true, shift: true }))).toBe('ctrl+shift+1');
    expect(shortcutOfEvent(ev('F7', 'F7'))).toBe('f7');
    expect(shortcutOfEvent(ev('Control', 'ControlLeft', { ctrl: true }))).toBeNull();
  });

  it('leaves AltGr alone: it types @ { } € on many keyboards', () => {
    expect(shortcutOfEvent(ev('@', 'KeyQ', { ctrl: true, alt: true, altGraph: true }))).toBeNull();
    // Even when the browser does not say AltGraph: Ctrl+Alt that typed another character.
    expect(shortcutOfEvent(ev('@', 'KeyQ', { ctrl: true, alt: true }))).toBeNull();
    expect(shortcutOfEvent(ev('€', 'KeyE', { ctrl: true, alt: true }))).toBeNull();
    expect(shortcutOfEvent(ev('{', 'Digit7', { ctrl: true, alt: true }))).toBeNull();
    // Windows may say AltGraph for any Ctrl+Alt: Ctrl+Alt+D, typing nothing else, is still the shortcut.
    expect(shortcutOfEvent(ev('d', 'KeyD', { ctrl: true, alt: true, altGraph: true }))).toBe('ctrl+alt+d');
    expect(shortcutOfEvent(ev('!', 'Digit1', { ctrl: true, alt: true, shift: true }))).toBe('ctrl+alt+shift+1');
  });

  it('FilePilot’s own keys are taken: those in the shortcuts list, editing and the window', () => {
    const app = appShortcuts();
    for (const k of ['ctrl+k', 'ctrl+shift+p', 'ctrl+p', 'ctrl+b', 'ctrl+w', 'ctrl+alt+p', 'alt+3', 'alt+9', 'f2', 'f5', 'f6', 'ctrl+c', 'ctrl+v', 'ctrl+shift+n', 'ctrl+-', 'alt+f4']) expect(app.has(k), k).toBe(true);
    for (const k of ['ctrl+alt+d', 'ctrl+shift+e', 'alt+d', 'f7']) expect(app.has(k), k).toBe(false);
  });

  it('the first plugin to ask for a key gets it; the others are told why not', () => {
    const want = (pluginName: string, id: string, shortcut: string, kind: 'command' | 'panel' = 'command') => ({ shortcut, pluginId: pluginName.toLowerCase(), pluginName, kind, id, title: id, });
    const r = resolveShortcuts([want('Database', 'databases', 'Ctrl+Alt+D', 'panel'), want('Docker', 'containers', 'ctrl+alt+d', 'panel'), want('Git', 'pull', 'Ctrl+K'), want('Git', 'push', 'Shift+P'), want('Git', 'history', 'Alt+H')]);
    expect(r.map((x) => [x.id, x.combo, x.taken])).toEqual([
      ['databases', 'ctrl+alt+d', null],
      ['containers', 'ctrl+alt+d', 'Database uses Ctrl+Alt+D'],
      ['pull', 'ctrl+k', 'FilePilot uses Ctrl+K'],
      ['push', null, 'not a shortcut plugins may use (Ctrl or Alt and a key, or F1–F12)'],
      ['history', 'alt+h', null],
    ]);
    expect(shortcutLabel('ctrl+alt+shift+d')).toBe('Ctrl+Alt+Shift+D');
  });
});
