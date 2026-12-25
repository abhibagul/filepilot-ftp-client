/**
 * Installing and updating plugins, in one dialog: first what the plugin adds and may do (for an update, what
 * changed), then how the install goes, then what to do first. Also the list of updates ("Update all"), where
 * those that ask for more wait to be reviewed one by one. Install from the catalogue or from a folder.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { usePluginStore, type PluginManifest } from './pluginStore';
import { useToastStore } from './toastStore';
import { asksForMore, installedOf, updatable, updateKind, usePluginCatalogStore, type CatalogPlugin } from './pluginCatalogStore';
import { changesOf, cleanChanges, featuresFromAdds, featuresOfManifest, type PluginChange, type PluginFeature } from '../lib/pluginInstallInfo';
import { missingSettings } from '../lib/pluginSettings';

/** What is being installed: a catalogue entry, or a plugin folder (never reviewed by FilePilot). */
export type InstallSource = { kind: 'catalog'; entry: CatalogPlugin } | { kind: 'folder'; manifest: PluginManifest; path: string };

/** Where an install is: download, check (its SHA-256), install (its files), start (FilePilot loads it). */
export type InstallStep = 'download' | 'check' | 'install' | 'start';

/** What a newly installed plugin offers to do first. */
export interface InstallNext {
  /** Required settings still empty, by label. */
  missing: string[];
  /** Its first panel with a button in the activity bar. */
  panel: { id: string; title: string } | null;
  /** It adds workflow steps. */
  steps: boolean;
}

export interface SingleInstall {
  source: InstallSource;
  /** The installed copy, for an update. */
  before: { version: string; permissions: string[]; features: PluginFeature[] } | null;
  stage: 'review' | 'working' | 'ready' | 'failed';
  step: InstallStep;
  received: number;
  total: number | null;
  error: string | null;
  /** What changed in the version installed (an update): null while it is read. */
  changes: PluginChange[] | null;
  /** A folder's plugin: the user said they trust where it came from. */
  trusted: boolean;
  /** Closed while it worked: the end is told in a toast. */
  hidden: boolean;
  next: InstallNext | null;
}

export interface UpdateRow {
  entry: CatalogPlugin;
  from: string;
  kind: 'version' | 'build';
  /** Asks for permissions the installed copy did not have: reviewed on its own. */
  asksMore: boolean;
  selected: boolean;
  state: 'waiting' | 'working' | 'done' | 'failed';
  received: number;
  total: number | null;
  error?: string;
}

export interface UpdateList {
  rows: UpdateRow[];
  stage: 'review' | 'working' | 'done';
  /** Closed while it worked: the end is told in a toast. */
  hidden: boolean;
}

interface InstallState {
  single: SingleInstall | null;
  updates: UpdateList | null;
  /** Review a catalogue entry (install or update). */
  openEntry: (entry: CatalogPlugin) => void;
  /** Review a plugin folder before installing it. */
  openFolder: (manifest: PluginManifest, path: string) => void;
  setTrusted: (on: boolean) => void;
  /** Install what is being reviewed (again, after a failure). */
  confirm: () => Promise<void>;
  /** Close the dialog; while it works, only hide it. */
  close: () => void;
  /** The list of updates the catalogue has. */
  openUpdates: () => void;
  toggleUpdate: (id: string) => void;
  /** Update the rows chosen, one after the other. */
  runUpdates: () => Promise<void>;
  /** From the list: review one that asks for more on its own. */
  reviewUpdate: (id: string) => void;
}

const toast = (m: string, kind: 'success' | 'error' | 'info' = 'info', ms?: number) => useToastStore.getState().addToast(m, kind, ms);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a catalogue entry adds: its features, or those read from its older "adds" lines. */
export function entryFeatures(entry: CatalogPlugin): PluginFeature[] {
  return Array.isArray(entry.features) && entry.features.length ? entry.features.filter((f) => f && typeof f.title === 'string') : featuresFromAdds(entry.adds);
}

/** Not reviewed by FilePilot's maintainers (a folder, or a catalogue entry not marked reviewed): the user says they trust it first. */
export function needsTrust(source: InstallSource): boolean {
  return source.kind === 'folder' || !source.entry.verified;
}

