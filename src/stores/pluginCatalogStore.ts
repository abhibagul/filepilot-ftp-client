/**
 * The plugin catalogue (registry.json of the plugins repository, or the
 * user's own): what can be installed or updated. Shared by the Plugins view
 * in the sidebar and the plugin details tab.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { usePluginStore, type PluginManifest } from './pluginStore';
import { useModalStore } from './modalStore';
import { useToastStore } from './toastStore';
import { PERMISSION_TEXT, type Permission } from '../lib/pluginContributions';
import * as api from '../lib/tauri-api';

/** One entry of the catalogue. */
export interface CatalogPlugin {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  download: string;
  sha256: string;
  tags?: string[];
  /** Reviewed by the FilePilot maintainers. */
  verified?: boolean;
  min_app_version?: string;
  /** Extra abilities the plugin asks for (see PERMISSION_TEXT). */
  permissions?: string[];
  /** What it adds to FilePilot, in a few short lines ("Workflow step “Clear cache”"). */
  adds?: string[];
  /** Its icon, as a data: address of an SVG or PNG (see safeIcon). */
  icon?: string;
}

/** Compare dotted versions ("1.10.0" > "1.9.2"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** What a plugin's page shows besides the catalogue entry. */
export interface PluginPageData {
  loading: boolean;
  error?: string;
  /** For a plugin not installed: its manifest, from its release zip. */
  manifest?: PluginManifest;
  readme?: string;
  changelog?: string;
  /** Its own icon, from its folder or release zip. */
  icon?: string;
}

/** The setting: install plugin updates by themselves ('false' turns it off). */
const AUTO_UPDATE_KEY = 'plugin_auto_update';
/** How often the catalogue is looked at for updates while FilePilot runs. */
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;

