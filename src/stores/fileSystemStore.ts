import { create } from 'zustand';
import type { RemoteEntry } from '../types/file';
import * as api from '../lib/tauri-api';
import { useConnectionStore } from './connectionStore';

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
  type?: 'file-browser' | 'macro-editor' | 'macro-docs' | 'plugin-panel' | 'plugin-docs' | 'ssh-macro-editor';
  macroScriptId?: string;
  pluginId?: string;
  pluginPanelId?: string;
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
  addSshMacroEditorTab: (macroId: string, title: string) => void;
  addMacroDocsTab: () => void;
  addPluginPanelTab: (pluginId: string, panelId: string, title: string) => void;
  addPluginDocsTab: () => void;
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
  selectLocal: (path: string, multi?: boolean) => void;
  selectLocalPaths: (paths: string[], overwrite: boolean) => void;
  selectRemote: (path: string, multi?: boolean) => void;
  selectRemotePaths: (paths: string[], overwrite: boolean) => void;
  clearLocalSelection: () => void;
  clearRemoteSelection: () => void;
  createDirectory: (connectionId: string, name: string) => Promise<void>;
  createFile: (connectionId: string, name: string) => Promise<void>;
  deleteSelected: (connectionId: string) => Promise<void>;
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

function getDefaultLocalPath(): string {
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')) {
    return 'C:\\';
  }
  return '/';
}

