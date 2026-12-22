import { create } from 'zustand';
import { recordVisit, forgetTab } from '../lib/folderHistory';
import type { RemoteEntry } from '../types/file';
import * as api from '../lib/tauri-api';
import { useConnectionStore } from './connectionStore';
import { rememberLastFolder } from '../lib/connectionMeta';

export interface FileSystemTab {
  id: string;
  title: string;
  connectionId: string | null;
  leftConnectionId: string | null;
  localPath: string;
  remotePath: string;
  localEntries: RemoteEntry[];
  remoteEntries: RemoteEntry[];
  localLoading: boolean;
  remoteLoading: boolean;
  localError: string | null;
  remoteError: string | null;
  selectedLocalPaths: Set<string>;
  selectedRemotePaths: Set<string>;
  activePane: 'local' | 'remote';
  localGitStatuses: Record<string, 'modified' | 'staged' | 'untracked' | null>;
  type?: 'file-browser' | 'macro-editor' | 'macro-docs' | 'plugin-panel' | 'plugin-docs' | 'plugin-details' | 'ssh-macro-editor' | 'workflow-editor';
  macroScriptId?: string;
  workflowId?: string;
  pluginId?: string;
  pluginPanelId?: string;
  /** A plugin panel opened for a folder (a Git repository) and with the plugin's own state, e.g. a commit. */
  pluginPanelContext?: { folder: { root: string; path: string; connectionId: string | null; pane: 'local' | 'remote' } | null; state: unknown; server?: string };
  sshMacroId?: string;
}

interface FileSystemState {
  // Tabs state
  tabs: FileSystemTab[];
  activeTabId: string;

  // Active tab replicated state (for backward compatibility)
  leftConnectionId: string | null;
  localPath: string;
  localEntries: RemoteEntry[];
  localLoading: boolean;
  localError: string | null;
  remotePath: string;
  remoteEntries: RemoteEntry[];
  remoteLoading: boolean;
  remoteError: string | null;
  selectedLocalPaths: Set<string>;
  selectedRemotePaths: Set<string>;
  activePane: 'local' | 'remote';
  localGitStatuses: Record<string, 'modified' | 'staged' | 'untracked' | null>;

  // Global settings
  compareActive: boolean;
  synchronizedBrowsing: boolean;
  
  // UI Panels
  searchOpen: boolean;
  showLocalPreview: boolean;
  showRemotePreview: boolean;
  showMessageLog: boolean;
  showTransferPanel: boolean;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  filePaletteOpen: boolean;
  setFilePaletteOpen: (open: boolean) => void;
  activeSshTabId: string | null;
  setActiveSshTabId: (id: string | null) => void;

  // Actions
  addTab: (title?: string, connectionId?: string | null) => void;
  addMacroEditorTab: (scriptId: string, title: string) => void;
  addWorkflowTab: (workflowId: string, title: string) => void;
  addSshMacroEditorTab: (macroId: string, title: string) => void;
  addMacroDocsTab: () => void;
  addPluginPanelTab: (pluginId: string, panelId: string, title: string, context?: FileSystemTab["pluginPanelContext"]) => void;
  addPluginDocsTab: () => void;
  /** A plugin's page: about, settings, log (installed or in the catalogue). */
  addPluginDetailsTab: (pluginId: string, title: string) => void;
  duplicateTab: (id: string) => void;
  closeTab: (id: string) => void;
  reorderTabs: (srcIndex: number, destIndex: number) => void;
  setActiveTabId: (id: string) => void;
  updateTabConnection: (connectionId: string | null, host?: string) => void;
  setLeftConnectionId: (id: string | null) => Promise<void>;
  setActivePane: (pane: 'local' | 'remote') => void;
  navigateLocal: (path: string, skipSync?: boolean) => Promise<void>;
  navigateRemote: (connectionId: string, path: string, skipSync?: boolean) => Promise<void>;
  refreshLocal: () => Promise<void>;
  refreshRemote: (connectionId: string) => Promise<void>;
  /**
   * Something changed on this server (or `'local'`, this computer): re-list
   * the panes in front that show it; tabs behind list again when shown.
   */
  refreshPlace: (place: string) => Promise<void>;
  selectLocal: (path: string, multi?: boolean) => void;
  selectLocalPaths: (paths: string[], overwrite: boolean) => void;
  selectRemote: (path: string, multi?: boolean) => void;
  selectRemotePaths: (paths: string[], overwrite: boolean) => void;
  clearLocalSelection: () => void;
  clearRemoteSelection: () => void;
  createDirectory: (connectionId: string, name: string) => Promise<void>;
  createFile: (connectionId: string, name: string) => Promise<void>;
  /** A new empty file at `path` (never over an existing one), then the place is refreshed. */
  createFileAt: (connectionId: string, path: string) => Promise<void>;
  /** Delete the selection, to the bin when it is on, unless `permanent`. */
  deleteSelected: (connectionId: string, permanent?: boolean, targets?: { path: string; isDir: boolean }[]) => Promise<void>;
  renameEntry: (connectionId: string, oldPath: string, newPath: string) => Promise<void>;
  toggleCompareActive: () => void;
  toggleSynchronizedBrowsing: () => void;
  setSearchOpen: (open: boolean) => void;
  setShowLocalPreview: (show: boolean) => void;
  setShowRemotePreview: (show: boolean) => void;
  toggleMessageLog: () => void;
  toggleTransferPanel: () => void;
  draggedItem: { pane: 'local' | 'remote'; entry: RemoteEntry } | null;
  setDraggedItem: (item: { pane: 'local' | 'remote'; entry: RemoteEntry } | null) => void;
  encryptionEnabled: boolean;
  encryptionPassword: string;
  setEncryptionEnabled: (enabled: boolean) => void;
  setEncryptionPassword: (password: string) => void;
  fetchGitStatus: (path: string) => Promise<void>;
}

