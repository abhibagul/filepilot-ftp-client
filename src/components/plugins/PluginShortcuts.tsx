/**
 * Plugins' keyboard shortcuts (manifest "shortcut" on a command or a panel),
 * for the whole window. A plugin panel's own keys (data-shortcut) come first
 * while it has the keys; editors, terminals and dialogs keep theirs.
 */
import { useEffect, useMemo } from 'react';
import { usePluginStore, type RegisteredCommand, type RegisteredPanel } from '../../stores/pluginStore';
import { resolveShortcuts, shortcutLabel, shortcutOfEvent, type PluginShortcut, type ShortcutWant } from '../../lib/pluginShortcuts';
import { dialogOpen } from '../../lib/shortcuts';
import { runCommandHere } from '../../lib/pluginCommands';

export interface LiveShortcut extends PluginShortcut {
  /** "Ctrl+Alt+D" (or "⌘⌥D"); the manifest's own text when it is not a shortcut. */
  label: string;
}

/** What plugins ask for, in the order they were installed: commands, then panels shown in the side panel. */
export function shortcutWants(plugins: { manifest: { id: string; name: string } }[], commands: RegisteredCommand[], panels: RegisteredPanel[]): ShortcutWant[] {
  const out: ShortcutWant[] = [];
  for (const p of plugins) {
    const { id, name } = p.manifest;
    for (const c of commands) if (c.pluginId === id && c.shortcut) out.push({ shortcut: c.shortcut, pluginId: id, pluginName: name, kind: 'command', id: c.id, title: c.title });
    for (const x of panels) if (x.pluginId === id && x.shortcut && !x.tabOnly) out.push({ shortcut: x.shortcut, pluginId: id, pluginName: name, kind: 'panel', id: x.id, title: x.title });
  }
  return out;
}

function resolveLive(plugins: { manifest: { id: string; name: string } }[], commands: RegisteredCommand[], panels: RegisteredPanel[]): LiveShortcut[] {
  return resolveShortcuts(shortcutWants(plugins, commands, panels)).map((s) => ({ ...s, label: s.combo ? shortcutLabel(s.combo) : s.shortcut }));
}

/** Every plugin shortcut, those that work and those that do not (with why). */
export function usePluginShortcuts(): LiveShortcut[] {
  const plugins = usePluginStore((s) => s.plugins);
  const commands = usePluginStore((s) => s.registeredCommands);
  const panels = usePluginStore((s) => s.registeredPanels);
  return useMemo(() => resolveLive(plugins, commands, panels), [plugins, commands, panels]);
}

let cache: { key: unknown[]; value: LiveShortcut[] } | null = null;
/** The same, outside React (a menu as it opens): worked out again only when plugins change. */
export function currentShortcuts(): LiveShortcut[] {
  const { plugins, registeredCommands, registeredPanels } = usePluginStore.getState();
  const key = [plugins, registeredCommands, registeredPanels];
  if (!cache || cache.key.some((k, i) => k !== key[i])) cache = { key, value: resolveLive(plugins, registeredCommands, registeredPanels) };
  return cache.value;
}

/** A command's shortcut when it works, e.g. "Ctrl+Alt+D". */
export const commandKeys = (pluginId: string, commandId: string): string | undefined =>
  currentShortcuts().find((s) => s.kind === 'command' && s.pluginId === pluginId && s.id === commandId && !s.taken)?.label;

/** Run what a shortcut stands for. */
export function runShortcut(s: Pick<PluginShortcut, 'kind' | 'pluginId' | 'id'>) {
  if (s.kind === 'panel') {
    window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${s.pluginId}:${s.id}` }));
    return;
  }
  const c = usePluginStore.getState().registeredCommands.find((x) => x.pluginId === s.pluginId && x.id === s.id);
  if (c) runCommandHere(c);
}

/** Listens for plugins' shortcuts anywhere in the window. Mounted once. */
export function PluginShortcuts() {
  const shortcuts = usePluginShortcuts();
  useEffect(() => {
    const live = new Map(shortcuts.filter((s) => s.combo && !s.taken).map((s) => [s.combo as string, s]));
    if (!live.size) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || dialogOpen()) return;
      const t = e.target as HTMLElement | null;
      // Code editors and terminals use such keys themselves.
      if (t?.closest?.('.monaco-editor, .xterm')) return;
      const combo = shortcutOfEvent(e);
      const s = combo ? live.get(combo) : undefined;
      if (!s) return;
      e.preventDefault();
      e.stopPropagation();
      runShortcut(s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts]);
  return null;
}
