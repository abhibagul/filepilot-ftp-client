/**
 * Plugin calls for routes ("proxy": send connections through Tor) and
 * programs kept running in the background ("programs": Tor itself). Every
 * call is checked here; the backend applies routes to every connection.
 */
import * as api from './tauri-api';
import { launchArgs, programConsent } from './pluginPrograms';
import { useConnectionStore } from '../stores/connectionStore';
import { reconnectRouted, useRouteStore } from '../stores/routeStore';

const NAME = /^[A-Za-z0-9][\w.-]{0,39}$/;

function need(perms: string[], perm: string, pluginName: string, what: string) {
  if (!perms.includes(perm)) throw new Error(`${pluginName} has no permission to ${what} (it needs "${perm}")`);
}

const keyOf = (pluginId: string, name: unknown) => {
  const n = String(name ?? '');
  if (!NAME.test(n)) throw new Error('A program’s name is letters, digits, . _ - (up to 40)');
  return `${pluginId}:${n}`;
};

export async function handleRouteCall(pluginId: string, pluginName: string, perms: string[], method: string, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'dataFolder':
      need(perms, 'programs', pluginName, 'keep files for programs');
      return api.pluginDataFolder(pluginId);
    case 'startProgram': {
      need(perms, 'programs', pluginName, 'open programs');
      const key = keyOf(pluginId, args[0]);
      const program = await api.programInfo(String(args[1] ?? ''));
      if (!program) throw new Error(`${String(args[1] ?? 'That program')} is not on this computer`);
      // No connection: a background program gets no password or key.
      const { args: words, shown } = launchArgs(args[2], undefined);
      const o = (args[3] && typeof args[3] === 'object' ? args[3] : {}) as { cwd?: unknown };
      let cwd: string | undefined;
      if (typeof o.cwd === 'string' && o.cwd) {
        const own = await api.pluginDataFolder(pluginId);
        const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        if (!norm(o.cwd).startsWith(norm(own))) throw new Error(`${pluginName} may only start programs in its own folder (dataFolder())`);
        cwd = o.cwd;
      }
      await programConsent(pluginId, pluginName, program, shown, true);
      await api.startBackgroundProgram(key, program.path, words, { cwd });
      return null;
    }
    case 'programStatus':
      need(perms, 'programs', pluginName, 'open programs');
      return api.backgroundProgramStatus(keyOf(pluginId, args[0]));
    case 'stopProgram':
      need(perms, 'programs', pluginName, 'open programs');
      return api.stopBackgroundProgram(keyOf(pluginId, args[0]));
    case 'setRoute': {
      need(perms, 'proxy', pluginName, 'route your connections');
      const r = args[0];
      if (r === null || r === undefined) {
        await api.setPluginRoute(pluginId, null);
      } else {
        const o = (typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const profiles = Array.isArray(o.connections) ? o.connections.map(String) : [];
        const known = new Set(useConnectionStore.getState().profiles.map((p) => p.id));
        await api.setPluginRoute(pluginId, {
          label: String(o.label ?? pluginName).slice(0, 40) || pluginName,
          proxyType: o.type === 'http' ? 'http' : 'socks5',
          host: String(o.host ?? ''),
          port: Number(o.port) || 0,
          username: o.username === undefined || o.username === null ? undefined : String(o.username),
          password: o.password === undefined || o.password === null ? undefined : String(o.password),
          all: o.all === true,
          // Only saved connections that exist.
          profiles: profiles.filter((id) => known.has(id)),
        });
      }
      await useRouteStore.getState().load();
      return null;
    }
    case 'connections':
      need(perms, 'proxy', pluginName, 'route your connections');
      // Names only: never the addresses, users or passwords.
      return useConnectionStore.getState().profiles.map((p) => ({
        id: p.id,
        name: p.name,
        protocol: String(p.protocol).toLowerCase(),
        routable: !['local', 'custom'].includes(String(p.protocol).toLowerCase()) && !String(p.protocol).includes('://'),
      }));
    case 'reconnect': {
      need(perms, 'proxy', pluginName, 'route your connections');
      const o = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as { renew?: unknown };
      return reconnectRouted(pluginId, o.renew === true);
    }
    case 'probeProxy': {
      need(perms, 'proxy', pluginName, 'route your connections');
      const port = Number(args[0]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('probeProxy needs a port number');
      return api.probeLocalSocks(port);
    }
    default:
      throw new Error(`Unknown call ${method}`);
  }
}

/** A plugin is turned off or removed: its route ends, its background programs stop. */
export async function letGoOf(pluginId: string) {
  await api.setPluginRoute(pluginId, null).catch(() => {});
  await api.stopBackgroundProgram(`${pluginId}:`).catch(() => {});
  await useRouteStore.getState().load();
}
