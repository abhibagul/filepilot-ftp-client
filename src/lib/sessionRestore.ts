/**
 * "Restore last session": the open tabs (folders, the saved connection each
 * showed, editor tabs) are remembered and reopened at the next start.
 * Connections with a saved password reconnect by themselves; the others are
 * offered on the "Not connected" screen instead of asking for passwords at
 * startup.
 */
import { create } from 'zustand';
import { useFileSystemStore, type FileSystemTab } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useMacroStore } from '../stores/macroStore';
import { useToastStore } from '../stores/toastStore';
import { getSetting } from './tauri-api';
import { saveDurable } from './durableStorage';
import { openProfile } from './openProfile';
import { needsPassword } from './profilePassword';
import { useWorkflowStore } from '../stores/workflowStore';

const KEY = 'filepilot_session';

interface SavedTab {
  type: NonNullable<FileSystemTab['type']>;
  title: string;
  localPath?: string;
  remotePath?: string;
  /** Saved connection shown on the right. */
  profileId?: string;
  macroScriptId?: string;
  workflowId?: string;
  sshMacroId?: string;
  pluginId?: string;
  pluginPanelId?: string;
  /** A plugin tab for a folder on this computer (one on a server needs its connection: not kept). */
  pluginPanelContext?: FileSystemTabContext;
}

type FileSystemTabContext = { folder: { root: string; path: string; connectionId: null; pane: 'local' | 'remote' } | null; state: unknown };

interface SavedSession {
  tabs: SavedTab[];
  active: number;
}

/** Connections of restored tabs waiting for the user (no saved password). */
interface PendingState {
  /** tab id → profile id and folder */
  pending: Record<string, { profileId: string; path?: string }>;
  clear: (tabId: string) => void;
}

export const useRestoreStore = create<PendingState>((set) => ({
  pending: {},
  clear: (tabId) =>
    set((s) => {
      const { [tabId]: _gone, ...rest } = s.pending;
      return { pending: rest };
    }),
}));

function snapshot(): SavedSession {
  const fs = useFileSystemStore.getState();
  const sessions = useConnectionStore.getState().sessions;
  const tabs: SavedTab[] = fs.tabs.map((t) => {
    const type = t.type ?? 'file-browser';
    const profileId = t.connectionId ? sessions[t.connectionId]?.profileId ?? undefined : undefined;
    const pending = useRestoreStore.getState().pending[t.id];
    return {
      type,
      title: t.title,
      localPath: type === 'file-browser' && !t.leftConnectionId ? t.localPath : undefined,
      remotePath: profileId ? t.remotePath : pending?.path,
      profileId: profileId ?? pending?.profileId,
      macroScriptId: t.macroScriptId,
      workflowId: t.workflowId,
      sshMacroId: t.sshMacroId,
      pluginId: t.pluginId,
      pluginPanelId: t.pluginPanelId,
      // Only tabs of this computer: a server's connection is new next time.
      pluginPanelContext: t.pluginPanelContext && !t.pluginPanelContext.folder?.connectionId && !t.pluginPanelContext.server ? (t.pluginPanelContext as FileSystemTabContext) : undefined,
    };
  });
  return { tabs, active: Math.max(0, fs.tabs.findIndex((t) => t.id === fs.activeTabId)) };
}

let saving = false;

/** Keep the snapshot up to date (call once, after restoring). */
export function startSessionPersistence(): void {
  if (saving) return;
  saving = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = '';
  const save = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const json = JSON.stringify(snapshot());
      if (json !== last) {
        last = json;
        saveDurable(KEY, json);
      }
    }, 1000);
  };
  useFileSystemStore.subscribe(save);
  useConnectionStore.subscribe(save);
  window.addEventListener('beforeunload', () => saveDurable(KEY, JSON.stringify(snapshot())));
}

function readSaved(): SavedSession | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && Array.isArray(v.tabs) ? dropRepeats(v) : null;
  } catch {
    return null;
  }
}

/**
 * The same tab once: restoring twice at once (React runs start-up effects
 * twice in development) saved every tab again at each start, so sessions
 * grew to dozens of copies. Identical tabs are kept once, the active one
 * follows.
 */
export function dropRepeats(saved: SavedSession): SavedSession {
  const seen = new Map<string, number>();
  const tabs: SavedTab[] = [];
  let active = 0;
  saved.tabs.forEach((t, i) => {
    const { title: _title, ...what } = t;
    const key = JSON.stringify(what, Object.keys(what).sort());
    let at = seen.get(key);
    if (at === undefined) {
      at = tabs.length;
      seen.set(key, at);
      tabs.push(t);
    }
    if (i === saved.active) active = at;
  });
  return { tabs, active };
}

