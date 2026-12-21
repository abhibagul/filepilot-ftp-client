/**
 * Plugins' routes (Tor): which connections go through a proxy a plugin
 * provides. The backend keeps and applies them (filepilot_core::routes);
 * this store shows them: badges on connections, and reconnecting the open
 * ones a change concerns.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { useConnectionStore } from './connectionStore';
import type { ConnectionInfo } from '../types/connection';

export interface RouteView {
  /** The plugin that set it. */
  owner: string;
  label: string;
  host: string;
  port: number;
  all: boolean;
  profiles: string[];
}

interface RouteState {
  routes: RouteView[];
  load: () => Promise<void>;
}

export const useRouteStore = create<RouteState>((set) => ({
  routes: [],
  load: async () => {
    const routes = await invoke<RouteView[]>('list_routes').catch(() => [] as RouteView[]);
    set({ routes });
  },
}));

/** The route a connection goes through when it connects now (a saved one by its id), if any. */
export function routeFor(profileId: string | null | undefined, routes = useRouteStore.getState().routes): RouteView | null {
  return routes.find((r) => r.all || (!!profileId && r.profiles.includes(profileId))) ?? null;
}

/**
 * Connect again the open connections whose route changed (turned on, off,
 * or a new Tor circuit for `owner`'s route), in place. Resolves with how
 * many were reconnected and which could not be.
 */
export async function reconnectRouted(owner?: string, force = false): Promise<{ reconnected: number; failed: string[] }> {
  await useRouteStore.getState().load();
  const cs = useConnectionStore.getState();
  let reconnected = 0;
  const failed: string[] = [];
  for (const [id, session] of Object.entries(cs.sessions)) {
    if (String(session.request.protocol).toLowerCase() === 'local') continue;
    const now = routeFor(session.profileId);
    const was = session.info.route ?? null;
    const changed = (now?.label ?? null) !== was;
    // A new circuit of this plugin's route: its connections move to it.
    const renewed = force && !!now && (!owner || now.owner === owner);
    if (!changed && !renewed) continue;
    const name = cs.profiles.find((p) => p.id === session.profileId)?.name ?? session.info.host;
    try {
      const info = await invoke<ConnectionInfo>('reconnect_connection', { connectionId: id, request: { ...session.request, profile_id: session.profileId ?? undefined } });
      useConnectionStore.setState((s) => ({
        sessions: s.sessions[id] ? { ...s.sessions, [id]: { ...s.sessions[id], info: { ...s.sessions[id].info, ...info } } } : s.sessions,
        activeConnection: s.activeConnection?.connection_id === id ? { ...s.activeConnection, ...info } : s.activeConnection,
      }));
      reconnected++;
    } catch (e) {
      failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { reconnected, failed };
}
