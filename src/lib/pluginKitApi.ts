/**
 * The plugin API that is not about files or servers (FilePilot 0.9.1):
 *
 * - FilePilotAPI.ui: confirm, form, pick, toast, openLink, copy: FilePilot's own dialogs, from anywhere in a
 *   plugin (a panel, a timer, an event). One question at a time per app; links open only http(s) and mailto,
 *   one every 2 seconds at most.
 * - FilePilotAPI.storage: JSON values by name, kept with the plugin (commands/plugin_store.rs: 1 MB a value,
 *   5 MB in all) and removed with it.
 * - FilePilotAPI.panel(id).setBadge / setTitle, FilePilotAPI.statusBar: what the plugin shows in FilePilot's frame.
 * - FilePilotAPI.events.on: the app's events (pluginEvents.ts), and registerDecorations: marks in the file list.
 */
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useModalStore } from '../stores/modalStore';
import { usePluginStore, showPluginToast, type PluginStatusItem } from '../stores/pluginStore';
import { askPerson, pickOne } from './pluginUi';
import { listenFor, EVENT_NAMES } from './pluginEvents';

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max: number) => (v === undefined || v === null ? '' : String(v).slice(0, max));
const TONES = ['ok', 'warn', 'error', 'info'] as const;
const toneOf = (v: unknown) => (TONES as readonly string[]).includes(String(v)) ? (v as PluginStatusItem['tone']) : undefined;

const lastLink = new Map<string, number>();
const MAX_STATUS = 3;

export async function handleKitCall(pluginId: string, pluginName: string, perms: string[], method: string, args: unknown[]): Promise<unknown> {
  const manifest = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId)?.manifest;
  switch (method) {
    // ── ui ──
    case 'uiConfirm': {
      const o = obj(args[0]);
      const title = str(o.title, 160) || 'Are you sure?';
      const checkbox = o.checkbox ? { label: str(o.checkbox, 160), neutral: !o.danger } : undefined;
      const r = await useModalStore.getState().confirmWithCheckbox(title, str(o.text ?? o.message, 2000), {
        danger: o.danger === true,
        confirmLabel: str(o.confirmLabel, 40) || 'OK',
        cancelLabel: str(o.cancelLabel, 40) || undefined,
        checkbox,
        source: pluginName,
      });
      return { ok: r.ok, checked: r.checked };
    }
    case 'uiForm':
      return askPerson(pluginId, pluginName, args[0]);
    case 'uiPick':
      return pickOne(pluginId, pluginName, args[0]);
    case 'uiToast':
      // Resolves with the button chosen, or null when it goes.
      return new Promise<string | null>((resolve) => showPluginToast(pluginId, args[0], resolve));
    case 'uiOpenLink': {
      const url = str(args[0], 4000);
      if (!/^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(url)) throw new Error('openLink opens http(s) and mailto links only');
      const now = Date.now();
      if (now - (lastLink.get(pluginId) ?? 0) < 2000) throw new Error('openLink: one link every 2 seconds');
      lastLink.set(pluginId, now);
      await openUrl(url);
      return null;
    }
    case 'uiCopy': {
      const text = str(args[0], 1024 * 1024);
      await navigator.clipboard.writeText(text);
      return null;
    }

    // ── storage ──
    case 'storageGet': {
      const v = await invoke<string | null>('plugin_store_get', { pluginId, key: str(args[0], 200) });
      if (v === null || v === undefined) return args.length > 1 ? args[1] : null;
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    }
    case 'storageSet': {
      const value = args[1] === undefined ? null : JSON.stringify(args[1]);
      await invoke('plugin_store_set', { pluginId, key: str(args[0], 200), value });
      return null;
    }
    case 'storageDelete':
      await invoke('plugin_store_set', { pluginId, key: str(args[0], 200), value: null });
      return null;
    case 'storageKeys':
      return invoke<string[]>('plugin_store_keys', { pluginId });

    // ── the plugin in FilePilot's frame ──
    case 'panelMeta': {
      const id = str(args[0], 80);
      if (!manifest?.panels?.some((p) => p.id === id)) throw new Error(`${pluginName} has no panel “${id}”`);
      const o = obj(args[1]);
      const key = `${pluginId}:${id}`;
      usePluginStore.setState((s) => {
        const was = s.panelMeta[key] ?? {};
        const next = { ...was };
        if ('badge' in o) {
          const b = o.badge === null || o.badge === undefined || o.badge === '' || o.badge === 0 ? undefined : str(o.badge, 6);
          next.badge = b;
          next.tone = b ? toneOf(o.tone) : undefined;
        }
        if ('title' in o) next.title = o.title ? str(o.title, 60) : undefined;
        return { panelMeta: { ...s.panelMeta, [key]: next } };
      });
      return null;
    }
    case 'statusSet': {
      const id = str(args[0], 60);
      const o = obj(args[1]);
      const text = str(o.text, 40);
      if (!id || !text) throw new Error('statusBar.set(id, { text }) needs an id and a text');
      const panel = o.panel ? str(o.panel, 80) : undefined;
      const command = o.command ? str(o.command, 80) : undefined;
      if (panel && !manifest?.panels?.some((p) => p.id === panel)) throw new Error(`${pluginName} has no panel “${panel}”`);
      if (command && !manifest?.contributes?.commands?.some((c) => c.id === command)) throw new Error(`${pluginName} has no command “${command}”`);
      const item: PluginStatusItem = { pluginId, id, text, icon: o.icon ? str(o.icon, 40) : undefined, tone: toneOf(o.tone), tip: o.tip ? str(o.tip, 200) : undefined, panel, command };
      usePluginStore.setState((s) => {
        const mine = s.statusItems.filter((x) => x.pluginId === pluginId && x.id !== id);
        if (mine.length >= MAX_STATUS) throw new Error(`A plugin may show at most ${MAX_STATUS} items in the status bar`);
        const at = s.statusItems.findIndex((x) => x.pluginId === pluginId && x.id === id);
        const list = [...s.statusItems];
        if (at >= 0) list[at] = item;
        else list.push(item);
        return { statusItems: list };
      });
      return null;
    }
    case 'statusRemove': {
      const id = str(args[0], 60);
      usePluginStore.setState((s) => ({ statusItems: s.statusItems.filter((x) => !(x.pluginId === pluginId && x.id === id)) }));
      return null;
    }

    // ── events and file marks ──
    case 'eventsOn': {
      const name = str(args[0], 40);
      if (!(EVENT_NAMES as readonly string[]).includes(name)) throw new Error(`No event “${name}”: ${EVENT_NAMES.join(', ')}`);
      listenFor(pluginId, pluginName, perms, name as (typeof EVENT_NAMES)[number]);
      return null;
    }
    case 'decorationsOn': {
      if (!perms.includes('files:read')) throw new Error(`${pluginName} has no permission to see the files in the file list (it needs "files:read")`);
      usePluginStore.setState((s) => ({ decorators: s.decorators.includes(pluginId) ? s.decorators : [...s.decorators, pluginId] }));
      return null;
    }
    default:
      throw new Error(`Unknown call ${method}`);
  }
}

/** A plugin turned off or removed: its status items, badges and file marks go. */
export function forgetKitOf(pluginId: string) {
  usePluginStore.setState((s) => ({
    statusItems: s.statusItems.filter((x) => x.pluginId !== pluginId),
    decorators: s.decorators.filter((x) => x !== pluginId),
    panelMeta: Object.fromEntries(Object.entries(s.panelMeta).filter(([k]) => !k.startsWith(`${pluginId}:`))),
  }));
}
