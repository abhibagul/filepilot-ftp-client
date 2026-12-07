import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { startPlugin, type PluginRuntime } from '../lib/pluginHost';
import { useToastStore } from './toastStore';

// ── Types ──────────────────────────────────────────────────────────────

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  entry?: string;
  /** Extra abilities the plugin asks for; see PERMISSION_LABELS. */
  permissions?: string[];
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
  }>;
}

export interface RegisteredPanel {
  pluginId: string;
  id: string;
  title: string;
  icon?: string;
}

export interface RegisteredSetting {
  pluginId: string;
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'boolean';
  default?: any;
}

export interface PluginDetails {
  manifest: PluginManifest;
  enabled: boolean;
}

interface PluginState {
  plugins: PluginDetails[];
  /** scheme -> plugin id */
  registeredProtocols: Record<string, string>;
  registeredPanels: RegisteredPanel[];
  registeredSettings: RegisteredSetting[];
  /** Why an enabled plugin is not running, by plugin id. */
  loadErrors: Record<string, string>;
  /** Bumped when a plugin asks for a panel to be drawn again ("pluginId:panelId"). */
  panelRevisions: Record<string, number>;
  isLoaded: boolean;

  initializePlugins: () => Promise<void>;
  installPlugin: (srcPath: string) => Promise<void>;
  deletePlugin: (pluginId: string) => Promise<void>;
  togglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
}

/** Running plugins, by id. */
const runtimes = new Map<string, PluginRuntime>();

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

/** Ask a plugin for the HTML of one of its panels. */
export function renderPluginPanel(pluginId: string, panelId: string): Promise<string> {
  const rt = runtimes.get(pluginId);
  if (!rt) return Promise.reject(new Error('The plugin is not running'));
  return rt.request('panel_render', { id: panelId });
}

/** Tell a plugin a button in its panel was pressed. Resolves true if the panel should be redrawn. */
export async function sendPluginPanelAction(
  pluginId: string,
  panelId: string,
  action: string,
  values: Record<string, string | boolean>
): Promise<boolean> {
  const rt = runtimes.get(pluginId);
  if (!rt) throw new Error('The plugin is not running');
  const r = await rt.request('panel_action', { id: panelId, action, values });
  return !!r?.rerender;
}

/** Write chunks of one read stream to the backend in order. */
const streamChains = new Map<string, Promise<unknown>>();

async function handlePluginCall(pluginId: string, pluginName: string, method: string, args: unknown[]): Promise<unknown> {
  const settingKey = (key: unknown) => `plugin:${pluginId}:${String(key)}`;
  switch (method) {
    case 'getSetting':
      return (await invoke<string | null>('get_setting', { key: settingKey(args[0]) })) ?? null;
    case 'saveSetting':
      await invoke('save_setting', { key: settingKey(args[0]), value: String(args[1] ?? '') });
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

export const usePluginStore = create<PluginState>((set, get) => {
  // The backend asks a plugin connection to do something.
  listen<{ request_id: string; plugin_id: string; method: string; params: any }>('plugin_request', async (event) => {
    const { request_id, plugin_id, method, params } = event.payload;
    const respond = (success: boolean, value: unknown) =>
      invoke('respond_plugin_request', { requestId: request_id, success, value });
    const rt = runtimes.get(plugin_id);
    if (!rt) {
      await respond(false, `The plugin "${plugin_id}" is not running. Enable it in Settings → Plugins.`).catch(() => {});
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
      await respond(true, value ?? {});
    } catch (err: any) {
      await respond(false, err?.message || String(err)).catch(() => {});
    }
  });

  return {
    plugins: [],
    registeredProtocols: {},
    registeredPanels: [],
    registeredSettings: [],
    loadErrors: {},
    panelRevisions: {},
    isLoaded: false,

    initializePlugins: async () => {
      // Runs one at a time: two overlapping loads (startup in React dev mode,
      // install + toggle) would interleave and start plugins twice.
      const previous = pluginInitQueue;
      let release!: () => void;
      pluginInitQueue = new Promise<void>((r) => (release = r));
      await previous;
      try {
        for (const rt of runtimes.values()) rt.terminate();
        runtimes.clear();
        set({ isLoaded: false, registeredPanels: [], registeredSettings: [], registeredProtocols: {}, loadErrors: {} });

        const list: PluginDetails[] = await invoke('list_plugins');
        set({ plugins: list });

        for (const item of list) {
          if (!item.enabled) continue;
          const manifest = item.manifest;
          try {
            const script: string = await invoke('load_plugin_script', { pluginId: manifest.id });
            const rt = await startPlugin(manifest, script, {
              onRegisterProtocol: (scheme) =>
                set((s) => ({ registeredProtocols: { ...s.registeredProtocols, [scheme]: manifest.id } })),
              onRegisterPanel: (id, title, icon) =>
                set((s) => ({
                  registeredPanels: [
                    ...s.registeredPanels.filter((p) => p.pluginId !== manifest.id || p.id !== id),
                    { pluginId: manifest.id, id, title, icon },
                  ],
                })),
              onRegisterSetting: (key, label, type, defaultValue) =>
                set((s) => ({
                  registeredSettings: [
                    ...s.registeredSettings.filter((x) => x.pluginId !== manifest.id || x.key !== key),
                    {
                      pluginId: manifest.id,
                      key,
                      label,
                      type: (['text', 'password', 'number', 'boolean'].includes(type) ? type : 'text') as RegisteredSetting['type'],
                      default: defaultValue,
                    },
                  ],
                })),
              onRefreshPanel: (id) =>
                set((s) => {
                  const k = `${manifest.id}:${id}`;
                  return { panelRevisions: { ...s.panelRevisions, [k]: (s.panelRevisions[k] || 0) + 1 } };
                }),
              onLog: (level, message) => {
                const line = `[Plugin: ${manifest.name}] ${message}`;
                if (level === 'error') console.error(line);
                else if (level === 'warn') console.warn(line);
                else console.info(line);
              },
              onCall: (method, args) => handlePluginCall(manifest.id, manifest.name, method, args),
            });
            runtimes.set(manifest.id, rt);
          } catch (err: any) {
            const message = err?.message || String(err);
            console.error(`[Plugins] ${manifest.name} did not load: ${message}`);
            set((s) => ({ loadErrors: { ...s.loadErrors, [manifest.id]: message } }));
          }
        }
        set({ isLoaded: true });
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
      runtimes.get(pluginId)?.terminate();
      runtimes.delete(pluginId);
      await invoke('delete_plugin', { pluginId });
      await get().initializePlugins();
    },

    togglePlugin: async (pluginId: string, enabled: boolean) => {
      await invoke('toggle_plugin', { pluginId, enabled });
      await get().initializePlugins();
    },
  };
});
