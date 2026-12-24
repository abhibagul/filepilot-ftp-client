/**
 * A plugin's connection type opened through a saved SSH server, e.g. the
 * files of a Docker container on that server: a panel of the plugin opens it
 * (ctx.openConnection) in a file tab, and the connection runs its commands
 * over SSH on that server (conn.ssh). FilePilot remembers which server each
 * such connection goes through; the plugin never chooses it.
 */
import { create } from 'zustand';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';
import { isProduction } from './connectionMeta';

/** A note a plugin connection shows above its files, with buttons of its own. */
export interface ConnectionBanner {
  text: string;
  tone: 'info' | 'warn';
  actions: { id: string; label: string; confirm?: string }[];
}

interface Through {
  pluginId: string;
  pluginName: string;
  /** The open SSH connection it goes through. */
  server: string;
  /** Its saved connection, to connect again when that one was closed. */
  profileId: string | null;
  /** FilePilot's connection id, once connected. */
  connectionId?: string;
  /** The note it shows, as the plugin answered "connect" (before the id is known). */
  banner?: ConnectionBanner;
}

/** By session (the option "fp_session" the provider sends with every request). */
const through = new Map<string, Through>();

export const usePluginConnections = create<{
  banners: Record<string, ConnectionBanner>;
  busy: Record<string, string>;
}>(() => ({ banners: {}, busy: {} }));

const MAX_OPTIONS = 16;

/** The connection type of a plugin (its manifest "protocol"), if it registered one. */
export type SchemeOf = (pluginId: string) => string | undefined;

/**
 * Open the plugin's connection type in a file tab, through `server`, from a
 * panel the person is using. The same one (same options) open already: its
 * tab comes to the front.
 */
export async function openPluginConnection(
  pluginId: string,
  pluginName: string,
  scheme: string,
  server: string,
  raw: unknown,
): Promise<void> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { title?: unknown; options?: unknown; path?: unknown };
  const title = String(o.title ?? pluginName).replace(/[\r\n]+/g, ' ').slice(0, 80) || pluginName;
  const path = typeof o.path === 'string' && o.path.startsWith('/') && !o.path.includes('\0') ? o.path : '/';
  const given = (o.options && typeof o.options === 'object' ? o.options : {}) as Record<string, unknown>;
  const options: Record<string, string> = {};
  for (const [k, v] of Object.entries(given).slice(0, MAX_OPTIONS)) {
    if (!/^[A-Za-z][\w.-]{0,40}$/.test(k) || k.startsWith('fp_') || k === 'plugin_id' || k === 'custom_protocol_name') continue;
    options[k] = String(v ?? '').slice(0, 1000);
  }
  const cs = useConnectionStore.getState();
  const serverSession = cs.sessions[server];
  if (!serverSession) throw new Error('The server is no longer connected');
  if (!cs.sshCredentials(server)) throw new Error('That server is not an SFTP (SSH) connection');
  const fs = useFileSystemStore.getState();

  // Open already (same plugin, server and options): show its tab.
  const key = JSON.stringify(options);
  for (const t of through.values()) {
    if (t.pluginId !== pluginId || t.server !== server || !t.connectionId) continue;
    const open = cs.sessions[t.connectionId];
    if (!open || JSON.stringify(withoutOwn(open.request.options)) !== key) continue;
    const tab = fs.tabs.find((x) => x.connectionId === t.connectionId && (x.type ?? 'file-browser') === 'file-browser');
    if (tab) {
      fs.setActiveTabId(tab.id);
      if (typeof o.path === 'string') await useFileSystemStore.getState().navigateRemote(t.connectionId, path);
      return;
    }
  }

  const session = crypto.randomUUID();
  through.set(session, { pluginId, pluginName, server, profileId: serverSession.profileId });
  let info;
  try {
    info = await cs.connect({
      protocol: 'custom',
      host: title,
      options: { ...options, plugin_id: pluginId, custom_protocol_name: scheme, fp_session: session },
    });
  } catch (e) {
    through.delete(session);
    throw e;
  }
  const t = through.get(session)!;
  t.connectionId = info.connection_id;
  if (t.banner) setBanner(info.connection_id, t.banner);
  fs.addTab(title, info.connection_id);
  await useFileSystemStore.getState().navigateRemote(info.connection_id, path);
}