function joinPath(dir: string, name: string, isLocal: boolean): string {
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

const updateActiveTab = (state: FileSystemState, updates: Partial<FileSystemTab>): Partial<FileSystemState> => {
  const tabs = state.tabs.map((tab) =>
    tab.id === state.activeTabId ? { ...tab, ...updates } : tab
  );
  return { tabs, ...updates };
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
    if (get().leftConnectionId) {
      set((state) => updateActiveTab(state, { localGitStatuses: {} }));
      return;
    }
    try {
      const statuses = await api.getGitStatus(path);
      set((state) => updateActiveTab(state, { localGitStatuses: statuses }));
    } catch {
      set((state) => updateActiveTab(state, { localGitStatuses: {} }));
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
    // Immediately fetch local root entries
    get().refreshLocal();
  },

  addMacroEditorTab: (scriptId, title) => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'macro-editor' && t.macroScriptId === scriptId);
      if (existing) {
        return {
          activeTabId: existing.id,
          ...existing
        };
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
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab
      };
    });
  },

  addSshMacroEditorTab: (macroId, title) => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'ssh-macro-editor' && t.sshMacroId === macroId);
      if (existing) {
        return {
          activeTabId: existing.id,
          ...existing
        };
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
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab
      };
    });
  },

  addMacroDocsTab: () => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'macro-docs');
      if (existing) {
        return {
          activeTabId: existing.id,
          ...existing
        };
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: 'Macro Docs',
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
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab
      };
    });
  },

  addPluginPanelTab: (pluginId, panelId, title) => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'plugin-panel' && t.pluginId === pluginId && t.pluginPanelId === panelId);
      if (existing) {
        return {
          activeTabId: existing.id,
          ...existing
        };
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
      };
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab
      };
    });
  },

  addPluginDocsTab: () => {
    set((state) => {
      const existing = state.tabs.find(t => t.type === 'plugin-docs');
      if (existing) {
        return {
          activeTabId: existing.id,
          ...existing
        };
      }
      const newId = crypto.randomUUID();
      const newTab: FileSystemTab = {
        id: newId,
        title: 'Plugin Creator Guide',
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
      return {
        tabs: [...state.tabs, newTab],
        activeTabId: newId,
        ...newTab
      };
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
  },

  closeTab: (id) => {
    set((state) => {
      if (state.tabs.length <= 1) return {};
      const filtered = state.tabs.filter((t) => t.id !== id);
      let nextActiveId = state.activeTabId;
      if (state.activeTabId === id) {
        nextActiveId = filtered[filtered.length - 1].id;
      }
      const activeTab = filtered.find((t) => t.id === nextActiveId)!;
      return {
        tabs: filtered,
        activeTabId: nextActiveId,
        ...activeTab,
      };
    });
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
  },

  updateTabConnection: (connectionId, host) => {
    set((state) => {
      const title = connectionId && host ? host : 'Local Session';
      const remoteUpdates = connectionId ? {} : { remotePath: '/', remoteEntries: [], selectedRemotePaths: new Set<string>() };
      return updateActiveTab(state, { connectionId, title, ...remoteUpdates });
    });
  },

  setLeftConnectionId: async (id: string | null) => {
    const defaultPath = id ? '/' : getDefaultLocalPath();
    set((state) => updateActiveTab(state, { leftConnectionId: id, localPath: defaultPath, localEntries: [] }));
    await get().refreshLocal();
  },

  setActivePane: (pane) => {
    set((state) => updateActiveTab(state, { activePane: pane }));
  },

  navigateLocal: async (path: string, skipSync?: boolean) => {
    const oldPath = get().localPath;
    set((state) => updateActiveTab(state, { localLoading: true, localError: null, selectedLocalPaths: new Set() }));
    try {
      const leftId = get().leftConnectionId;
      const result = leftId ? await api.listDirectory(leftId, path) : await api.listLocalDirectory(path);
      const newPath = result.resolved_path;
      set((state) => updateActiveTab(state, { localPath: newPath, localEntries: result.entries, localLoading: false }));
      
      // Fetch git status for the new directory
      get().fetchGitStatus(newPath).catch(() => {});

      // Synchronized browsing trigger
      const activeConnection = useConnectionStore.getState().activeConnection;
      if (!skipSync && get().synchronizedBrowsing && activeConnection) {
        const connId = activeConnection.connection_id;
        const remotePath = get().remotePath;
        if (newPath.length < oldPath.length && oldPath.startsWith(newPath)) {
          // Went up
          const parent = getParentPath(remotePath, false);
          get().navigateRemote(connId, parent, true);
        } else if (newPath.startsWith(oldPath) && newPath.length > oldPath.length) {
          // Went down
          let sub = newPath.slice(oldPath.length);
          if (sub.startsWith('\\') || sub.startsWith('/')) sub = sub.slice(1);
          get().navigateRemote(connId, joinPath(remotePath, sub, false), true);
        }
      }
    } catch (error) {
      set((state) => updateActiveTab(state, { localLoading: false, localError: String(error) }));
    }
  },

  navigateRemote: async (connectionId: string, path: string, skipSync?: boolean) => {
    const oldPath = get().remotePath;
    set((state) => updateActiveTab(state, { remoteLoading: true, remoteError: null, selectedRemotePaths: new Set() }));
    try {
      const result = await api.listDirectory(connectionId, path);
      const newPath = result.resolved_path;
      set((state) => updateActiveTab(state, { remotePath: newPath, remoteEntries: result.entries, remoteLoading: false }));

      // Synchronized browsing trigger
      if (!skipSync && get().synchronizedBrowsing) {
        const localPath = get().localPath;
        if (newPath.length < oldPath.length && oldPath.startsWith(newPath)) {
          // Went up
          const parent = getParentPath(localPath, true);
          get().navigateLocal(parent, true);
        } else if (newPath.startsWith(oldPath) && newPath.length > oldPath.length) {
          // Went down
          let sub = newPath.slice(oldPath.length);
          if (sub.startsWith('/') || sub.startsWith('\\')) sub = sub.slice(1);
          get().navigateLocal(joinPath(localPath, sub, true), true);
        }
      }
    } catch (error) {
      set((state) => updateActiveTab(state, { remoteLoading: false, remoteError: String(error) }));
    }
  },

  refreshLocal: async () => {
    const { localPath } = get();
    await get().navigateLocal(localPath);
  },

  refreshRemote: async (connectionId: string) => {
    const { remotePath } = get();
    await get().navigateRemote(connectionId, remotePath);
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
    await api.createDirectory(connectionId, fullPath, true);
    if (isLeft) {
      await get().refreshLocal();
    } else {
      await get().refreshRemote(connectionId);
    }
  },

  createFile: async (connectionId, name) => {
    const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
    const isLocal = connectionId === 'local';
    const currentPath = isLeft ? get().localPath : get().remotePath;
    const fullPath = joinPath(currentPath, name, isLocal);
    await api.writeFileContent(connectionId, fullPath, "");
    if (isLeft) {
      await get().refreshLocal();
    } else {
      await get().refreshRemote(connectionId);
    }
  },

  deleteSelected: async (connectionId) => {
    const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
    const selectedPaths = isLeft ? get().selectedLocalPaths : get().selectedRemotePaths;
    const entries = isLeft ? get().localEntries : get().remoteEntries;

    for (const path of selectedPaths) {
      const entry = entries.find((e) => e.path === path);
      if (entry) {
        const isDir = entry.entry_type === 'directory';
        await api.deleteEntry(connectionId, path, isDir);
      }
    }

    if (isLeft) {
      get().clearLocalSelection();
      await get().refreshLocal();
    } else {
      get().clearRemoteSelection();
      await get().refreshRemote(connectionId);
    }
  },

  renameEntry: async (connectionId, oldPath, newPath) => {
    const isLeft = connectionId === 'local' || connectionId === get().leftConnectionId;
    await api.renameEntry(connectionId, oldPath, newPath);
    if (isLeft) {
      await get().refreshLocal();
    } else {
      await get().refreshRemote(connectionId);
    }
  },

  draggedItem: null,
  setDraggedItem: (draggedItem) => set({ draggedItem }),
}));
