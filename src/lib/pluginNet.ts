/**
 * Plugin calls for network connections ("sockets" permission): FilePilotAPI.net.connect, read, write, close;
 * and web requests through a saved SSH server (http with { via }). Checked here; the backend (commands/net,
 * commands/web) connects, does TLS, and refuses an address on this computer or the local network unless the
 * person allowed it here.
 *
 * - Internet addresses: freely.
 * - This computer or the local network: the person is asked once for that address and port, for that plugin.
 * - Through a saved SSH connection (a service only the server reaches): the person allows that server once.
 * - A connection a plugin opened is that plugin's (the backend checks).
 */
import { invoke } from '@tauri-apps/api/core';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction } from './connectionMeta';
import { resolveConnection } from './macroSandbox';
import { sshServers } from './pluginDatabase';

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const localKey = (pluginId: string, target: string) => `plugin-consent:${pluginId}:net-local:${target.toLowerCase()}`;
const viaKey = (pluginId: string, profileId: string) => `plugin-consent:${pluginId}:net-via:${profileId}`;

export interface NetInfo {
  id: string;
  remote: string;
  tls: boolean;
  tunnel: boolean;
}

/** Which connections are each plugin's: for its activity and to close them all. */
const opened = new Map<string, { pluginId: string; remote: string; production: boolean }>();

/** The person allows the plugin to reach services through `profileId` (asked once). */
async function viaConsent(pluginId: string, pluginName: string, profileId: string, target: string) {
  const profile = useConnectionStore.getState().profiles.find((p) => p.id === profileId);
  if (!profile) throw new Error('That saved connection is not there anymore');
  if (String(profile.protocol).toLowerCase() !== 'sftp') throw new Error(`${profile.name} is not an SSH (SFTP) connection: services can only be reached through SSH`);
  if ((await api.getSetting(viaKey(pluginId, profileId)).catch(() => null)) === 'true') return profile;
  const ok = await useModalStore
    .getState()
    .confirm(
      'Allow connections through this server?',
      `“${pluginName}” wants to connect to services through ${profile.name} (now ${target}), over its SSH connection.${isProduction(profile) ? ' It is marked as production.' : ''} Allow it for this plugin from now on?`,
      { confirmLabel: 'Allow' },
    );
  if (!ok) throw new Error(`You did not allow ${pluginName} to use ${profile.name}`);
  await api.saveSetting(viaKey(pluginId, profileId), 'true');
  return profile;
}

/** The SSH credentials of a saved server the plugin may go through. */
export async function viaCredentials(pluginId: string, pluginName: string, profileId: string, target: string) {
  const profile = await viaConsent(pluginId, pluginName, profileId, target);
  const conn = await resolveConnection(profile.id);
  const ssh = useConnectionStore.getState().sshCredentials(conn);
  if (!ssh) throw new Error(`${profile.name} is not an SSH connection`);
  return { ssh, production: isProduction(profile), name: profile.name };
}

/** Connect: an internet address at once; this computer or the local network once the person allowed it. */
export async function netConnect(pluginId: string, pluginName: string, raw: unknown): Promise<NetInfo & { production: boolean }> {
  const o = obj(raw);
  const host = String(o.host ?? '').trim();
  const port = Math.floor(Number(o.port));
  if (!host) throw new Error('Give the host to connect to');
  if (!(port > 0 && port < 65536)) throw new Error('Give the port (1–65535)');
  const spec = { host, port, tls: o.tls === true, insecureTls: o.insecureTls === true, serverName: typeof o.serverName === 'string' && o.serverName ? o.serverName : undefined, allowLocal: false };
  let ssh: unknown = null;
  let production = false;
  if (typeof o.via === 'string' && o.via) {
    const v = await viaCredentials(pluginId, pluginName, o.via, `${host}:${port}`);
    ssh = v.ssh;
    production = v.production;
  } else {
    spec.allowLocal = (await api.getSetting(localKey(pluginId, `${host}:${port}`)).catch(() => null)) === 'true';
  }
  let info: NetInfo;
  try {
    info = await invoke<NetInfo>('net_connect', { owner: pluginId, spec, ssh });
  } catch (err) {
    const text = String((err as Error)?.message ?? err);
    if (!text.startsWith('LOCAL_ADDRESS ')) throw new Error(text);
    // An address on this computer or the local network: the person says whether this plugin may reach it.
    const [, target, ip] = text.split(' ');
    const ok = await useModalStore
      .getState()
      .confirm(
        'Allow a connection on your network?',
        `“${pluginName}” wants to connect to ${target}${ip && !target.startsWith(`${ip}:`) ? ` (${ip})` : ''}, which is on this computer or your local network. Allow it for this plugin from now on?`,
        { confirmLabel: 'Allow' },
      );
    if (!ok) throw new Error(`You did not allow ${pluginName} to connect to ${target}`);
    await api.saveSetting(localKey(pluginId, `${host}:${port}`), 'true');
    info = await invoke<NetInfo>('net_connect', { owner: pluginId, spec: { ...spec, allowLocal: true }, ssh });
  }
  opened.set(info.id, { pluginId, remote: info.remote, production });
  return { ...info, production };
}

export async function handleNetCall(pluginId: string, pluginName: string, perms: string[], method: string, args: unknown[]): Promise<unknown> {
  if (!perms.includes('sockets')) throw new Error(`${pluginName} has no permission to connect to services (it needs "sockets")`);
  const id = String(args[0] ?? '');
  switch (method) {
    case 'netServers':
      // The saved SSH servers a connection can go through: ids and names only.
      return sshServers();
    case 'netConnect':
      return netConnect(pluginId, pluginName, args[0]);
    case 'netRead': {
      const o = obj(args[1]);
      return invoke('net_read', { owner: pluginId, id, max: Number(o.max) > 0 ? Math.floor(Number(o.max)) : undefined, waitMs: Number(o.timeout) >= 0 ? Math.floor(Number(o.timeout)) : undefined });
    }
    case 'netWrite':
      return invoke('net_write', { owner: pluginId, id, data: String(args[1] ?? '') });
    case 'netClose':
      opened.delete(id);
      return invoke('net_close', { owner: pluginId, id });
    default:
      throw new Error(`Unknown network call ${method}`);
  }
}

/** A plugin turned off or removed: its connections close. */
export async function closeNetOf(pluginId: string) {
  for (const [k, o] of opened) if (o.pluginId === pluginId) opened.delete(k);
  await invoke('net_close_owner', { owner: pluginId }).catch(() => {});
}
