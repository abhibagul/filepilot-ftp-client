import { create } from 'zustand';
import type { ConnectionInfo, ConnectionProfile, ConnectRequest, SshCredentials } from '../types/connection';
import * as api from '../lib/tauri-api';
import { useModalStore } from './modalStore';
import { emitAutomationEvent } from '../lib/automationBus';
import { withPasswordPrompt } from '../lib/profilePassword';
import { recordRecent } from '../lib/connectionMeta';

/** One open connection on the backend. */
export interface ConnectionSession {
  info: ConnectionInfo;
  profileId: string | null;
  request: ConnectRequest;
  /** Folder to show first (e.g. a bookmark); the home folder when unset. */
  initialPath?: string;
}

interface ConnectionState {
  /** Every open connection, keyed by connection id. */
  sessions: Record<string, ConnectionSession>;
  /** Connection of the focused tab's right pane (follows tab switches). */
  activeConnection: ConnectionInfo | null;
  activeProfileId: string | null;
  lastConnectRequest: ConnectRequest | null;
  isConnecting: boolean;
  connectionError: string | null;
  /**
   * Why each saved connection last failed to connect, while FilePilot runs
   * (cleared when it connects). A plugin whose route carries it (Tor) reads
   * it, to say which servers refuse the route.
   */
  lastFailures: Record<string, string>;
  /** Note a saved connection's outcome: its error, or null when it connected. */
  noteOutcome: (profileId: string | null | undefined, error: unknown) => void;

  // Saved profiles
  profiles: ConnectionProfile[];
  profilesLoaded: boolean;

  // Actions
  connect: (request: ConnectRequest, profileId?: string, initialPath?: string) => Promise<ConnectionInfo>;
  /** Disconnect one connection (default: the active one). */
  disconnect: (connectionId?: string) => Promise<void>;
  /** Connect a saved profile without showing it in a pane (reuses an open
   *  session). `opened` tells whether a new connection was made. */
  connectInBackground: (profile: ConnectionProfile) => Promise<{ connectionId: string; opened: boolean }>;
  /** Disconnect every connection opened from one of these profiles. */
  disconnectProfiles: (profileIds: string[]) => Promise<void>;
  /** Make `connectionId` (or none) the active connection, e.g. on tab switch. */
  focusConnection: (connectionId: string | null) => void;
  loadProfiles: () => Promise<void>;
  saveProfile: (profile: ConnectionProfile, password?: string) => Promise<void>;
  /** Change a saved profile; without a new password the saved one is kept. */
  updateProfile: (profile: ConnectionProfile, password?: string) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  clearError: () => void;
  /** SSH credentials of the active SFTP connection, or null. */
  /** SSH credentials of a connection (default: the focused one), if it is SFTP. */
  sshCredentials: (connectionId?: string | null) => SshCredentials | null;
}

/**
 * When a server's SSH host key changed, ask the user before trusting the new
 * key. Returns true if the old key was forgotten and connecting may retry.
 */
