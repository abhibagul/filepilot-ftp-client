import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// ── Types ──────────────────────────────────────────────────────────────

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  entry?: string;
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
  render: (container: HTMLDivElement) => void;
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
  registeredProtocols: Record<string, any>;
  registeredPanels: RegisteredPanel[];
  registeredSettings: RegisteredSetting[];
  isLoaded: boolean;

  // Actions
  initializePlugins: () => Promise<void>;
  installPlugin: (srcPath: string) => Promise<void>;
  deletePlugin: (pluginId: string) => Promise<void>;
  togglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
  registerProtocol: (scheme: string, handler: any) => void;
  registerPanel: (pluginId: string, panelId: string, options: { title: string; icon?: string; render: (c: HTMLDivElement) => void }) => void;
  registerSetting: (pluginId: string, key: string, options: { label: string; type: any; default?: any }) => void;
}

/** Tail of the plugin (re)load queue; see initializePlugins. */
let pluginInitQueue: Promise<void> = Promise.resolve();

// ── Utility: Base64 Helpers ─────────────────────────────────────────────

function uint8ArrayToBase64(arr: Uint8Array): string {
  let binary = '';
  const len = arr.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return window.btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// ── Zustand Store ──────────────────────────────────────────────────────

export const usePluginStore = create<PluginState>((set, get) => {
  // Listen for Tauri IPC request events
  listen<{ request_id: string; plugin_id: string; method: string; params: any }>('plugin_request', async (event) => {
    const { request_id, plugin_id, method, params } = event.payload;
    const { registeredProtocols } = get();

    // Find a protocol registered by this plugin or just matching this plugin
    // In our system, the handler is associated with the protocol registered by the plugin.
    // Let's search registered protocols to find the one matching the plugin.
    let handler: any = null;
    for (const scheme in registeredProtocols) {
      if (registeredProtocols[scheme].pluginId === plugin_id) {
        handler = registeredProtocols[scheme].handler;
        break;
      }
    }

    if (!handler) {
      // Best-effort match: if the plugin itself registered generic handlers
      console.warn(`[Plugin Store] No protocol handler found for plugin ${plugin_id}`);
    }

    try {
      if (method === 'connect') {
        const res = await handler.connect(params);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: res || {},
        });
      } else if (method === 'disconnect') {
        await handler.disconnect();
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'list_dir') {
        const entries = await handler.listDir(params.path);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: entries,
        });
      } else if (method === 'mkdir') {
        await handler.mkdir(params.path, params.recursive);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'rmdir') {
        await handler.rmdir(params.path, params.recursive);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'stat') {
        const entry = await handler.stat(params.path);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: entry,
        });
      } else if (method === 'delete_file') {
        await handler.deleteFile(params.path);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'rename') {
        await handler.rename(params.from, params.to);
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'read_file') {
        const streamId = params.stream_id;
        // Chunks are pushed strictly one after another (separate invokes may
        // otherwise complete out of order), and the request is answered once.
        let chain: Promise<unknown> = Promise.resolve();
        let settled = false;
        let pushError: unknown = null;
        const finish = (success: boolean, value: unknown) => {
          if (settled) return;
          settled = true;
          chain = chain
            .then(() => invoke('plugin_close_stream', { streamId }))
            .catch(() => {})
            .then(() =>
              pushError
                ? invoke('respond_plugin_request', { requestId: request_id, success: false, value: String(pushError) })
                : invoke('respond_plugin_request', { requestId: request_id, success, value })
            );
        };
        try {
          await handler.readFile(
            params.path,
            params.offset || 0,
            // onChunk
            (chunk: Uint8Array | ArrayBuffer) => {
              const arr = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
              const chunkB64 = uint8ArrayToBase64(arr);
              chain = chain
                .then(() => (pushError ? undefined : invoke('plugin_push_chunk', { streamId, chunkBase64: chunkB64 })))
                .catch((e) => {
                  pushError = pushError || e;
                });
              return chain;
            },
            // onEnd
            () => finish(true, {}),
            // onError
            (err: any) => finish(false, String(err))
          );
        } catch (err) {
          finish(false, String(err));
        }
      } else if (method === 'write_file_start') {
        const streamId = params.stream_id;
        // Create active write session
        const session = await handler.writeFileStart(
          params.path,
          params.offset || 0,
          params.total_size || null
        );
        
        // Save session locally so write_chunk and write_file_end can refer to it
        if (!handler._writeSessions) {
          handler._writeSessions = new Map();
        }
        handler._writeSessions.set(streamId, session);

        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'write_chunk') {
        const streamId = params.stream_id;
        const session = handler._writeSessions?.get(streamId);
        if (!session) {
          throw new Error('Active write session not found');
        }

        const dataBytes = base64ToUint8Array(params.data);
        await session.writeChunk(dataBytes);

        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else if (method === 'write_file_end') {
        const streamId = params.stream_id;
        const session = handler._writeSessions?.get(streamId);
        if (session) {
          await session.writeEnd();
          handler._writeSessions.delete(streamId);
        }
        await invoke('respond_plugin_request', {
          requestId: request_id,
          success: true,
          value: {},
        });
      } else {
        throw new Error(`Unsupported method: ${method}`);
      }
    } catch (err: any) {
      console.error(`[Plugin Store] Error handling method ${method}:`, err);
      await invoke('respond_plugin_request', {
        requestId: request_id,
        success: false,
        value: err.toString(),
      });
    }
  });

  return {
    plugins: [],
    registeredProtocols: {},
    registeredPanels: [],
    registeredSettings: [],
    isLoaded: false,

    registerProtocol: (scheme: string, handler: any) => {
      set((state) => ({
        registeredProtocols: {
          ...state.registeredProtocols,
          [scheme]: {
            pluginId: (window as any)._currentLoadingPluginId || 'unknown',
            handler,
          },
        },
      }));
      console.log(`[Plugin Store] Registered protocol: ${scheme}`);
    },

    registerPanel: (pluginId: string, panelId: string, options: { title: string; icon?: string; render: (c: HTMLDivElement) => void }) => {
      set((state) => ({
        registeredPanels: [
          ...state.registeredPanels.filter(p => p.pluginId !== pluginId || p.id !== panelId),
          {
            pluginId,
            id: panelId,
            title: options.title,
            icon: options.icon,
            render: options.render,
          },
        ],
      }));
      console.log(`[Plugin Store] Registered panel: ${panelId} for plugin ${pluginId}`);
    },

    registerSetting: (pluginId: string, key: string, options: { label: string; type: any; default?: any }) => {
      set((state) => ({
        registeredSettings: [
          ...state.registeredSettings.filter(s => s.pluginId !== pluginId || s.key !== key),
          {
            pluginId,
            key,
            label: options.label,
            type: options.type,
            default: options.default,
          },
        ],
      }));
      console.log(`[Plugin Store] Registered setting: ${key} for plugin ${pluginId}`);
    },

    initializePlugins: async () => {
      // Runs one at a time: two overlapping loads (startup in React dev mode,
      // install + toggle) would interleave and register plugins twice.
      const previous = pluginInitQueue;
      let release!: () => void;
      pluginInitQueue = new Promise<void>((r) => (release = r));
      await previous;
      try {
        set({ isLoaded: false, registeredPanels: [], registeredSettings: [], registeredProtocols: {} });
        const list: PluginDetails[] = await invoke('list_plugins');
        set({ plugins: list });

        // Load each enabled plugin script
        for (const item of list) {
          if (item.enabled) {
            try {
              console.log(`[Plugin Store] Loading script for ${item.manifest.name}...`);
              const script: string = await invoke('load_plugin_script', { pluginId: item.manifest.id });
              
              // Set global loading plugin ID context so register functions know who is calling
              (window as any)._currentLoadingPluginId = item.manifest.id;

              // Safe sandbox execution context
              const sandboxApi = {
                registerProtocol: (scheme: string, handler: any) => get().registerProtocol(scheme, handler),
                registerPanel: (panelId: string, options: any) => get().registerPanel(item.manifest.id, panelId, options),
                registerSetting: (key: string, options: any) => get().registerSetting(item.manifest.id, key, options),
                log: (level: string, message: string) => console.log(`[Plugin: ${item.manifest.name}] [${level}] ${message}`),
                getSetting: async (key: string) => {
                  const dbKey = `plugin:${item.manifest.id}:${key}`;
                  const val: string | null = await invoke('get_setting', { key: dbKey });
                  return val;
                },
                saveSetting: async (key: string, val: string) => {
                  const dbKey = `plugin:${item.manifest.id}:${key}`;
                  await invoke('save_setting', { key: dbKey, value: val });
                }
              };

              // Evaluate script inside scoped wrapper
              const run = new Function('FilePilotAPI', script);
              run(sandboxApi);

              console.log(`[Plugin Store] Successfully loaded plugin: ${item.manifest.name}`);
            } catch (err) {
              console.error(`[Plugin Store] Failed to load plugin script for ${item.manifest.id}:`, err);
            }
          }
        }

        // Clean up context
        delete (window as any)._currentLoadingPluginId;
        set({ isLoaded: true });
      } catch (err) {
        console.error('[Plugin Store] Initialization failed:', err);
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
      await invoke('delete_plugin', { pluginId });
      await get().initializePlugins();
    },

    togglePlugin: async (pluginId: string, enabled: boolean) => {
      await invoke('toggle_plugin', { pluginId, enabled });
      await get().initializePlugins();
    },
  };
});