/** The name and id of what is being installed. */
export function sourceName(source: InstallSource): { id: string; name: string; version: string } {
  return source.kind === 'catalog' ? source.entry : { id: source.manifest.id, name: source.manifest.name, version: source.manifest.version };
}

interface ProgressEvent {
  pluginId: string;
  step: 'download' | 'check' | 'install';
  received: number;
  total: number | null;
}

/** Follow "plugin-install-progress" while `work` runs. */
async function withProgress<T>(onProgress: (p: ProgressEvent) => void, work: () => Promise<T>): Promise<T> {
  let stop: UnlistenFn | null = null;
  try {
    stop = await listen<ProgressEvent>('plugin-install-progress', (e) => onProgress(e.payload));
  } catch {
    // Without events the steps still show, only not the download's progress.
  }
  try {
    return await work();
  } finally {
    stop?.();
  }
}

const installFromCatalog = (entry: CatalogPlugin) =>
  invoke('install_plugin_from_url', { url: entry.download, sha256: entry.sha256, pluginId: entry.id, permissions: entry.permissions ?? [] });

/** What a plugin just installed offers to do first. */
async function nextFor(pluginId: string, features: PluginFeature[]): Promise<InstallNext> {
  const ps = usePluginStore.getState();
  const panel = ps.registeredPanels.find((p) => p.pluginId === pluginId && !p.tabOnly) ?? null;
  const missing = await missingSettings(ps.registeredSettings.filter((s) => s.pluginId === pluginId)).catch(() => []);
  return { missing, panel: panel ? { id: panel.id, title: panel.title } : null, steps: features.some((f) => f.kind === 'step') };
}

