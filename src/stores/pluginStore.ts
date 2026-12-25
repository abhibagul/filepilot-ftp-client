import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import type { FolderContext } from '../lib/pluginFolders';
import type { Grant } from '../lib/pluginContributions';
import { listen } from '@tauri-apps/api/event';
import { startPlugin, type PluginRuntime } from '../lib/pluginHost';
import { markDeveloping, requestKind, timed, useInspector } from '../lib/pluginInspector';

/** A request's parameters as the inspector shows them: what matters, not the invocation's id. */
function inspectParams(method: string, params: Record<string, unknown>) {
  const { invocation: _i, stream_id: _s, data, ...rest } = params as Record<string, unknown>;
  return data instanceof Uint8Array ? { ...rest, data } : method === 'app_event' || method === 'decorate' ? params : rest;
}

/** The inspector opens (or closes) for a plugin: its calls say where they come from. */
export function inspecting(pluginId: string, on: boolean) {
  useInspector.setState((s) => ({ open: { ...s.open, [pluginId]: Math.max(0, (s.open[pluginId] ?? 0) + (on ? 1 : -1)) } }));
  void runtimes.get(pluginId)?.request('inspect', { on: !!useInspector.getState().open[pluginId] }).catch(() => {});
}
import { useToastStore } from './toastStore';
import { saveDurable } from '../lib/durableStorage';
import { checkContributions, type Contributions, type PluginCommand, type PluginFolderView, type PluginPreview } from '../lib/pluginContributions';
import { connectBridge, handleContextCall, registerPluginSteps, sshConsent, unregisterPluginSteps } from '../lib/pluginBridge';
import { cleanCheck, cleanChoices, normalizeSetting, readSetting, useSetupState, writeSetting, type CheckResult, type RegisteredSetting, type SettingChoice } from '../lib/pluginSettings';

export type { RegisteredSetting } from '../lib/pluginSettings';

// ── Types ──────────────────────────────────────────────────────────────

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  /** Its icon: a file of the plugin ("icon.svg", "icon.png") or a lucide name, shown in the Plugins view and on its page. */
  icon?: string;
  homepage?: string;
  tags?: string[];
  min_app_version?: string;
  entry?: string;
  /** Extra abilities the plugin asks for; see PERMISSION_LABELS. */
  permissions?: string[];
  /** Why it asks for each permission, shown before installing or updating (FilePilot 0.9.1). */
  permission_reasons?: Record<string, string>;
  /** Its own colour for its panels, "#rrggbb" (FilePilot 0.9.1). */
  accent?: string;
  protocol?: {
    scheme: string;
    name: string;
    capabilities?: {
      can_resume?: boolean;
      can_rename?: boolean;
      can_chmod?: boolean;
      can_symlink?: boolean;
      can_set_modified?: boolean;
      can_server_side_copy?: boolean;
    };
  };
  settings?: Array<{
    key: string;
    label: string;
    type: 'text' | 'password' | 'number' | 'boolean';
    default?: any;
  }>;
  panels?: Array<{
    id: string;
    title: string;
    icon?: string;
    /** It follows this folder view's folder (e.g. the Git repository you are in). */
    folderView?: string;
    /** It follows the SSH server open in the pane in front (e.g. its Docker containers). */
    server?: boolean;
    /** Opened only in tabs (ctx.openTab): no button in the activity bar. */
    tabOnly?: boolean;
    /** A keyboard shortcut that shows it in the side panel, e.g. "Ctrl+Alt+D". */
    shortcut?: string;
  }>;
  /** Workflow steps, commands and previews it adds. */
  contributes?: Contributions;
}

export interface RegisteredPanel {
  pluginId: string;
  id: string;
  title: string;
  icon?: string;
  /** Opened only in tabs (ctx.openTab): no button in the activity bar. */
  tabOnly?: boolean;
  /** Its keyboard shortcut, as the manifest gives it. */
  shortcut?: string;
}

export interface PluginDetails {
  manifest: PluginManifest;
  enabled: boolean;
  /** Loaded from this folder while it is being developed (not installed). */
  dev?: string;
  /** Its own icon file (manifest "icon": "icon.svg"), as a data: address. */
  icon?: string;
  /** SHA-256 of the catalogue file it was installed from (a new build of the same version is an update). */
  installed_sha256?: string;
}

export interface RegisteredCommand extends PluginCommand {
  pluginId: string;
  pluginName: string;
}

export interface RegisteredPreview extends PluginPreview {
  pluginId: string;
  pluginName: string;
}