async function confirmHostKeyChange(error: unknown, request: ConnectRequest): Promise<boolean> {
  const message = String(error);
  if (!message.includes(api.HOST_KEY_CHANGED_MARKER)) return false;
  const port = request.port || 22;
  const ok = await useModalStore.getState().confirm(
    'SSH host key changed',
    [
      `WARNING: the SSH host key of ${request.host}:${port} has changed.`,
      message.replace(/^Error:\s*/, ''),
      'Trust the new key and connect anyway?',
    ].join('\n\n')
  );
  if (!ok) return false;
  await api.forgetHostKey(request.host, port);
  return true;
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  sessions: {},
  activeConnection: null,
  activeProfileId: null,
  lastConnectRequest: null,
  lastFailures: {},
  noteOutcome: (profileId, error) => {
    if (!profileId) return;
    set((state) => {
      const next = { ...state.lastFailures };
      if (error === null || error === undefined) delete next[profileId];
      else next[profileId] = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      return { lastFailures: next };
    });
  },
  isConnecting: false,
  connectionError: null,
  profiles: [],
  profilesLoaded: false,

  connectInBackground: async (profile: ConnectionProfile) => {
    const existing = Object.values(get().sessions).find((x) => x.profileId === profile.id);
    if (existing) return { connectionId: existing.info.connection_id, opened: false };
    let request: ConnectRequest = {
      protocol: profile.protocol,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password: profile.credential_id || undefined,
      options: profile.options,
    };
    const info = await withPasswordPrompt(
      profile,
      async (typed) => {
        request = { ...request, password: typed ?? request.password };
        try {
          return await api.connectToServer({ ...request, profile_id: profile.id });
        } catch (first) {
          if (!(await confirmHostKeyChange(first, request))) throw first;
          return await api.connectToServer({ ...request, profile_id: profile.id });
        }
      },
      () => get().loadProfiles()
    ).catch((error) => {
      get().noteOutcome(profile.id, error);
      throw error;
    });
    get().noteOutcome(profile.id, null);
    // Known as a session (so it can be closed later) but not shown in a pane.
    set((state) => ({
      sessions: { ...state.sessions, [info.connection_id]: { info, profileId: profile.id, request } },
    }));
    return { connectionId: info.connection_id, opened: true };
  },

  connect: async (request: ConnectRequest, profileId?: string, initialPath?: string) => {
    set({ isConnecting: true, connectionError: null });
    try {
      let info: ConnectionInfo;
      try {
        info = await api.connectToServer({ ...request, profile_id: profileId });
      } catch (first) {
        if (!(await confirmHostKeyChange(first, request))) throw first;
        info = await api.connectToServer({ ...request, profile_id: profileId });
      }
      set((state) => ({
        sessions: { ...state.sessions, [info.connection_id]: { info, profileId: profileId || null, request, initialPath } },
        activeConnection: info,
        activeProfileId: profileId || null,
        lastConnectRequest: request,
        isConnecting: false,
      }));
      if (profileId) recordRecent(profileId);
      get().noteOutcome(profileId, null);
      emitAutomationEvent({
        type: 'connected',
        connectionId: info.connection_id,
        profileId: profileId || null,
        server: get().profiles.find((p) => p.id === profileId)?.name ?? info.host,
        host: info.host,
        protocol: info.protocol,
      });
      return info;
    } catch (error) {
      set({ isConnecting: false, connectionError: String(error) });
      get().noteOutcome(profileId, error);
      throw error;
    }
  },

  disconnect: async (connectionId?: string) => {
    const id = connectionId ?? get().activeConnection?.connection_id;
    if (!id) return;
    const closing = get().sessions[id];
    try {
      await api.disconnectFromServer(id);
    } catch {
      // Best-effort disconnect
    }
    set((state) => {
      const sessions = { ...state.sessions };
      delete sessions[id];
      const wasActive = state.activeConnection?.connection_id === id;
      return wasActive
        ? { sessions, activeConnection: null, activeProfileId: null, lastConnectRequest: null }
        : { sessions };
    });
    emitAutomationEvent({
      type: 'disconnected',
      connectionId: id,
      profileId: closing?.profileId ?? null,
      server: get().profiles.find((p) => p.id === closing?.profileId)?.name ?? closing?.info.host ?? null,
      host: closing?.info.host ?? null,
    });
  },

  disconnectProfiles: async (profileIds: string[]) => {
    const ids = Object.values(get().sessions)
      .filter((s) => s.profileId && profileIds.includes(s.profileId))
      .map((s) => s.info.connection_id);
    for (const id of ids) {
      await get().disconnect(id);
    }
  },

  focusConnection: (connectionId: string | null) => {
    const session = connectionId ? get().sessions[connectionId] : undefined;
    if (!session) {
      if (get().activeConnection !== null) {
        set({ activeConnection: null, activeProfileId: null, lastConnectRequest: null });
      }
      return;
    }
    if (get().activeConnection?.connection_id === connectionId) return;
    set({ activeConnection: session.info, activeProfileId: session.profileId, lastConnectRequest: session.request });
  },

  loadProfiles: async () => {
    try {
      const profiles = await api.listProfiles();
      set({ profiles, profilesLoaded: true });
    } catch (error) {
      console.error('Failed to load profiles:', error);
      set({ profilesLoaded: true });
    }
  },

  saveProfile: async (profile: ConnectionProfile, password?: string) => {
    await api.saveProfile(profile, password);
    await get().loadProfiles();
  },

  updateProfile: async (profile: ConnectionProfile, password?: string) => {
    await api.updateProfile(profile, password);
    await get().loadProfiles();
  },

  deleteProfile: async (id: string) => {
    await api.deleteProfile(id);
    await get().loadProfiles();
  },

  clearError: () => set({ connectionError: null }),

  sshCredentials: (connectionId) => {
    const session = connectionId ? get().sessions[connectionId] : undefined;
    if (connectionId && !session) return null;
    const lastConnectRequest = session ? session.request : get().lastConnectRequest;
    const activeProfileId = session ? session.profileId : get().activeProfileId;
    if (!lastConnectRequest || String(lastConnectRequest.protocol).toLowerCase() !== 'sftp') return null;
    return {
      host: lastConnectRequest.host,
      port: lastConnectRequest.port || 22,
      username: lastConnectRequest.username,
      password: lastConnectRequest.password,
      options: lastConnectRequest.options,
      profile_id: activeProfileId || undefined,
    };
  },
}));

/** How a pane's place is named in Properties: 'Local' for this computer, else the server's protocol (SFTP, FTP, S3…). */
export function protocolLabel(connectionId: string | null | undefined): string {
  if (!connectionId || connectionId === 'local') return 'Local';
  return useConnectionStore.getState().sessions[connectionId]?.info.protocol.toUpperCase() || 'Remote';
}