/** Look for plugin updates soon after start, then every few hours. Returns the stop. */
export function startPluginUpdates(firstAfterMs = 20_000): () => void {
  const check = () => void usePluginCatalogStore.getState().checkForUpdates();
  const first = setTimeout(check, firstAfterMs);
  const every = setInterval(check, UPDATE_EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

const installedOf = (id: string) => usePluginStore.getState().plugins.find((p) => p.manifest.id === id && !p.dev);
const installedVersion = (id: string) => installedOf(id)?.manifest.version;

interface CatalogState {
  catalog: CatalogPlugin[] | null;
  /** Where it came from. */
  source: string;
  error: string | null;
  loading: boolean;
  appVersion: string;
  /** Plugin being downloaded. */
  busyId: string | null;
  /** Install updates by themselves (Plugins → ⋯ → Update plugins automatically). */
  autoUpdate: boolean;
  setAutoUpdate: (on: boolean) => Promise<void>;
  /** Look in the catalogue for updates; with automatic updates on, install those that ask for nothing new. */
  checkForUpdates: () => Promise<void>;
  /** Load once (the first time the Plugins view opens); `force` to refresh. */
  load: (force?: boolean) => Promise<void>;
  install: (p: CatalogPlugin) => Promise<void>;
  updateAll: () => Promise<void>;
  /** README, changelog (and manifest) by plugin id and version. */
  pages: Record<string, PluginPageData>;
  /** Load a plugin's page once: from its folder when installed, else from its release zip. */
  loadPage: (pluginId: string) => Promise<void>;
}

/** Where a page is kept: installed plugins by their folder, others by catalogue version. */
export function pageKey(pluginId: string): string {
  const installed = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId);
  if (installed) return `${pluginId}@installed:${installed.manifest.version}:${installed.dev ?? ''}:${installed.installed_sha256 ?? ''}`;
  const entry = usePluginCatalogStore.getState().catalog?.find((c) => c.id === pluginId);
  return `${pluginId}@${entry?.version ?? '?'}`;
}

/**
 * What the catalogue has over the installed copy: a newer version, or a new
 * build of the same version (its file differs from the one installed, as
 * while trying a plugin from a local catalogue). Null: nothing new, or not
 * installed from a catalogue (a plugin folder you are developing).
 */
export function updateKind(p: CatalogPlugin): 'version' | 'build' | null {
  const installed = installedOf(p.id);
  if (!installed) return null;
  const cmp = compareVersions(p.version, installed.manifest.version);
  if (cmp > 0) return 'version';
  if (cmp === 0 && installed.installed_sha256 && p.sha256 && installed.installed_sha256.toLowerCase() !== p.sha256.toLowerCase()) return 'build';
  return null;
}

/** The catalogue has something newer than the installed copy. */
export function hasUpdate(p: CatalogPlugin): boolean {
  return updateKind(p) !== null;
}

/** "Update to 1.2.0", or "Update (new build of 1.1.0)". */
export function updateLabel(p: CatalogPlugin): string {
  return updateKind(p) === 'build' ? `Update (new build of ${p.version})` : `Update to ${p.version}`;
}

/** An update that asks for permissions the installed copy did not have. */
export function asksForMore(p: CatalogPlugin): boolean {
  const had = installedOf(p.id)?.manifest.permissions ?? [];
  return (p.permissions ?? []).some((x) => !had.includes(x));
}

export function needsNewerApp(p: CatalogPlugin, appVersion: string): boolean {
  return !!p.min_app_version && compareVersions(p.min_app_version, appVersion) > 0;
}

/** Installed plugins with an update FilePilot can install. */
export function updatable(catalog: CatalogPlugin[] | null, appVersion: string): CatalogPlugin[] {
  return (catalog ?? []).filter((p) => hasUpdate(p) && !needsNewerApp(p, appVersion));
}

let loaded = false;

export const usePluginCatalogStore = create<CatalogState>((set, get) => {
  const toast = (m: string, kind: 'success' | 'error' | 'info' = 'info', ms?: number) => useToastStore.getState().addToast(m, kind, ms);

  const download = async (p: CatalogPlugin): Promise<boolean> => {
    set({ busyId: p.id });
    try {
      await invoke('install_plugin_from_url', { url: p.download, sha256: p.sha256, pluginId: p.id, permissions: p.permissions ?? [] });
      return true;
    } catch (e) {
      toast(`Could not install ${p.name}: ${e}`, 'error', 10000);
      return false;
    } finally {
      set({ busyId: null });
    }
  };

  return {
    catalog: null,
    pages: {},
    source: '',
    error: null,
    loading: false,
    appVersion: '0.0.0',
    busyId: null,
    autoUpdate: true,

    setAutoUpdate: async (on) => {
      set({ autoUpdate: on });
      await api.saveSetting(AUTO_UPDATE_KEY, String(on)).catch(() => {});
      if (on) void get().checkForUpdates();
    },

    checkForUpdates: async () => {
      if (!usePluginStore.getState().isLoaded) return;
      const saved = await api.getSetting(AUTO_UPDATE_KEY).catch(() => null);
      set({ autoUpdate: saved !== 'false' });
      await get().load(true);
      if (!get().autoUpdate || get().busyId) return;
      // Quietly: only updates that ask for nothing more than the installed copy has.
      const quiet = updatable(get().catalog, get().appVersion).filter((p) => !asksForMore(p));
      const done: string[] = [];
      for (const p of quiet) {
        try {
          await invoke('install_plugin_from_url', { url: p.download, sha256: p.sha256, pluginId: p.id, permissions: p.permissions ?? [] });
          done.push(`${p.name} ${p.version}`);
        } catch (e) {
          console.warn(`[Plugins] Could not update ${p.name}: ${e}`);
        }
      }
      if (!done.length) return;
      await usePluginStore.getState().initializePlugins();
      toast(`Plugins updated: ${done.join(', ')}.`, 'success', 6000);
    },

    load: async (force = false) => {
      if ((loaded && !force) || get().loading) return;
      loaded = true;
      set({ loading: true, error: null });
      getVersion()
        .then((v) => typeof v === 'string' && set({ appVersion: v }))
        .catch(() => {});
      try {
        const res = await invoke<{ url: string; plugins: CatalogPlugin[] }>('fetch_plugin_registry');
        set({ catalog: res.plugins, source: res.url });
      } catch (e) {
        set({ error: String(e), catalog: null });
      } finally {
        set({ loading: false });
      }
    },

    install: async (p) => {
      const current = installedVersion(p.id);
      const perms = (p.permissions ?? []) as Permission[];
      const ok = await useModalStore.getState().confirm(
        current ? `Update ${p.name}?` : `Install ${p.name}?`,
        [
          `${p.name} ${p.version}${p.author ? ` by ${p.author}` : ''}.`,
          p.verified ? 'This plugin was reviewed by the FilePilot maintainers.' : 'This plugin has NOT been reviewed by the FilePilot maintainers.',
          ...(p.adds?.length ? [`It adds:\n${p.adds.map((a) => `• ${a}`).join('\n')}`] : []),
          perms.length
            ? `It asks to:\n${perms.map((x) => `• ${PERMISSION_TEXT[x]?.title ?? x}. ${PERMISSION_TEXT[x]?.detail ?? ''}`).join('\n')}`
            : 'It asks for nothing extra: no internet, no files, no server commands.',
          'It runs isolated from the rest of FilePilot and never sees your saved connections or passwords.',
        ].join('\n\n'),
      );
      if (!ok) return;
      if (await download(p)) {
        await usePluginStore.getState().initializePlugins();
        toast(current ? `${p.name} updated to ${p.version}.` : `${p.name} installed.`, 'success');
      }
    },

    loadPage: async (pluginId) => {
      const key = pageKey(pluginId);
      if (get().pages[key]) return;
      const setPage = (page: PluginPageData) => set((s) => ({ pages: { ...s.pages, [key]: page } }));
      setPage({ loading: true });
      const installed = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId);
      const entry = get().catalog?.find((c) => c.id === pluginId);
      try {
        type Page = { manifest?: PluginManifest | null; readme?: string | null; changelog?: string | null; icon?: string | null };
        const page = installed
          ? await invoke<Page>('plugin_page', { pluginId, devPath: installed.dev ?? null })
          : entry
            ? await invoke<Page>('preview_catalog_plugin', { url: entry.download, sha256: entry.sha256, pluginId })
            : {};
        setPage({
          loading: false,
          manifest: page.manifest ?? undefined,
          readme: page.readme ?? undefined,
          changelog: page.changelog ?? undefined,
          icon: page.icon ?? undefined,
        });
      } catch (e) {
        setPage({ loading: false, error: String(e) });
      }
    },

    updateAll: async () => {
      const list = updatable(get().catalog, get().appVersion);
      // Updates that ask for more than the installed version are reviewed one by one.
      const asksMore = list.filter(asksForMore);
      if (asksMore.length) {
        toast(`${asksMore.map((p) => p.name).join(', ')} ask(s) for more than before: update them one at a time.`, 'info', 8000);
      }
      const plain = list.filter((p) => !asksMore.includes(p));
      if (!plain.length) return;
      const ok = await useModalStore
        .getState()
        .confirm(
          `Update ${plain.length} plugin(s)?`,
          plain.map((p) => `• ${p.name}: ${updateKind(p) === 'build' ? `new build of ${p.version}` : `${installedVersion(p.id)} → ${p.version}`}`).join('\n'),
        );
      if (!ok) return;
      let done = 0;
      for (const p of plain) if (await download(p)) done++;
      await usePluginStore.getState().initializePlugins();
      if (done) toast(`${done} plugin(s) updated.`, 'success');
    },
  };
});