let restoring: Promise<void> | null = null;

/** Reopen the last session's tabs, if the user wants that. Runs once, however often called. */
export function restoreSession(): Promise<void> {
  restoring ??= restoreOnce();
  return restoring;
}

async function restoreOnce(): Promise<void> {
  const enabled = (await getSetting('restore_session').catch(() => null)) !== 'false';
  const saved = enabled ? readSaved() : null;
  if (!saved || saved.tabs.length === 0) return startSessionPersistence();
  // Only worth it when something beyond one plain local tab was open.
  const trivial = saved.tabs.length === 1 && saved.tabs[0].type === 'file-browser' && !saved.tabs[0].profileId;

  const fs = useFileSystemStore.getState;
  const cs = useConnectionStore.getState;
  const firstTabId = fs().activeTabId;
  const profiles = cs().profiles;
  const scripts = useMacroStore.getState().scripts;
  const tabIds: (string | null)[] = [];
  const failed: string[] = [];

  for (const [i, t] of saved.tabs.entries()) {
    if (t.type === 'file-browser') {
      if (i === 0) fs().setActiveTabId(firstTabId);
      else fs().addTab();
      const tabId = fs().activeTabId;
      tabIds.push(tabId);
      if (t.localPath) await fs().navigateLocal(t.localPath).catch(() => {});
      const profile = t.profileId ? profiles.find((p) => p.id === t.profileId) : undefined;
      if (!profile) continue;
      // Connections open in the front tab: make sure it is still this one.
      if (fs().activeTabId !== tabId) fs().setActiveTabId(tabId);
      if (needsPassword(profile)) {
        useRestoreStore.setState((s) => ({ pending: { ...s.pending, [tabId]: { profileId: profile.id, path: t.remotePath } } }));
        continue;
      }
      try {
        await openProfile(profile, t.remotePath);
      } catch {
        failed.push(profile.name);
        useRestoreStore.setState((s) => ({ pending: { ...s.pending, [tabId]: { profileId: profile.id, path: t.remotePath } } }));
      }
    } else if (t.type === 'macro-editor' && t.macroScriptId && scripts.some((s) => s.id === t.macroScriptId)) {
      fs().addMacroEditorTab(t.macroScriptId, t.title.replace(/^Macro:\s*/, ''));
      tabIds.push(fs().activeTabId);
    } else if (t.type === 'workflow-editor' && t.workflowId) {
      const wf = useWorkflowStore.getState().workflows.find((w) => w.id === t.workflowId);
      if (wf) {
        fs().addWorkflowTab(wf.id, wf.name);
        tabIds.push(fs().activeTabId);
      }
    } else if (t.type === 'ssh-macro-editor' && t.sshMacroId) {
      fs().addSshMacroEditorTab(t.sshMacroId, t.title);
      tabIds.push(fs().activeTabId);
    } else if (t.type === 'macro-docs') {
      fs().addMacroDocsTab();
      tabIds.push(fs().activeTabId);
    } else if (t.type === 'plugin-docs') {
      fs().addPluginDocsTab();
      tabIds.push(fs().activeTabId);
    } else if (t.type === 'plugin-details' && t.pluginId) {
      fs().addPluginDetailsTab(t.pluginId, t.title);
      tabIds.push(fs().activeTabId);
    } else if (t.type === 'plugin-panel' && t.pluginId && t.pluginPanelId) {
      fs().addPluginPanelTab(t.pluginId, t.pluginPanelId, t.title, t.pluginPanelContext);
      tabIds.push(fs().activeTabId);
    } else {
      tabIds.push(null);
    }
  }
  const activeId = tabIds[saved.active] ?? tabIds.find(Boolean);
  if (activeId) fs().setActiveTabId(activeId);
  if (failed.length) {
    useToastStore.getState().addToast(`Could not reconnect to ${failed.join(', ')}.`, 'warning', 8000);
  } else if (!trivial) {
    useToastStore.getState().addToast('Restored your last session.', 'info', 2500);
  }
  startSessionPersistence();
}

/** Reconnect a restored tab's connection (from the "Not connected" screen). */
export async function resumePending(tabId: string): Promise<void> {
  const item = useRestoreStore.getState().pending[tabId];
  if (!item) return;
  const profile = useConnectionStore.getState().profiles.find((p) => p.id === item.profileId);
  if (!profile) {
    useRestoreStore.getState().clear(tabId);
    return;
  }
  await openProfile(profile, item.path);
  useRestoreStore.getState().clear(tabId);
}
