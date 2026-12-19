// Things the user creates (scripts, automations, pinned items) are kept in the
// app database, not only in the window's localStorage: localStorage can be
// cleared with the webview's data, and it is not part of a settings export.
//
// The stores keep reading localStorage synchronously; every save is mirrored
// to the database under "ui:<key>", and at startup the database copy is put
// back into localStorage before the stores load.
import { invoke } from '@tauri-apps/api/core';

export const DURABLE_KEYS = [
  'filepilot_macros',
  'filepilot_automations',
  'filepilot_ssh_macros',
  'filepilot_ssh_pinned',
  'filepilot_pinned_items',
  'filepilot_sync_exclude',
  'filepilot_recent_connections',
  'filepilot_last_folders',
  'filepilot_session',
  'filepilot_workflows',
  'filepilot_workflow_runs',
  'filepilot_workflow_seen',
  'filepilot_workflow_schedule',
  'filepilot_workflow_folders',
  'filepilot_workflows_moved',
  'filepilot_automations_moved',
  'filepilot_dev_plugins',
  'filepilot_panel_tab_order',
  'filepilot_view_prefs',
] as const;

export type DurableKey = (typeof DURABLE_KEYS)[number];

const dbKey = (key: string) => `ui:${key}`;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Save to localStorage now and to the database shortly after. */
export function saveDurable(key: DurableKey, value: string): void {
  localStorage.setItem(key, value);
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      invoke('save_setting', { key: dbKey(key), value: localStorage.getItem(key) ?? value }).catch((e) =>
        console.error(`Could not save ${key}:`, e)
      );
    }, 400)
  );
}

/**
 * Before the app loads: copy each saved value from the database into
 * localStorage, or (first run after this change) copy localStorage into the
 * database. Never throws; the database may not be ready yet on a slow start.
 */
export async function restoreDurable(): Promise<void> {
  // The database opens in the background at startup; wait up to 5 s for it.
  for (let i = 0; i < 33; i++) {
    try {
      await invoke('get_setting', { key: dbKey(DURABLE_KEYS[0]) });
      break;
    } catch (e) {
      if (!String(e).includes('not yet initialized')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  await Promise.all(
    DURABLE_KEYS.map(async (key) => {
      try {
        const saved = await invoke<string | null>('get_setting', { key: dbKey(key) });
        if (typeof saved === 'string') {
          localStorage.setItem(key, saved);
        } else {
          const local = localStorage.getItem(key);
          if (local !== null) await invoke('save_setting', { key: dbKey(key), value: local });
        }
      } catch {
        /* keep what localStorage has */
      }
    })
  );
}

// Write pending saves before the window closes.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    for (const [key, t] of timers) {
      clearTimeout(t);
      const value = localStorage.getItem(key);
      if (value !== null) void invoke('save_setting', { key: dbKey(key), value }).catch(() => {});
    }
    timers.clear();
  });
}