export const usePluginInstallStore = create<InstallState>((set, get) => {
  const patch = (p: Partial<SingleInstall>) => set((s) => (s.single ? { single: { ...s.single, ...p } } : {}));
  const patchRow = (id: string, p: Partial<UpdateRow>) =>
    set((s) => (s.updates ? { updates: { ...s.updates, rows: s.updates.rows.map((r) => (r.entry.id === id ? { ...r, ...p } : r)) } } : {}));

  /** What changed in an update's version: from the catalogue, else read from its changelog. */
  const loadChanges = async (entry: CatalogPlugin) => {
    const given = cleanChanges(entry.changes);
    if (given.length) return patch({ changes: given });
    try {
      const page = await invoke<{ changelog?: string | null }>('preview_catalog_plugin', { url: entry.download, sha256: entry.sha256, pluginId: entry.id });
      const current = get().single;
      if (current?.source.kind === 'catalog' && current.source.entry.id === entry.id) patch({ changes: changesOf(page.changelog, entry.version) });
    } catch {
      patch({ changes: [] });
    }
  };

  /** Something is installing (shown or hidden): a second one waits. */
  const busy = () => {
    const { single, updates } = get();
    const working = single?.stage === 'working' ? sourceName(single.source).name : updates?.stage === 'working' ? 'the plugin updates' : null;
    if (working) toast(`Wait until ${working} ${working.startsWith('the ') ? 'are' : 'is'} installed.`, 'info');
    return !!working;
  };

  return {
    single: null,
    updates: null,

    openEntry: (entry) => {
      if (busy()) return;
      const installed = installedOf(entry.id);
      const before = installed
        ? { version: installed.manifest.version, permissions: installed.manifest.permissions ?? [], features: featuresOfManifest(installed.manifest) }
        : null;
      set({
        updates: null,
        single: { source: { kind: 'catalog', entry }, before, stage: 'review', step: 'download', received: 0, total: entry.size ?? null, error: null, changes: before ? null : [], trusted: false, hidden: false, next: null },
      });
      if (before) void loadChanges(entry);
    },

    openFolder: (manifest, path) => {
      if (busy()) return;
      set({
        updates: null,
        single: { source: { kind: 'folder', manifest, path }, before: null, stage: 'review', step: 'install', received: 0, total: null, error: null, changes: [], trusted: false, hidden: false, next: null },
      });
    },

    setTrusted: (on) => patch({ trusted: on }),

    confirm: async () => {
      const single = get().single;
      if (!single || single.stage === 'working') return;
      if (needsTrust(single.source) && !single.trusted) return;
      const { id, name, version } = sourceName(single.source);
      const update = !!single.before;
      patch({ stage: 'working', error: null, step: single.source.kind === 'catalog' ? 'download' : 'install', received: 0 });
      const catalog = usePluginCatalogStore;
      catalog.setState({ busyId: id });
      try {
        if (single.source.kind === 'catalog') {
          const entry = single.source.entry;
          await withProgress(
            (p) => {
              if (p.pluginId === id) patch({ step: p.step, received: p.received, total: p.total ?? get().single?.total ?? null });
            },
            () => installFromCatalog(entry),
          );
        } else {
          await invoke('install_plugin', { srcPath: single.source.path });
        }
        patch({ step: 'start' });
        await usePluginStore.getState().initializePlugins();
        const features = single.source.kind === 'catalog' ? entryFeatures(single.source.entry) : featuresOfManifest(single.source.manifest);
        const next = await nextFor(id, features);
        if (get().single?.hidden) {
          toast(update ? `${name} updated to ${version}.` : `${name} installed.`, 'success');
          set({ single: null });
        } else patch({ stage: 'ready', next });
      } catch (e) {
        if (get().single?.hidden) {
          toast(`Could not ${update ? 'update' : 'install'} ${name}: ${message(e)}`, 'error', 10000);
          set({ single: null });
        } else patch({ stage: 'failed', error: message(e) });
      } finally {
        catalog.setState({ busyId: null });
      }
    },

    close: () => {
      const { single, updates } = get();
      if (single) {
        if (single.stage === 'working') patch({ hidden: true });
        else set({ single: null });
      } else if (updates) {
        if (updates.stage === 'working') set({ updates: { ...updates, hidden: true } });
        else set({ updates: null });
      }
    },

    openUpdates: () => {
      if (busy()) return;
      const { catalog, appVersion } = usePluginCatalogStore.getState();
      const rows: UpdateRow[] = updatable(catalog, appVersion).map((entry) => {
        const more = asksForMore(entry);
        return {
          entry,
          from: installedOf(entry.id)?.manifest.version ?? '',
          kind: updateKind(entry) === 'build' ? 'build' : 'version',
          asksMore: more,
          selected: !more,
          state: 'waiting',
          received: 0,
          total: entry.size ?? null,
        };
      });
      set({ single: null, updates: { rows, stage: 'review', hidden: false } });
    },

    toggleUpdate: (id) =>
      set((s) =>
        s.updates && s.updates.stage === 'review'
          ? { updates: { ...s.updates, rows: s.updates.rows.map((r) => (r.entry.id === id && !r.asksMore ? { ...r, selected: !r.selected } : r)) } }
          : {},
      ),

    runUpdates: async () => {
      const list = get().updates;
      if (!list || list.stage !== 'review') return;
      const chosen = list.rows.filter((r) => r.selected && !r.asksMore);
      if (!chosen.length) return;
      set({ updates: { ...list, stage: 'working' } });
      let done = 0;
      await withProgress(
        (p) => patchRow(p.pluginId, p.total ? { received: p.received, total: p.total } : { received: p.received }),
        async () => {
          for (const row of chosen) {
            patchRow(row.entry.id, { state: 'working', received: 0 });
            usePluginCatalogStore.setState({ busyId: row.entry.id });
            try {
              await installFromCatalog(row.entry);
              patchRow(row.entry.id, { state: 'done' });
              done++;
            } catch (e) {
              patchRow(row.entry.id, { state: 'failed', error: message(e) });
            } finally {
              usePluginCatalogStore.setState({ busyId: null });
            }
          }
        },
      );
      if (done) await usePluginStore.getState().initializePlugins();
      const now = get().updates;
      if (now && !now.hidden) set({ updates: { ...now, stage: 'done' } });
      else {
        set({ updates: null });
        const failed = (now?.rows ?? []).filter((r) => r.state === 'failed');
        if (done) toast(`${done} plugin update(s) installed.`, 'success');
        for (const r of failed) toast(`Could not update ${r.entry.name}: ${r.error ?? 'unknown error'}`, 'error', 10000);
      }
    },

    reviewUpdate: (id) => {
      const row = get().updates?.rows.find((r) => r.entry.id === id);
      if (row && get().updates?.stage !== 'working') {
        set({ updates: null });
        get().openEntry(row.entry);
      }
    },
  };
});