export interface RegisteredFolderView extends PluginFolderView {
  pluginId: string;
  pluginName: string;
}

export interface PluginLogLine {
  at: string;
  level: string;
  message: string;
}

const DEV_KEY = 'filepilot_dev_plugins';
const KEEP_LOG = 300;

function devPaths(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DEV_KEY) || '[]');
    return Array.isArray(v) ? v.filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

export interface PanelMeta {
  badge?: string;
  tone?: 'ok' | 'warn' | 'error' | 'info';
  title?: string;
}

export interface PluginStatusItem {
  pluginId: string;
  id: string;
  text: string;
  icon?: string;
  tone?: 'ok' | 'warn' | 'error' | 'info';
  tip?: string;
  /** Clicked: this panel of the plugin opens. */
  panel?: string;
  /** Clicked: this command of the plugin runs. */
  command?: string;
}

interface PluginState {
  plugins: PluginDetails[];
  /** scheme -> plugin id */
  registeredProtocols: Record<string, string>;
  registeredPanels: RegisteredPanel[];
  registeredSettings: RegisteredSetting[];
  /** Plugins that offer a Test for their settings (registerCheck). */
  registeredChecks: string[];
  /** Plugins told about uploads (onUpload, with the "uploads" permission). */
  uploadListeners: string[];
  /** Plugins told about every change: uploads, deletes, renames (onChange). */
  changeListeners: string[];
  /** Why an enabled plugin is not running, by plugin id. */
  loadErrors: Record<string, string>;
  /** Bumped when a plugin asks for a panel to be drawn again ("pluginId:panelId"). */
  panelRevisions: Record<string, number>;
  /** A count or word on a panel's activity-bar button, and its title now ("pluginId:panelId"; FilePilotAPI.panel(id)). */
  panelMeta: Record<string, PanelMeta>;
  /** Items plugins put in the status bar (FilePilotAPI.statusBar). */
  statusItems: PluginStatusItem[];
  /** Plugins that mark files in the file list (registerDecorations, with "files:read"). */
  decorators: string[];
  registeredCommands: RegisteredCommand[];
  registeredPreviews: RegisteredPreview[];
  /** Bars above the file list in folders they name (e.g. with .git). */
  registeredFolderViews: RegisteredFolderView[];
  /** What each plugin logged (newest last). */
  logs: Record<string, PluginLogLine[]>;
  /** Plugin folders being developed. */
  devPaths: string[];
  isLoaded: boolean;

  addDevPlugin: (path: string) => Promise<void>;
  removeDevPlugin: (path: string) => Promise<void>;
  clearLog: (pluginId: string) => void;

  initializePlugins: () => Promise<void>;
  installPlugin: (srcPath: string) => Promise<void>;
  deletePlugin: (pluginId: string) => Promise<void>;
  togglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
}

/** Running plugins, by id. */
const runtimes = new Map<string, PluginRuntime>();

/** Plugins being developed reload when their files change. */
const devStamps = new Map<string, number>();
let devTimer: ReturnType<typeof setInterval> | null = null;

function watchDevPlugins() {
  const paths = usePluginStore.getState().devPaths;
  if (paths.length === 0) {
    if (devTimer) clearInterval(devTimer);
    devTimer = null;
    return;
  }
  if (devTimer) return;
  devTimer = setInterval(async () => {
    for (const path of usePluginStore.getState().devPaths) {
      try {
        const { stamp, manifest } = await invoke<{ stamp: number; manifest: { name?: string } }>('read_dev_plugin', { path });
        if (devStamps.has(path) && devStamps.get(path) !== stamp) {
          devStamps.set(path, stamp);
          await usePluginStore.getState().initializePlugins();
          useToastStore.getState().addToast(`Reloaded ${manifest.name ?? 'the plugin'}`, 'info', 2500);
          return;
        }
        devStamps.set(path, stamp);
      } catch {
        // A half-saved file: try again on the next tick.
      }
    }
  }, 1500);
}

/** Tail of the plugin (re)load queue; see initializePlugins. */
let pluginInitQueue: Promise<void> = Promise.resolve();

function uint8ArrayToBase64(arr: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < arr.byteLength; i += 0x8000) {
    binary += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  }
  return window.btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Where a panel is shown: for a folder (a Git repository) and with the plugin's state (a tab). */
export interface PanelPlace {
  folder: FolderContext | null;
  state?: unknown;
  /** A panel that follows a server: the connection (its SSH commands run there). */
  server?: string | null;
}

