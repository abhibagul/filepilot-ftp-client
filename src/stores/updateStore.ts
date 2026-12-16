// App updates: checks the latest GitHub release (signed; see tauri.conf.json
// "plugins.updater"), downloads it and restarts into the new version.
import { create } from 'zustand';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getSetting, saveSetting } from '../lib/tauri-api';
import { notifyUpdate } from '../lib/notifications';

type Status = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'installing' | 'error';

interface UpdateState {
  status: Status;
  version: string | null;
  notes: string | null;
  /** 0..1 while downloading, when the size is known. */
  progress: number | null;
  error: string | null;
  lastChecked: number | null;
  /** The user chose "Later" for this version. */
  dismissedVersion: string | null;
  autoCheck: boolean;

  checkNow: (opts?: { silent?: boolean }) => Promise<void>;
  install: () => Promise<void>;
  dismiss: () => void;
  setAutoCheck: (on: boolean) => Promise<void>;
}

const AUTO_CHECK_KEY = 'auto_check_updates';
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;

let pending: Update | null = null;

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  version: null,
  notes: null,
  progress: null,
  error: null,
  lastChecked: null,
  dismissedVersion: null,
  autoCheck: true,

  checkNow: async ({ silent = false } = {}) => {
    const s = get().status;
    if (s === 'checking' || s === 'downloading' || s === 'installing') return;
    set({ status: 'checking', error: null });
    try {
      const found = await check({ timeout: 30_000 });
      // Only a real update has a version to offer.
      const update = found && found.version ? found : null;
      pending = update;
      if (update && silent) notifyUpdate(update.version);
      set({
        status: update ? 'available' : 'none',
        version: update?.version ?? null,
        notes: update?.body ?? null,
        lastChecked: Date.now(),
      });
    } catch (e) {
      // A failed background check is not worth interrupting anyone for.
      set({ status: silent ? 'idle' : 'error', error: e instanceof Error ? e.message : String(e), lastChecked: Date.now() });
    }
  },

  install: async () => {
    if (!pending) return;
    set({ status: 'downloading', progress: null, error: null });
    let total = 0;
    let received = 0;
    try {
      await pending.downloadAndInstall((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          if (total > 0) set({ progress: Math.min(1, received / total) });
        } else if (event.event === 'Finished') set({ status: 'installing' });
      });
      // Windows closes the app to run the installer; elsewhere restart now.
      await relaunch();
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  },

  dismiss: () => set({ dismissedVersion: get().version }),

  setAutoCheck: async (on) => {
    set({ autoCheck: on });
    await saveSetting(AUTO_CHECK_KEY, on ? 'true' : 'false');
  },
}));

/** Check shortly after start and then twice a day, unless turned off. */
export async function startUpdateChecks(): Promise<void> {
  const saved = await getSetting(AUTO_CHECK_KEY).catch(() => null);
  const autoCheck = saved !== 'false';
  useUpdateStore.setState({ autoCheck });
  // Development builds are not released, so there is nothing to update to.
  if (import.meta.env.DEV) return;
  const run = () => {
    if (useUpdateStore.getState().autoCheck) void useUpdateStore.getState().checkNow({ silent: true });
  };
  setTimeout(run, 20_000);
  setInterval(run, CHECK_EVERY_MS);
}