/** The user's home folder, once known (see initDefaultLocalPath). */
let homeFolder: string | null = null;

/**
 * Look up the user's home folder: local panes start there rather than at the
 * drive or filesystem root. Falls back to the root outside Tauri.
 */
export async function initDefaultLocalPath(): Promise<string> {
  try {
    const { homeDir } = await import('@tauri-apps/api/path');
    const home = await homeDir();
    if (typeof home === 'string' && home) homeFolder = home;
  } catch {
    // Browser preview or no permission: keep the root.
  }
  return getDefaultLocalPath();
}

export function getDefaultLocalPath(): string {
  if (homeFolder) return homeFolder;
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')) {
    return 'C:\\';
  }
  return '/';
}

export function joinPath(dir: string, name: string, isLocal: boolean): string {
  const isWindows = isLocal && (dir.includes('\\') || (typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')));
  if (isWindows) {
    const normalizedDir = dir.endsWith('\\') ? dir : dir + '\\';
    return normalizedDir + name;
  } else {
    const normalizedDir = dir.endsWith('/') ? dir : dir + '/';
    return normalizedDir + name;
  }
}

export function getParentPath(path: string, isLocal: boolean): string {
  const isWindows = isLocal && (path.includes('\\') || (typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')));
  const sep = isWindows ? '\\' : '/';
  
  let trimmed = path;
  while (trimmed.endsWith(sep) && trimmed.length > (isWindows ? 3 : 1)) {
    trimmed = trimmed.slice(0, -1);
  }
  // "\\server\share" is the root of a network share: it has no parent.
  if (isWindows && /^\\\\[^\\]+\\[^\\]+$/.test(trimmed)) {
    return trimmed;
  }

  const idx = trimmed.lastIndexOf(sep);
  if (idx === -1) {
    return isLocal ? path : '/';
  }
  
  const parent = trimmed.slice(0, idx);
  if (parent === '' || (isWindows && parent.endsWith(':'))) {
    return parent + sep;
  }
  return parent;
}

const initialTabId = crypto.randomUUID();
const initialTab: FileSystemTab = {
  id: initialTabId,
  title: 'Local Session',
  connectionId: null,
  leftConnectionId: null,
  localPath: getDefaultLocalPath(),
  remotePath: '/',
  localEntries: [],
  remoteEntries: [],
  localLoading: false,
  remoteLoading: false,
  localError: null,
  remoteError: null,
  selectedLocalPaths: new Set(),
  selectedRemotePaths: new Set(),
  activePane: 'local',
  localGitStatuses: {},
};

const updateActiveTab = (state: FileSystemState, updates: Partial<FileSystemTab>): Partial<FileSystemState> =>
  updateTab(state, state.activeTabId, updates);

/** Update one tab; mirror the change to the top-level fields only when it is the active tab. */
const updateTab = (state: FileSystemState, tabId: string, updates: Partial<FileSystemTab>): Partial<FileSystemState> => {
  if (!state.tabs.some((t) => t.id === tabId)) return {};
  const tabs = state.tabs.map((tab) => (tab.id === tabId ? { ...tab, ...updates } : tab));
  return tabId === state.activeTabId ? { tabs, ...updates } : { tabs };
};

/** Latest listing request per tab and pane; older responses are ignored. */
const listingSeq = new Map<string, number>();
const nextSeq = (key: string) => {
  const n = (listingSeq.get(key) ?? 0) + 1;
  listingSeq.set(key, n);
  return n;
};

/** Workflows, plugin pages, guides, editors: not a place with files. */
export const isToolTab = (t: FileSystemTab | undefined) => !!t && (t.type ?? 'file-browser') !== 'file-browser';

/** Is a tool tab (plugin page, workflow, guide…) in front, rather than files? */
export const toolInFront = (s: Pick<FileSystemState, 'tabs' | 'activeTabId'> = useFileSystemStore.getState()) =>
  isToolTab(s.tabs.find((t) => t.id === s.activeTabId));

/**
 * About to show a folder of this computer (`'local'`) or a server: with a
 * tool tab in front, bring a files tab forward — one showing that server,
 * else the first files tab, else a new one.
 */
export function frontAnyFileTab(connectionId: string): void {
  const fs = useFileSystemStore.getState();
  if (!toolInFront(fs)) return;
  const files = fs.tabs.filter((t) => !isToolTab(t));
  const showing = connectionId === 'local' ? files.find((t) => !t.leftConnectionId) : files.find((t) => t.connectionId === connectionId);
  const target = showing ?? (connectionId === 'local' ? files[0] : undefined);
  if (target) fs.setActiveTabId(target.id);
  else fs.addTab();
}

/**
 * A connection is about to be shown: when a tool tab (plugin page, workflow,
 * guide…) is in front, bring a files tab forward instead — the one already
 * showing `connectionId`, else a new one. True if a tab showing it was found.
 */
export function frontFileTab(connectionId?: string | null): boolean {
  const fs = useFileSystemStore.getState();
  const front = fs.tabs.find((t) => t.id === fs.activeTabId);
  if (!isToolTab(front)) return false;
  const showing = connectionId ? fs.tabs.find((t) => !isToolTab(t) && t.connectionId === connectionId) : undefined;
  if (showing) {
    fs.setActiveTabId(showing.id);
    return true;
  }
  fs.addTab();
  return false;
}

/**
 * Files tabs whose listings may be out of date: something changed in a place
 * they show while they were behind another tab. They list again when shown.
 */
const staleTabs = new Set<string>();

/** Mark the files tabs (other than the one in front) that show this place (a connection id, or 'local'). */
const markStale = (tabs: FileSystemTab[], activeTabId: string, place: string) => {
  for (const t of tabs) {
    if (t.id === activeTabId || isToolTab(t)) continue;
    if ((t.leftConnectionId ?? 'local') === place || (place !== 'local' && t.connectionId === place)) staleTabs.add(t.id);
  }
};

/** Is a tab still showing this connection (in either pane)? */
const shownInTab = (connId: string) =>
  useFileSystemStore.getState().tabs.some((t) => t.connectionId === connId || t.leftConnectionId === connId);

/**
 * Disconnect a server no tab shows any more, after its unfinished transfers
 * (queued, running, paused) end. Shown again meanwhile: it stays connected.
 */
async function disconnectWhenUnused(connId: string): Promise<void> {
  if (shownInTab(connId)) return;
  const { useTransferStore } = await import('./transferStore');
  const busy = () =>
    [...useTransferStore.getState().transfers.values()].some(
      (t) => t.connection_id === connId && !['completed', 'failed', 'cancelled'].includes(t.status)
    );
  if (busy()) {
    await new Promise<void>((resolve) => {
      const stop = useTransferStore.subscribe(() => {
        if (!busy()) {
          stop();
          resolve();
        }
      });
    });
  }
  if (shownInTab(connId) || !useConnectionStore.getState().sessions[connId]) return;
  await useConnectionStore.getState().disconnect(connId).catch(() => {});
}

/** Show a tool (workflow, plugin page, guide, …) as the tab in front. */
const showTool = (_state: FileSystemState, tabs: FileSystemTab[], id: string): Partial<FileSystemState> => {
  const tab = tabs.find((t) => t.id === id)!;
  return { tabs, activeTabId: id, ...tab };
};

/** Point the connection store at the connection of a file-browser tab. */
const focusTabConnection = (tab: FileSystemTab | undefined) => {
  if (!tab || (tab.type && tab.type !== 'file-browser')) return;
  useConnectionStore.getState().focusConnection(tab.connectionId);
};

export const useFileSystemStore = create<FileSystemState>((set, get) => ({
  tabs: [initialTab],
  activeTabId: initialTabId,

  leftConnectionId: initialTab.leftConnectionId,
  localPath: initialTab.localPath,
  localEntries: initialTab.localEntries,
  localLoading: initialTab.localLoading,
  localError: initialTab.localError,
  remotePath: initialTab.remotePath,
  remoteEntries: initialTab.remoteEntries,
  remoteLoading: initialTab.remoteLoading,
  remoteError: initialTab.remoteError,
  selectedLocalPaths: initialTab.selectedLocalPaths,
  selectedRemotePaths: initialTab.selectedRemotePaths,
  activePane: initialTab.activePane,
  localGitStatuses: initialTab.localGitStatuses,

  compareActive: false,
  synchronizedBrowsing: false,
  searchOpen: false,
  showLocalPreview: false,
  showRemotePreview: false,
  showMessageLog: true,
  showTransferPanel: true,
  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  filePaletteOpen: false,
  setFilePaletteOpen: (open) => set({ filePaletteOpen: open }),
  activeSshTabId: null,
  setActiveSshTabId: (id) => set({ activeSshTabId: id }),
  toggleCompareActive: () => set((state) => ({ compareActive: !state.compareActive })),
  toggleSynchronizedBrowsing: () => set((state) => ({ synchronizedBrowsing: !state.synchronizedBrowsing })),
  setSearchOpen: (open) => set({ searchOpen: open }),
  setShowLocalPreview: (show) => set({ showLocalPreview: show }),
  setShowRemotePreview: (show) => set({ showRemotePreview: show }),
  toggleMessageLog: () => set((state) => ({ showMessageLog: !state.showMessageLog })),
  toggleTransferPanel: () => set((state) => ({ showTransferPanel: !state.showTransferPanel })),

  encryptionEnabled: false,
  encryptionPassword: '',
  setEncryptionEnabled: (enabled) => set({ encryptionEnabled: enabled }),
  setEncryptionPassword: (password) => set({ encryptionPassword: password }),
  fetchGitStatus: async (path) => {
    const tabId = get().activeTabId;
    if (get().leftConnectionId) {
      set((state) => updateTab(state, tabId, { localGitStatuses: {} }));
      return;
    }
    let statuses: Record<string, 'modified' | 'staged' | 'untracked' | null> = {};
    try {
      statuses = await api.getGitStatus(path);
    } catch {
      // Not a repository, or git is not installed.
    }
    // Ignore results for a folder the tab has already left.
    const tab = get().tabs.find((t) => t.id === tabId);
    // Unchanged (most often: none before, none now): no redraw of the list.
    const same = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
    if (tab && tab.localPath === path && !same(tab.localGitStatuses ?? {}, statuses)) {
      set((state) => updateTab(state, tabId, { localGitStatuses: statuses }));
    }
  },

  addTab: (title, connectionId) => {
    set((state) => {
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: title || (connectionId ? 'Connecting...' : 'Local Session'),
        connectionId: connectionId || null,
        leftConnectionId: null,
        localPath: getDefaultLocalPath(),
        remotePath: '/',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        localGitStatuses: {},
      };
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab,
            };
    });
    focusTabConnection(get().tabs.find((t) => t.id === get().activeTabId));
    // Immediately fetch local root entries
    void get().navigateLocal(get().localPath);
  },

  addMacroEditorTab: (scriptId, title) => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'macro-editor' && t.macroScriptId === scriptId);
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: `Macro: ${title}`,
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        type: 'macro-editor',
        localGitStatuses: {},
        macroScriptId: scriptId,
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addWorkflowTab: (workflowId, title) => {
    set((state) => {
      const existing = state.tabs.find((t) => t.type === 'workflow-editor' && t.workflowId === workflowId);
      if (existing) {
        return showTool(state, state.tabs.map((t) => (t.id === existing.id ? { ...t, title } : t)), existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title,
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        type: 'workflow-editor',
        localGitStatuses: {},
        workflowId,
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addSshMacroEditorTab: (macroId, title) => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'ssh-macro-editor' && t.sshMacroId === macroId);
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: `SSH Macro: ${title}`,
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        type: 'ssh-macro-editor',
        localGitStatuses: {},
        sshMacroId: macroId,
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addMacroDocsTab: () => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'macro-docs');
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: 'Workflows guide',
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        localGitStatuses: {},
        type: 'macro-docs',
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addPluginPanelTab: (pluginId, panelId, title, context) => {
    set((state) => {
      const same = (t: FileSystemTab) => JSON.stringify(t.pluginPanelContext ?? null) === JSON.stringify(context ?? null);
      const existing = state.tabs.find(t => t.type === 'plugin-panel' && t.pluginId === pluginId && t.pluginPanelId === panelId && same(t));
      if (existing && context && existing.title !== title) {
        return showTool(state, state.tabs.map((t) => (t.id === existing.id ? { ...t, title } : t)), existing.id);
      }
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: title,
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        localGitStatuses: {},
        type: 'plugin-panel',
        pluginId,
        pluginPanelId: panelId,
        ...(context ? { pluginPanelContext: context } : {}),
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addPluginDocsTab: () => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'plugin-docs');
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: 'Plugin guide',
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        localGitStatuses: {},
        type: 'plugin-docs',
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  addPluginDetailsTab: (pluginId, title) => {
    set((state) => {
      const existing = state.tabs.find((t) => t.type === 'plugin-details' && t.pluginId === pluginId);
      if (existing) {
        return showTool(state, state.tabs, existing.id);
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title,
        connectionId: null,
        leftConnectionId: null,
        localPath: '',
        remotePath: '',
        localEntries: [],
        remoteEntries: [],
        localLoading: false,
        remoteLoading: false,
        localError: null,
        remoteError: null,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
        activePane: 'local',
        localGitStatuses: {},
        type: 'plugin-details',
        pluginId,
      };
      return showTool(state, [...state.tabs, newTab], newId);
    });
  },

  duplicateTab: (id) => {
    set((state) => {
      const sourceTab = state.tabs.find((t) => t.id === id);
      if (!sourceTab) return {};
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        ...sourceTab,
        id: newId,
        title: sourceTab.title.includes('(Copy)') ? sourceTab.title : `${sourceTab.title} (Copy)`,
        selectedLocalPaths: new Set(),
        selectedRemotePaths: new Set(),
      };
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab,
            };
    });
    focusTabConnection(get().tabs.find((t) => t.id === get().activeTabId));
  },

  closeTab: (id) => {
    const closing = get().tabs.find((t) => t.id === id);
    if (!closing || get().tabs.length <= 1) return;
    forgetTab(id);
    staleTabs.delete(id);
    set((state) => {
      const filtered = state.tabs.filter((t) => t.id !== id);
      let nextActiveId = state.activeTabId;
      if (state.activeTabId === id) {
        // The nearest place: closing a tool goes back to files, and closing a place never leaves a tool in front.
        const idx = state.tabs.findIndex((t) => t.id === id);
        const places = filtered.filter((t) => !isToolTab(t));
        const after = state.tabs.slice(idx + 1).find((t) => !isToolTab(t));
        const before = [...state.tabs.slice(0, idx)].reverse().find((t) => !isToolTab(t));
        nextActiveId = (after ?? before ?? places[0] ?? filtered[Math.min(idx, filtered.length - 1)]).id;
      }
      const activeTab = filtered.find((t) => t.id === nextActiveId)!;
      return {
        tabs: filtered,
        activeTabId: nextActiveId,
        ...activeTab,
      };
    });
    focusTabConnection(get().tabs.find((t) => t.id === get().activeTabId));
    // Close the tab's connections unless another tab still shows them, once
    // their transfers are done (queued ones would otherwise start on a closed
    // connection and fail).
    for (const connId of new Set([closing.connectionId, closing.leftConnectionId])) {
      if (connId) void disconnectWhenUnused(connId);
    }
  },

  reorderTabs: (srcIndex, destIndex) => {
    set((state) => {
      const newTabs = [...state.tabs];
      const [removed] = newTabs.splice(srcIndex, 1);
      newTabs.splice(destIndex, 0, removed);
      return { tabs: newTabs };
    });
  },

  setActiveTabId: (id) => {
    set((state) => {
      const target = state.tabs.find((t) => t.id === id);
      if (!target) return {};
      return {
        activeTabId: id,
        ...target,
            };
    });
    const shown = get().tabs.find((t) => t.id === id);
    focusTabConnection(shown);
    if (shown && staleTabs.delete(id) && !isToolTab(shown)) {
      void get().navigateLocal(shown.localPath, true);
      if (shown.connectionId) void get().navigateRemote(shown.connectionId, shown.remotePath, true);
    }
  },

  updateTabConnection: (connectionId, host) => {
    set((state) => {
      const title = connectionId && host ? host : 'Local Session';
      const remoteUpdates = connectionId ? {} : { remotePath: '/', remoteEntries: [], selectedRemotePaths: new Set<string>() };
      return updateActiveTab(state, { connectionId, title, ...remoteUpdates });
    });
    useConnectionStore.getState().focusConnection(connectionId);
  },

  setLeftConnectionId: async (id: string | null) => {
    // A server starts in its login folder ('.'), like the right pane.
    const defaultPath = id ? '.' : getDefaultLocalPath();
    set((state) => updateActiveTab(state, { leftConnectionId: id, localPath: defaultPath, localEntries: [] }));
    await get().navigateLocal(defaultPath);
  },

  setActivePane: (pane) => {
    set((state) => updateActiveTab(state, { activePane: pane }));
  },

  navigateLocal: async (path: string, skipSync?: boolean) => {
    const tabId = get().activeTabId;
    const seq = nextSeq(`${tabId}:local`);
    const oldPath = get().localPath;
    const leftId = get().leftConnectionId;
    set((state) => updateTab(state, tabId, { localLoading: true, localError: null, selectedLocalPaths: new Set() }));
    try {
      const result = leftId ? await api.listDirectory(leftId, path) : await api.listLocalDirectory(path);
      if (listingSeq.get(`${tabId}:local`) !== seq) return; // superseded
      const newPath = result.resolved_path;
      set((state) => updateTab(state, tabId, { localPath: newPath, localEntries: result.entries, localLoading: false }));
      recordVisit(tabId, 'local', leftId ?? 'local', oldPath, newPath);

      // Fetch git status for the new directory
      if (get().activeTabId === tabId) get().fetchGitStatus(newPath).catch(() => {});

      // Synchronized browsing trigger
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!skipSync && get().synchronizedBrowsing && tab?.connectionId && get().activeTabId === tabId) {
        const connId = tab.connectionId;
        const remotePath = tab.remotePath;
        if (newPath.length < oldPath.length && oldPath.startsWith(newPath)) {
          // Went up
          const parent = getParentPath(remotePath, false);
          get().navigateRemote(connId, parent, true);
        } else if (newPath.startsWith(oldPath) && newPath.length > oldPath.length) {
          // Went down
          let sub = newPath.slice(oldPath.length);
          if (sub.startsWith('\\') || sub.startsWith('/')) sub = sub.slice(1);
          get().navigateRemote(connId, joinPath(remotePath, sub.replace(/\\/g, '/'), false), true);
        }
      }
    } catch (error) {
      if (listingSeq.get(`${tabId}:local`) !== seq) return;
      set((state) => updateTab(state, tabId, { localLoading: false, localError: String(error) }));
    }
  },

  navigateRemote: async (connectionId: string, path: string, skipSync?: boolean) => {
    const tabId = get().activeTabId;
    const seq = nextSeq(`${tabId}:remote`);
    const oldPath = get().remotePath;
    set((state) => updateTab(state, tabId, { remoteLoading: true, remoteError: null, selectedRemotePaths: new Set() }));
    try {
      const result = await api.listDirectory(connectionId, path);
      if (listingSeq.get(`${tabId}:remote`) !== seq) return; // superseded
      const newPath = result.resolved_path;
      set((state) => updateTab(state, tabId, { remotePath: newPath, remoteEntries: result.entries, remoteLoading: false }));
      recordVisit(tabId, 'remote', connectionId, oldPath, newPath);
      // For "open where I left off".
      const profileId = useConnectionStore.getState().sessions[connectionId]?.profileId;
      if (profileId) rememberLastFolder(profileId, newPath);

      // Synchronized browsing trigger
      if (!skipSync && get().synchronizedBrowsing && get().activeTabId === tabId) {
        const localPath = get().localPath;
        const localIsRemote = !!get().leftConnectionId;
        if (newPath.length < oldPath.length && oldPath.startsWith(newPath)) {
          // Went up
          const parent = getParentPath(localPath, !localIsRemote);
          get().navigateLocal(parent, true);
        } else if (newPath.startsWith(oldPath) && newPath.length > oldPath.length) {
          // Went down
          let sub = newPath.slice(oldPath.length);
          if (sub.startsWith('/') || sub.startsWith('\\')) sub = sub.slice(1);
          get().navigateLocal(joinPath(localPath, sub, !localIsRemote), true);
        }
      }
    } catch (error) {
      if (listingSeq.get(`${tabId}:remote`) !== seq) return;
      set((state) => updateTab(state, tabId, { remoteLoading: false, remoteError: String(error) }));
    }
  },

  // A refresh re-lists the files tab in front, and marks the tabs behind it
  // that show the same place, so they list again when shown. With a tool tab
  // in front nothing is listed: its folder state is not on screen.
  refreshLocal: () => get().refreshPlace(get().leftConnectionId ?? 'local'),

  refreshRemote: (connectionId: string) => get().refreshPlace(connectionId),

  refreshPlace: async (place: string) => {
    const s = get();
    markStale(s.tabs, s.activeTabId, place);
    if (toolInFront(s)) return;
    const jobs: Promise<void>[] = [];
    if ((s.leftConnectionId ?? 'local') === place) jobs.push(get().navigateLocal(s.localPath));
    if (place !== 'local' && s.tabs.find((t) => t.id === s.activeTabId)?.connectionId === place) {
      jobs.push(get().navigateRemote(place, s.remotePath));
    }
    await Promise.all(jobs);
  },

  selectLocal: (path: string, multi?: boolean) => {
    set((state) => {
      const next = new Set(multi ? state.selectedLocalPaths : []);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return updateActiveTab(state, { selectedLocalPaths: next });
    });
  },

  selectLocalPaths: (paths: string[], overwrite: boolean) => {
    set((state) => {
      const next = new Set(overwrite ? [] : state.selectedLocalPaths);
      paths.forEach(p => next.add(p));
      return updateActiveTab(state, { selectedLocalPaths: next });
    });
  },

  selectRemote: (path: string, multi?: boolean) => {
    set((state) => {
      const next = new Set(multi ? state.selectedRemotePaths : []);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return updateActiveTab(state, { selectedRemotePaths: next });
    });
  },

  selectRemotePaths: (paths: string[], overwrite: boolean) => {
    set((state) => {
      const next = new Set(overwrite ? [] : state.selectedRemotePaths);
      paths.forEach(p => next.add(p));
      return updateActiveTab(state, { selectedRemotePaths: next });
    });
  },

  clearLocalSelection: () => {
    set((state) => updateActiveTab(state, { selectedLocalPaths: new Set() }));
  },

  clearRemoteSelection: () => {
    set((state) => updateActiveTab(state, { selectedRemotePaths: new Set() }));
  },

  createDirectory: async (connectionId, name) => {
    const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
    const isLocal = connectionId === 'local';
    const currentPath = isLeft ? get().localPath : get().remotePath;
    const fullPath = joinPath(currentPath, name, isLocal);
    try {
      await api.createDirectory(connectionId, fullPath, true);
    } catch (err) {
      // Refused for permission on an SSH server: offer sudo (Settings → Safety).
      const sudo = await import('../lib/sudoUpload');
      if (!sudo.canSudo(connectionId) || !sudo.isPermissionError(err) || !(await sudo.sudoMkdir(connectionId, fullPath))) throw err;
    }
    await get().refreshPlace(connectionId);
  },

  createFile: async (connectionId, name) => {
    const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
    const isLocal = connectionId === 'local';
    const currentPath = isLeft ? get().localPath : get().remotePath;
    await get().createFileAt(connectionId, joinPath(currentPath, name, isLocal));
  },

  createFileAt: async (connectionId, path) => {
    // Writing an empty file over one that exists would empty it.
    const taken = await api.getFileMetadata(connectionId, path).then(
      () => true,
      () => false
    );
    if (taken) throw new Error(`“${path.split(/[/\\]/).pop()}” already exists here.`);
    await api.writeFileContent(connectionId, path, '');
    await get().refreshPlace(connectionId);
  },

  deleteSelected: async (connectionId, permanent = false, chosen) => {
    // What was asked about (`chosen`), else the selection of the pane showing it now.
    let targets = chosen;
    if (!targets) {
      const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
      const selectedPaths = isLeft ? get().selectedLocalPaths : get().selectedRemotePaths;
      const entries = isLeft ? get().localEntries : get().remoteEntries;
      targets = Array.from(selectedPaths)
        .map((path) => entries.find((e) => e.path === path))
        .filter((e): e is NonNullable<typeof e> => !!e)
        .map((e) => ({ path: e.path, isDir: e.entry_type === 'directory' }));
    }

    // To the bin (or the Recycle Bin) when that is switched on; see lib/safeDelete.
    const { deleteSafely, announceDelete } = await import('../lib/safeDelete');
    const result = await deleteSafely(connectionId, targets, permanent);
    const failures = result.failures;
    const refresh = () => get().refreshPlace(connectionId);
    // Ctrl+Z (or Undo on the message) puts it back.
    const { recordBinned, useUndoStore } = await import('../lib/undo');
    const undoId = recordBinned(connectionId, result.binned);
    announceDelete(
      connectionId,
      result,
      () => void refresh(),
      (id) => void import('../components/file-browser/BinDialog').then((m) => m.openBin(id)),
      undoId ? () => void useUndoStore.getState().undo(undoId) : undefined,
    );

    await get().refreshPlace(connectionId);
    if (failures.length > 0) {
      throw new Error(`Could not delete ${failures.length} item(s):\n${failures.join('\n')}`);
    }
  },

  renameEntry: async (connectionId, oldPath, newPath) => {
    // Never over another item: this computer and many servers would replace it
    // without asking. (Only the case changing is the same item.)
    if (newPath.toLowerCase() !== oldPath.toLowerCase()) {
      const taken = await api.getFileMetadata(connectionId, newPath).then(
        () => true,
        () => false
      );
      if (taken) throw new Error(`“${newPath.split(/[/\\]/).pop()}” already exists here.`);
    }
    try {
      await api.renameEntry(connectionId, oldPath, newPath);
    } catch (err) {
      // Refused for permission on an SSH server: offer sudo (Settings → Safety).
      const sudo = await import('../lib/sudoUpload');
      if (!sudo.canSudo(connectionId) || !sudo.isPermissionError(err) || !(await sudo.sudoRename(connectionId, [{ from: oldPath, to: newPath }]))) throw err;
    }
    // Ctrl+Z puts the old name back (Settings → Safety).
    void import('../lib/undo').then((m) => m.recordRenames(connectionId, [{ from: oldPath, to: newPath }]));
    await get().refreshPlace(connectionId);
  },

  draggedItem: null,
  setDraggedItem: (draggedItem) => set({ draggedItem }),
}));

// A connection closed elsewhere (toolbar, vault revocation, tab close):
// detach every tab that still points at it.
useConnectionStore.subscribe((state, prev) => {
  if (state.sessions === prev.sessions) return;
  const removed = Object.keys(prev.sessions).filter((id) => !state.sessions[id]);
  if (removed.length === 0) return;
  const fs = useFileSystemStore.getState();
  const affected = fs.tabs.filter(
    (t) => (t.connectionId && removed.includes(t.connectionId)) || (t.leftConnectionId && removed.includes(t.leftConnectionId))
  );
  if (affected.length === 0) return;
  useFileSystemStore.setState((st) => {
    let next: Partial<FileSystemState> = {};
    let cur = st;
    for (const t of affected) {
      const updates: Partial<FileSystemTab> = {};
      if (t.connectionId && removed.includes(t.connectionId)) {
        Object.assign(updates, {
          connectionId: null,
          title: 'Local Session',
          remotePath: '/',
          remoteEntries: [],
          remoteError: null,
          selectedRemotePaths: new Set<string>(),
        });
      }
      if (t.leftConnectionId && removed.includes(t.leftConnectionId)) {
        Object.assign(updates, {
          leftConnectionId: null,
          localPath: getDefaultLocalPath(),
          localEntries: [],
          selectedLocalPaths: new Set<string>(),
        });
      }
      next = { ...next, ...updateTab(cur, t.id, updates) };
      cur = { ...cur, ...next } as FileSystemState;
    }
    return next;
  });
  // The active tab's left pane went back to the local disk: list it.
  if (affected.some((t) => t.id === fs.activeTabId && t.leftConnectionId && removed.includes(t.leftConnectionId))) {
    void useFileSystemStore.getState().navigateLocal(useFileSystemStore.getState().localPath);
  }
});