const withoutOwn = (options: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(options ?? {}).filter(([k]) => !k.startsWith('fp_') && k !== 'plugin_id' && k !== 'custom_protocol_name'));

/** The plugin answered "connect" for a session: keep the note it shows. */
export function noteConnected(session: unknown, value: unknown) {
  const t = through.get(String(session ?? ''));
  const banner = value && typeof value === 'object' ? (value as { banner?: ConnectionBanner }).banner : undefined;
  if (!t) return;
  t.banner = banner;
  // Connecting ends after the plugin answers: openPluginConnection shows it then.
  if (t.connectionId) setBanner(t.connectionId, banner);
}

function setBanner(connectionId: string, banner: ConnectionBanner | undefined) {
  usePluginConnections.setState((s) => {
    const banners = { ...s.banners };
    if (banner && (banner.text || banner.actions.length)) banners[connectionId] = banner;
    else delete banners[connectionId];
    return { banners };
  });
}

/** The connection was closed. */
export function noteDisconnected(session: unknown) {
  const t = through.get(String(session ?? ''));
  if (!t) return;
  through.delete(String(session));
  if (t.connectionId) setBanner(t.connectionId, undefined);
}

/** conn.ssh(command) of a plugin connection: on the server it goes through. */
export async function connectionSsh(
  pluginId: string,
  pluginName: string,
  hasSsh: boolean,
  args: unknown[],
  consent: (pluginId: string, name: string, server: string, interactive: boolean) => Promise<void>,
): Promise<string> {
  const t = through.get(String(args[0] ?? ''));
  if (!t || t.pluginId !== pluginId) throw new Error('This connection does not go through a server (open it from a panel of the plugin)');
  if (!hasSsh) throw new Error(`${pluginName} has no permission to run SSH commands (it needs "ssh")`);
  const cs = useConnectionStore.getState();
  let server = t.server;
  if (!cs.sessions[server]) {
    // The server's own tab was closed: connect to it again, out of sight.
    const profile = t.profileId ? cs.profiles.find((p) => p.id === t.profileId) : undefined;
    if (!profile) throw new Error('The server this goes through was disconnected');
    server = (await cs.connectInBackground(profile)).connectionId;
    t.server = server;
  }
  const profile = t.profileId ? useConnectionStore.getState().profiles.find((p) => p.id === t.profileId) : undefined;
  if (profile && isProduction(profile)) throw new Error(`${profile.name} is a production server: ${pluginName} may not run commands on it here`);
  await consent(pluginId, pluginName, server, true);
  const credentials = useConnectionStore.getState().sshCredentials(server);
  if (!credentials) throw new Error('That server is not an SFTP (SSH) connection');
  return api.executeSshCommand(credentials, String(args[1] ?? ''));
}

/** A button of a connection's note: the plugin does it, then the folder is listed again. */
export async function runBannerAction(
  connectionId: string,
  action: { id: string; label: string; confirm?: string },
  request: (pluginId: string, method: string, params: Record<string, unknown>) => Promise<any>,
): Promise<void> {
  const entry = [...through.entries()].find(([, t]) => t.connectionId === connectionId);
  if (!entry) return;
  const [session, t] = entry;
  if (action.confirm && !(await useModalStore.getState().confirm(action.label, action.confirm, { confirmLabel: action.label }))) return;
  usePluginConnections.setState((s) => ({ busy: { ...s.busy, [connectionId]: action.id } }));
  try {
    const r = await request(t.pluginId, 'connection_action', { session, action: action.id });
    if (r?.banner) setBanner(connectionId, r.banner);
    if (r?.message) useToastStore.getState().addToast(`${t.pluginName}: ${String(r.message)}`, 'success');
  } catch (e: any) {
    useToastStore.getState().addToast(`${t.pluginName}: ${e?.message || String(e)}`, 'error', 8000);
  } finally {
    usePluginConnections.setState((s) => {
      const busy = { ...s.busy };
      delete busy[connectionId];
      return { busy };
    });
  }
  const fs = useFileSystemStore.getState();
  const tab = fs.tabs.find((x) => x.connectionId === connectionId);
  if (tab) await fs.navigateRemote(connectionId, tab.id === fs.activeTabId ? fs.remotePath : tab.remotePath).catch(() => {});
}

/** For tests. */
export function _throughForTests() {
  return through;
}