/**
 * A plugin's runtime. While plugins are starting (FilePilot just opened with a plugin's tab restored, or one was
 * installed or updated), its panel waits for it rather than saying it is not running.
 */
async function runtimeOf(pluginId: string): Promise<PluginRuntime> {
  const until = Date.now() + 15_000;
  while (!runtimes.get(pluginId) && !usePluginStore.getState().isLoaded && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  const rt = runtimes.get(pluginId);
  if (!rt) throw new Error('The plugin is not running');
  return rt;
}

/** Ask a plugin for the HTML of one of its panels (or with `kind` "folderView", of a bar above the file list). */
export async function renderPluginPanel(
  pluginId: string,
  panelId: string,
  place?: PanelPlace,
  kind: 'panel' | 'folderView' = 'panel',
): Promise<string | { html: string; grids?: Record<string, unknown>; code?: Record<string, unknown>; trees?: unknown; charts?: unknown; lists?: unknown; json?: unknown; logs?: unknown }> {
  const rt = await runtimeOf(pluginId);
  if (!place) return rt.request('panel_render', { id: panelId });
  const { runInFolder } = await import('../lib/pluginBridge');
  return runInFolder(
    pluginId,
    place.folder,
    (invocation, folder, connection) => rt.request(kind === 'folderView' ? 'folder_view_render' : 'panel_render', { id: panelId, invocation, folder, state: place.state ?? null, connection }),
    place.server,
  );
}

/**
 * Tell a plugin a button in its panel was pressed. Resolves true if the panel should be redrawn.
 * `grants`: files the action may also read (dropped on an <fp-drop>, or picked there).
 */
export async function sendPluginPanelAction(
  pluginId: string,
  panelId: string,
  action: string,
  values: Record<string, unknown>,
  place?: PanelPlace,
  kind: 'panel' | 'folderView' = 'panel',
  grants: Grant[] = [],
): Promise<boolean> {
  const rt = await runtimeOf(pluginId);
  let r: { rerender?: boolean; toast?: unknown } | undefined;
  if (!place && !grants.length) r = await rt.request('panel_action', { id: panelId, action, values });
  else {
    const { runInFolder } = await import('../lib/pluginBridge');
    const at = place ?? { folder: null };
    r = await runInFolder(
      pluginId,
      at.folder,
      (invocation, folder, connection) => rt.request(kind === 'folderView' ? 'folder_view_action' : 'panel_action', { id: panelId, action, values, invocation, folder, state: at.state ?? null, connection }),
      at.server,
      grants,
    );
  }
  // onAction may return { toast } to say how it went.
  if (r?.toast) showPluginToast(pluginId, r.toast);
  return !!r?.rerender;
}

/** An app event for a plugin that listens (FilePilotAPI.events.on). */
export function sendPluginEvent(pluginId: string, name: string, data: unknown) {
  runtimes.get(pluginId)?.request('app_event', { name, data }).catch(() => {});
}

/** Marks for the files of a folder, from a plugin's registerDecorations. */
export async function pluginDecorations(pluginId: string, folder: Record<string, unknown>): Promise<unknown> {
  const rt = runtimes.get(pluginId);
  if (!rt) return [];
  return rt.request('decorate', folder);
}

/** A toast from a plugin (onAction's { toast } or FilePilotAPI.ui.toast): its words, with the plugin's name under them. */
export function showPluginToast(pluginId: string, raw: unknown, onChoice?: (id: string | null) => void): string {
  const o = (raw && typeof raw === 'object' ? raw : { text: raw }) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (v === undefined || v === null ? '' : String(v).slice(0, max));
  const tone = String(o.tone ?? o.type ?? 'info');
  const type = tone === 'ok' || tone === 'success' ? 'success' : tone === 'error' ? 'error' : tone === 'warn' || tone === 'warning' ? 'warning' : 'info';
  const name = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? 'A plugin';
  const title = str(o.title, 120);
  const text = str(o.text ?? o.message, 400);
  let chosen = false;
  const actions = (Array.isArray(o.actions) ? o.actions : []).slice(0, 3).map((a) => {
    const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    const id = str(x.id, 80);
    return {
      label: str(x.label ?? x.id, 40),
      onClick: () => {
        chosen = true;
        onChoice?.(id);
      },
    };
  });
  const seconds = Number(o.seconds);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? Math.min(60, seconds) * 1000 : type === 'error' || actions.length ? 8000 : 4000;
  const id = useToastStore.getState().addToast(text || title || name, type, duration, actions.length ? actions : undefined, { title: text ? title : undefined, source: name, onClose: () => !chosen && onChoice?.(null) });
  return id;
}

/** The choices a plugin gives for one of its settings (registerSetting with options: async () => [...]). */
export async function pluginSettingChoices(pluginId: string, key: string): Promise<SettingChoice[]> {
  const rt = runtimes.get(pluginId);
  if (!rt) throw new Error('The plugin is not running');
  return cleanChoices(await rt.request('setting_options', { key }));
}

/** A button of a plugin connection's note (connection_action). */
export async function sendConnectionAction(pluginId: string, method: string, params: Record<string, unknown>): Promise<any> {
  const rt = runtimes.get(pluginId);
  if (!rt) throw new Error('The plugin is not running');
  return rt.request(method, params);
}

/** Tell a plugin which files were uploaded (onUpload); what it reports back. */
export async function sendUploads(pluginId: string, files: unknown[], kind: 'uploads' | 'changes' = 'uploads'): Promise<unknown> {
  const rt = runtimes.get(pluginId);
  if (!rt) return undefined;
  return rt.request(kind === 'changes' ? 'changes_done' : 'uploads_done', { files });
}

/** Run a plugin's Test of its settings. A failure is a result, not an error. */
export async function runPluginCheck(pluginId: string): Promise<CheckResult> {
  const rt = runtimes.get(pluginId);
  if (!rt) return { ok: false, message: 'The plugin is not running', details: [] };
  try {
    return cleanCheck(await rt.request('check_run', {}));
  } catch (err: any) {
    return { ok: false, message: err?.message || String(err), details: [] };
  }
}

/** Write chunks of one read stream to the backend in order. */
const streamChains = new Map<string, Promise<unknown>>();

/** A plugin turned off or removed: its route ends and the programs it keeps running stop. */
async function letGo(pluginId: string) {
  const { letGoOf } = await import('../lib/pluginRoutes');
  await letGoOf(pluginId).catch(() => {});
  const { closeDatabasesOf } = await import('../lib/pluginDatabase');
  await closeDatabasesOf(pluginId).catch(() => {});
  const { closeMongoOf } = await import('../lib/pluginMongo');
  await closeMongoOf(pluginId).catch(() => {});
  const { closeNetOf } = await import('../lib/pluginNet');
  await closeNetOf(pluginId).catch(() => {});
  const { forgetKitOf } = await import('../lib/pluginKitApi');
  forgetKitOf(pluginId);
  const { stopEventsOf } = await import('../lib/pluginEvents');
  stopEventsOf(pluginId);
}

export async function handlePluginCall(pluginId: string, pluginName: string, method: string, args: unknown[]): Promise<unknown> {
  const settingKey = (key: unknown) => `plugin:${pluginId}:${String(key)}`;
  switch (method) {
    case 'ctx':
      return handleContextCall(pluginId, args);
    case 'connectionSsh': {
      const { connectionSsh } = await import('../lib/pluginConnections');
      return connectionSsh(pluginId, pluginName, !!manifests.get(pluginId)?.permissions?.includes('ssh'), args, sshConsent);
    }
    case 'startProgram':
    case 'programStatus':
    case 'stopProgram':
    case 'dataFolder':
    case 'setRoute':
    case 'connections':
    case 'reconnect':
    case 'tryConnection':
    case 'probeProxy': {
      const { handleRouteCall } = await import('../lib/pluginRoutes');
      return handleRouteCall(pluginId, pluginName, manifests.get(pluginId)?.permissions ?? [], method, args);
    }
    case 'dbServers':
    case 'dbFiles':
    case 'dbForgetFile':
    case 'dbPickFile':
    case 'dbOpen':
    case 'dbQuery':
    case 'dbCancel':
    case 'dbClose':
    case 'dbExport':
    case 'dbDump':
    case 'dbImport':
    case 'dbFindConfigs':
    case 'dbSnapshot':
    case 'dbSnapshots':
    case 'dbRestore':
    case 'dbCopy':
    case 'dbReadTable':
    case 'dbSaveBack': {
      const { handleDatabaseCall } = await import('../lib/pluginDatabase');
      return handleDatabaseCall(pluginId, pluginName, manifests.get(pluginId)?.permissions ?? [], method, args);
    }
    case 'mongoServers':
    case 'mongoFindConfigs':
    case 'mongoOpen':
    case 'mongoDatabases':
    case 'mongoCollections':
    case 'mongoFind':
    case 'mongoCount':
    case 'mongoAggregate':
    case 'mongoWrite':
    case 'mongoCommand':
    case 'mongoCancel':
    case 'mongoClose':
    case 'mongoExport':
    case 'mongoImport':
    case 'mongoBackup':
    case 'mongoRestore':
    case 'mongoCopy':
    case 'mongoSnapshot':
    case 'mongoSnapshots':
    case 'mongoRestoreSnapshot': {
      const { handleMongoCall } = await import('../lib/pluginMongo');
      return handleMongoCall(pluginId, pluginName, manifests.get(pluginId)?.permissions ?? [], method, args);
    }
    case 'uiConfirm':
    case 'uiForm':
    case 'uiPick':
    case 'uiToast':
    case 'uiOpenLink':
    case 'uiCopy':
    case 'storageGet':
    case 'storageSet':
    case 'storageDelete':
    case 'storageKeys':
    case 'panelMeta':
    case 'statusSet':
    case 'statusRemove':
    case 'eventsOn':
    case 'decorationsOn': {
      const { handleKitCall } = await import('../lib/pluginKitApi');
      return handleKitCall(pluginId, pluginName, manifests.get(pluginId)?.permissions ?? [], method, args);
    }
    case 'netServers':
    case 'netConnect':
    case 'netRead':
    case 'netWrite':
    case 'netClose': {
      const { handleNetCall } = await import('../lib/pluginNet');
      return handleNetCall(pluginId, pluginName, manifests.get(pluginId)?.permissions ?? [], method, args);
    }
    case 'findProgram': {
      if (!manifests.get(pluginId)?.permissions?.includes('programs')) throw new Error(`${pluginName} has no permission to open programs (it needs "programs")`);
      const { findProgram } = await import('../lib/tauri-api');
      const candidates = (Array.isArray(args[0]) ? args[0] : [args[0]]).map((c) => String(c ?? '')).filter(Boolean);
      const found = await findProgram(candidates);
      return found ? { path: found.path, name: found.name } : null;
    }
    case 'http': {
      const manifest = manifests.get(pluginId);
      if (!manifest?.permissions?.includes('network')) throw new Error(`${pluginName} has no permission to use the internet (it needs "network")`);
      const [url, options] = args as [string, { method?: string; headers?: Record<string, string>; body?: string; viaRoute?: boolean; via?: string }];
      const viaRoute = options?.viaRoute === true;
      if (viaRoute && !manifest?.permissions?.includes('proxy')) throw new Error(`${pluginName} has no route to send requests through (it needs "proxy")`);
      const { webRequest } = await import('../lib/tauri-api');
      // Through a saved SSH server (FilePilot 0.9.1): a web service only that server reaches, e.g. its 127.0.0.1.
      if (typeof options?.via === 'string' && options.via) {
        if (viaRoute) throw new Error('A request goes through a server (via) or through the route (viaRoute), not both');
        const { viaCredentials } = await import('../lib/pluginNet');
        let target = url;
        try {
          target = new URL(url).host;
        } catch {
          // Said by the backend.
        }
        const v = await viaCredentials(pluginId, pluginName, options.via, target);
        return webRequest({ url, method: options?.method, headers: options?.headers, body: options?.body, publicOnly: false, via: v.ssh });
      }
      return webRequest({ url, method: options?.method, headers: options?.headers, body: options?.body, publicOnly: true, routeOwner: viaRoute ? pluginId : undefined });
    }
    case 'getSetting': {
      const known = usePluginStore.getState().registeredSettings.find((x) => x.pluginId === pluginId && x.key === String(args[0]));
      // Secret settings come from the keychain; keys a plugin keeps for itself (not settings) from the database.
      const saved = known ? await readSetting(pluginId, known.key, known.type) : await invoke<string | null>('get_setting', { key: settingKey(args[0]) });
      if (saved !== null && saved !== undefined) return saved;
      // Not saved yet: the default the settings form shows.
      return known && known.default !== undefined && known.default !== null ? String(known.default) : null;
    }
    case 'saveSetting': {
      const known = usePluginStore.getState().registeredSettings.find((x) => x.pluginId === pluginId && x.key === String(args[0]));
      if (known) await writeSetting(pluginId, known.key, String(args[1] ?? ''), known.type);
      else await invoke('save_setting', { key: settingKey(args[0]), value: String(args[1] ?? '') });
      return null;
    }
    case 'getSecret':
      return (await invoke<string | null>('get_plugin_secret', { pluginId, key: String(args[0] ?? '') })) ?? null;
    case 'saveSecret':
      await invoke('set_plugin_secret', { pluginId, key: String(args[0] ?? ''), value: String(args[1] ?? '') });
      return null;
    case 'notify': {
      const [title, body] = args.map((a) => String(a ?? '').slice(0, 300));
      // A toast, not a dialog: a plugin must not be able to interrupt the user.
      useToastStore.getState().addToast(`${pluginName}: ${title}${body ? ` — ${body}` : ''}`, 'info');
      return null;
    }
    case 'pushChunk': {
      const streamId = String(args[0]);
      const bytes = args[1] instanceof Uint8Array ? args[1] : new Uint8Array(0);
      const prev = streamChains.get(streamId) || Promise.resolve();
      const next = prev.then(() => invoke('plugin_push_chunk', { streamId, chunkBase64: uint8ArrayToBase64(bytes) }));
      // After a failed push the later ones are skipped; read_file reports the error.
      streamChains.set(streamId, next);
      await next;
      return null;
    }
    default:
      throw new Error(`Unknown call: ${method}`);
  }
}

// ── Zustand Store ──────────────────────────────────────────────────────

/** Manifests of the running plugins, for the bridge. */
const manifests = new Map<string, PluginManifest>();

export const usePluginStore = create<PluginState>((set, get) => {
  const appendLog = (pluginId: string, level: string, message: string) =>
    set((s) => ({
      logs: { ...s.logs, [pluginId]: [...(s.logs[pluginId] ?? []), { at: new Date().toISOString(), level, message: message.slice(0, 2000) }].slice(-KEEP_LOG) },
    }));
  connectBridge(
    (id) => {
      const runtime = runtimes.get(id);
      const manifest = manifests.get(id);
      return runtime && manifest ? { runtime, manifest } : undefined;
    },
    appendLog
  );

  // The backend asks a plugin connection to do something.
  listen<{ request_id: string; plugin_id: string; method: string; params: any }>('plugin_request', async (event) => {
    const { request_id, plugin_id, method, params } = event.payload;
    const respond = (success: boolean, value: unknown) =>
      invoke('respond_plugin_request', { requestId: request_id, success, value });
    const rt = runtimes.get(plugin_id);
    if (!rt) {
      await respond(false, `The plugin "${plugin_id}" is not running. Turn it on in Plugins (sidebar).`).catch(() => {});
      return;
    }
    try {
      if (method === 'read_file') {
        const streamId = params.stream_id;
        let error: unknown = null;
        try {
          await rt.request('read_file', params);
        } catch (e) {
          error = e;
        }
        // Wait for every chunk to reach the backend, then close the stream.
        await (streamChains.get(streamId) || Promise.resolve()).catch((e) => (error = error || e));
        streamChains.delete(streamId);
        await invoke('plugin_close_stream', { streamId }).catch(() => {});
        await respond(!error, error ? String((error as Error).message || error) : {});
        return;
      }
      if (method === 'write_chunk') {
        const data = base64ToUint8Array(params.data);
        await rt.request('write_chunk', { stream_id: params.stream_id, data }, [data.buffer]);
        await respond(true, {});
        return;
      }
      const value = await rt.request(method, params || {});
      if (method === 'connect' || method === 'disconnect') {
        const { noteConnected, noteDisconnected } = await import('../lib/pluginConnections');
        if (method === 'connect') noteConnected(params?.session, value);
        else noteDisconnected(params?.session);
      }
      await respond(true, value ?? {});
    } catch (err: any) {
      await respond(false, err?.message || String(err)).catch(() => {});
    }
  });

  /** A setting declared (manifest or code); a later one with the same key replaces it. */
  const addSetting = (st: RegisteredSetting) => {
    set((s) => ({ registeredSettings: [...s.registeredSettings.filter((x) => x.pluginId !== st.pluginId || x.key !== st.key), st] }));
    useSetupState.getState().invalidate(st.pluginId);
  };

  return {
    plugins: [],
    registeredProtocols: {},
    registeredPanels: [],
    registeredSettings: [],
    registeredChecks: [],
    uploadListeners: [],
    changeListeners: [],
    loadErrors: {},
    panelRevisions: {},
    panelMeta: {},
    statusItems: [],
    decorators: [],
    registeredCommands: [],
    registeredPreviews: [],
    registeredFolderViews: [],
    logs: {},
    devPaths: devPaths(),
    isLoaded: false,

    addDevPlugin: async (path) => {
      // Checks the folder (manifest, entry, permissions) before adding it.
      await invoke('read_dev_plugin', { path });
      const paths = [...get().devPaths.filter((p) => p !== path), path];
      saveDurable(DEV_KEY, JSON.stringify(paths));
      set({ devPaths: paths });
      await get().initializePlugins();
    },

    removeDevPlugin: async (path) => {
      const paths = get().devPaths.filter((p) => p !== path);
      saveDurable(DEV_KEY, JSON.stringify(paths));
      set({ devPaths: paths });
      await get().initializePlugins();
    },

    clearLog: (pluginId) => set((s) => ({ logs: { ...s.logs, [pluginId]: [] } })),

    initializePlugins: async () => {
      // Which connections go through a plugin's route (badges); kept by the backend.
      void import('./routeStore').then((m) => m.useRouteStore.getState().load());
      // Runs one at a time: two overlapping loads (startup in React dev mode,
      // install + toggle) would interleave and start plugins twice.
      const previous = pluginInitQueue;
      let release!: () => void;
      pluginInitQueue = new Promise<void>((r) => (release = r));
      await previous;
      try {
        for (const rt of runtimes.values()) rt.terminate();
        // Started again, they listen again (FilePilotAPI.events.on).
        void import('../lib/pluginEvents').then((m) => m.stopAllEvents());
        runtimes.clear();
        manifests.clear();
        unregisterPluginSteps();
        set({
          isLoaded: false,
          registeredPanels: [],
          registeredSettings: [],
          registeredChecks: [],
          uploadListeners: [],
          changeListeners: [],
          registeredProtocols: {},
          registeredCommands: [],
          registeredPreviews: [],
          registeredFolderViews: [],
          loadErrors: {},
          panelMeta: {},
          statusItems: [],
          decorators: [],
        });

        // Plugins being developed are read from their folders and take the
        // place of an installed copy with the same id.
        const dev: (PluginDetails & { script: string; stamp: number })[] = [];
        const devErrors: Record<string, string> = {};
        for (const path of get().devPaths) {
          try {
            const d = await invoke<{ manifest: PluginManifest; script: string; stamp: number; icon?: string | null }>('read_dev_plugin', { path });
            dev.push({ manifest: d.manifest, enabled: true, dev: path, script: d.script, stamp: d.stamp, icon: d.icon ?? undefined });
            devStamps.set(path, d.stamp);
          } catch (err: any) {
            devErrors[`dev:${path}`] = err?.message || String(err);
          }
        }
        const installed: PluginDetails[] = await invoke('list_plugins');
        const list: PluginDetails[] = [
          ...installed.filter((p) => !dev.some((d) => d.manifest.id === p.manifest.id)),
          ...dev.map(({ manifest, enabled, dev: path, icon }) => ({ manifest, enabled, dev: path, icon })),
        ];
        set({ plugins: list, loadErrors: devErrors });

        for (const item of list) {
          if (!item.enabled) continue;
          const manifest = item.manifest;
          try {
            const problems = checkContributions(manifest);
            if (problems.length) throw new Error(`manifest.json: ${problems.join('; ')}`);
            const script: string = item.dev
              ? dev.find((d) => d.dev === item.dev)!.script
              : await invoke('load_plugin_script', { pluginId: manifest.id });
            manifests.set(manifest.id, manifest);
            // Settings listed in manifest.json, before the code may add more.
            for (const raw of Array.isArray(manifest.settings) ? manifest.settings : []) {
              const st = raw && typeof raw === 'object' ? normalizeSetting(manifest.id, raw as Record<string, unknown>) : null;
              if (st) addSetting(st);
            }
            const rt = await startPlugin(manifest, script, {
              onRegisterContribution: (kind, id) => {
                const c = manifest.contributes ?? {};
                if (kind === 'step') {
                  const step = c.steps?.find((x) => x.id === id);
                  if (step) registerPluginSteps(manifest, [step]);
                } else if (kind === 'command') {
                  const cmd = c.commands?.find((x) => x.id === id);
                  if (cmd)
                    set((s) => ({
                      registeredCommands: [...s.registeredCommands.filter((x) => x.pluginId !== manifest.id || x.id !== id), { ...cmd, pluginId: manifest.id, pluginName: manifest.name }],
                    }));
                } else if (kind === 'folderView') {
                  const view = c.folderViews?.find((x) => x.id === id);
                  if (view)
                    set((s) => ({
                      registeredFolderViews: [...s.registeredFolderViews.filter((x) => x.pluginId !== manifest.id || x.id !== id), { ...view, pluginId: manifest.id, pluginName: manifest.name }],
                    }));
                } else {
                  const preview = c.previews?.find((x) => x.id === id);
                  if (preview)
                    set((s) => ({
                      registeredPreviews: [...s.registeredPreviews.filter((x) => x.pluginId !== manifest.id || x.id !== id), { ...preview, pluginId: manifest.id, pluginName: manifest.name }],
                    }));
                }
              },
              onRegisterProtocol: (scheme) =>
                set((s) => ({ registeredProtocols: { ...s.registeredProtocols, [scheme]: manifest.id } })),
              onRegisterPanel: (id, title, icon) =>
                set((s) => ({
                  registeredPanels: [
                    ...s.registeredPanels.filter((p) => p.pluginId !== manifest.id || p.id !== id),
                    { pluginId: manifest.id, id, title, icon, tabOnly: !!manifest.panels?.find((p) => p.id === id)?.tabOnly, shortcut: manifest.panels?.find((p) => p.id === id)?.shortcut },
                  ],
                })),
              onRegisterSetting: (raw) => {
                const st = normalizeSetting(manifest.id, raw);
                if (st) addSetting(st);
                else appendLog(manifest.id, 'error', `Ignored setting "${String(raw.key ?? '')}": a key is letters, digits, ".", "_" and "-"`);
              },
              onRegisterUploads: (kind) =>
                set((s) =>
                  kind === 'changes'
                    ? { changeListeners: s.changeListeners.includes(manifest.id) ? s.changeListeners : [...s.changeListeners, manifest.id] }
                    : { uploadListeners: s.uploadListeners.includes(manifest.id) ? s.uploadListeners : [...s.uploadListeners, manifest.id] },
                ),
              onRegisterCheck: () =>
                set((s) => ({ registeredChecks: s.registeredChecks.includes(manifest.id) ? s.registeredChecks : [...s.registeredChecks, manifest.id] })),
              onRefreshPanel: (id) =>
                set((s) => {
                  const k = `${manifest.id}:${id}`;
                  return { panelRevisions: { ...s.panelRevisions, [k]: (s.panelRevisions[k] || 0) + 1 } };
                }),
              onLog: (level, message) => {
                appendLog(manifest.id, level, message);
                const line = `[Plugin: ${manifest.name}] ${message}`;
                if (level === 'error') console.error(line);
                else if (level === 'warn') console.warn(line);
                else console.info(line);
              },
              onCall: (method, args, at) => {
                // ctx calls are named by what they do (ctx.readFile), with their own arguments.
                const isCtx = method === 'ctx';
                const name = isCtx ? `ctx.${String(args[1] ?? '')}` : method;
                return timed(manifest.id, isCtx ? 'ctx' : 'call', name, isCtx ? args[2] : args, () => handlePluginCall(manifest.id, manifest.name, method, args), at);
              },
            });
            // What FilePilot asks of it, timed too (the inspector).
            const ask = rt.request.bind(rt);
            rt.request = (method, params, transfer) => (method === 'inspect' ? ask(method, params, transfer) : timed(manifest.id, requestKind(method), method, inspectParams(method, params), () => ask(method, params, transfer)));
            markDeveloping(manifest.id, !!item.dev);
            runtimes.set(manifest.id, rt);
            // The inspector is open: where calls come from.
            if (useInspector.getState().open[manifest.id]) void rt.request('inspect', { on: true }).catch(() => {});
          } catch (err: any) {
            const message = err?.message || String(err);
            manifests.delete(manifest.id);
            appendLog(manifest.id, 'error', `Did not load: ${message}`);
            console.error(`[Plugins] ${manifest.name} did not load: ${message}`);
            set((s) => ({ loadErrors: { ...s.loadErrors, [manifest.id]: message } }));
          }
        }
        set({ isLoaded: true });
        watchDevPlugins();
      } catch (err) {
        console.error('[Plugins] Loading plugins failed:', err);
        set({ isLoaded: true });
      } finally {
        release();
      }
    },

    installPlugin: async (srcPath: string) => {
      await invoke('install_plugin', { srcPath });
      await get().initializePlugins();
    },

    deletePlugin: async (pluginId: string) => {
      await letGo(pluginId);
      runtimes.get(pluginId)?.terminate();
      runtimes.delete(pluginId);
      await invoke('delete_plugin', { pluginId });
      await get().initializePlugins();
    },

    togglePlugin: async (pluginId: string, enabled: boolean) => {
      if (!enabled) await letGo(pluginId);
      await invoke('toggle_plugin', { pluginId, enabled });
      await get().initializePlugins();
    },
  };
});
