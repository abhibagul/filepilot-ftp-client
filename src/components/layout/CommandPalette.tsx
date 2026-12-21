import { useState, useEffect, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { 
  Search, FileCode, HelpCircle, Laptop, Server, HardDrive, 
  Settings, RefreshCw, Sliders, LogOut, Shuffle, ShieldCheck,
  Play, Workflow as WorkflowIcon, Puzzle,
Trash2, Undo2, Compass, ListChecks, ArrowLeftRight, Eye, History, } from 'lucide-react';
import { openBin } from '../file-browser/BinDialog';
import { openChanged } from '../file-browser/ChangedDialog';
import { fileListCommand } from '../../lib/fileActions';
import { useUndoStore } from '../../lib/undo';
import { startTour } from './Tour';
import { useFileSystemStore, toolInFront } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useModalStore } from '../../stores/modalStore';
import * as api from '../../lib/tauri-api';
import { useThemeStore } from '../../stores/themeStore';
import { useToastStore } from '../../stores/toastStore';
import { openProfile } from '../../lib/openProfile';
import { ConnectCancelled } from '../../lib/profilePassword';
import { isFavorite, recentIds } from '../../lib/connectionMeta';
import type { ConnectionProfile } from '../../types/connection';
import { useWorkflowStore } from '../../stores/workflowStore';
import { usePluginStore } from '../../stores/pluginStore';
import { isPlace } from '../../lib/places';
import { useRestoreStore, resumePending } from '../../lib/sessionRestore';
import { activeSelection, hereFolder, placeOf, runCommandOnFiles } from '../../lib/pluginCommands';
import { installFromFolder, showPluginsView } from '../../lib/pluginActions';
import { commandApplies, commandOn } from '../../lib/pluginContributions';
import { runByHand } from '../workflows/WorkflowEditorTabPane';

interface PaletteItem {
  id: string;
  name: string;
  category: string;
  shortcut?: string;
  icon?: any;
  action: () => void;
}

export function CommandPalette() {
  const { commandPaletteOpen, setCommandPaletteOpen, filePaletteOpen, setFilePaletteOpen, activeTabId, addTab, duplicateTab, closeTab, activePane, localEntries, remoteEntries, localPath, remotePath, refreshLocal, refreshRemote, toggleCompareActive, toggleSynchronizedBrowsing, setSearchOpen, showMessageLog, showTransferPanel, toggleMessageLog, toggleTransferPanel, navigateLocal, navigateRemote, leftConnectionId, setLeftConnectionId, updateTabConnection } = useFileSystemStore(useShallow((s) => ({ commandPaletteOpen: s.commandPaletteOpen, setCommandPaletteOpen: s.setCommandPaletteOpen, filePaletteOpen: s.filePaletteOpen, setFilePaletteOpen: s.setFilePaletteOpen, activeTabId: s.activeTabId, addTab: s.addTab, duplicateTab: s.duplicateTab, closeTab: s.closeTab, activePane: s.activePane, localEntries: s.localEntries, remoteEntries: s.remoteEntries, localPath: s.localPath, remotePath: s.remotePath, refreshLocal: s.refreshLocal, refreshRemote: s.refreshRemote, toggleCompareActive: s.toggleCompareActive, toggleSynchronizedBrowsing: s.toggleSynchronizedBrowsing, setSearchOpen: s.setSearchOpen, showMessageLog: s.showMessageLog, showTransferPanel: s.showTransferPanel, toggleMessageLog: s.toggleMessageLog, toggleTransferPanel: s.toggleTransferPanel, navigateLocal: s.navigateLocal, navigateRemote: s.navigateRemote, leftConnectionId: s.leftConnectionId, setLeftConnectionId: s.setLeftConnectionId, updateTabConnection: s.updateTabConnection })));

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const profiles = useConnectionStore((s) => s.profiles);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const { prompt } = useModalStore();
  const notify = useToastStore.getState().addToast;

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isModeFile, setIsModeFile] = useState(false);
  // The open connections, from the app's own list (no asking the backend).
  const sessions = useConnectionStore((s) => s.sessions);
  const activeConnections = useMemo(() => Object.values(sessions).map((x) => x.info), [sessions]);

  const inputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);


  // Synchronize mode based on which palette was opened
  useEffect(() => {
    if (commandPaletteOpen) {
      setIsModeFile(false);
      setQuery('');
      setSelectedIndex(0);
    } else if (filePaletteOpen) {
      setIsModeFile(true);
      setQuery('');
      setSelectedIndex(0);
    }
  }, [commandPaletteOpen, filePaletteOpen]);

  // Focus input on mount / toggle
  useEffect(() => {
    if (commandPaletteOpen || filePaletteOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    }
  }, [commandPaletteOpen, filePaletteOpen]);

  if (!commandPaletteOpen && !filePaletteOpen) return null;

  const closePalette = () => {
    setCommandPaletteOpen(false);
    setFilePaletteOpen(false);
  };

  // Standard commands
  const staticCommands: PaletteItem[] = [
    {
      id: 'conn-mgr',
      name: 'Open Connection Manager',
      category: 'Session',
      shortcut: 'Ctrl + N',
      icon: Server,
      action: () => window.dispatchEvent(new CustomEvent('open-connection-modal')),
    },
    {
      id: 'migration-wizard',
      name: 'Open Multi-Cloud Migration Wizard',
      category: 'Actions',
      icon: Shuffle,
      action: () => window.dispatchEvent(new CustomEvent('open-migration-modal')),
    },
    {
      id: 'dry-run-toggle',
      name: 'Toggle Simulation / Dry Run Mode',
      category: 'Actions',
      icon: Sliders,
      action: () => window.dispatchEvent(new CustomEvent('toggle-dry-run')),
    },
    {
      id: 'toggle-encryption',
      name: 'Toggle Encrypted Uploads / Downloads',
      category: 'Security',
      icon: ShieldCheck,
      action: () => {
        const store = useFileSystemStore.getState();
        const next = !store.encryptionEnabled;
        store.setEncryptionEnabled(next);
        notify(`Encrypted transfers ${next ? 'enabled' : 'disabled'}.`, 'info');
      },
    },
    {
      id: 'create-dir',
      name: 'Create New Directory / Folder',
      category: 'Files',
      icon: HardDrive,
      action: async () => {
        const name = await prompt('Create Directory', 'Enter new directory name:');
        if (!name) return;
        // The store joins the name onto the pane's folder and refreshes it.
        const connectionId = activePane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');
        if (!connectionId) {
          notify('Connect to a server first.', 'warning');
          return;
        }
        try {
          await useFileSystemStore.getState().createDirectory(connectionId, name);
        } catch (err) {
          notify('Failed to create directory: ' + err, 'error', 8000);
        }
      },
    },
    {
      id: 'take-tour',
      name: 'Take the tour (a quick look around FilePilot)',
      category: 'Help',
      icon: Compass,
      action: () => startTour(),
    },
    {
      id: 'undo-file-change',
      name: 'Undo the last rename or delete',
      category: 'Files',
      icon: Undo2,
      shortcut: 'Ctrl+Z',
      action: () => void useUndoStore.getState().undo(),
    },
    {
      id: 'open-bin',
      name: 'Open the bin (put back deleted files)',
      category: 'Files',
      icon: Trash2,
      action: () => {
        // The server of the pane in use (the right one when the left is this computer).
        const conn = activePane === 'local' && leftConnectionId ? leftConnectionId : activeConnection?.connection_id;
        if (!conn) {
          notify('Connect to a server first: each server has its own bin.', 'info');
          return;
        }
        openBin(conn);
      },
    },
    {
      id: 'select-pattern',
      name: 'Select files by pattern (*.php, *.log…)',
      category: 'Files',
      icon: ListChecks,
      shortcut: 'Numpad +',
      action: () => fileListCommand(activePane, 'select-pattern'),
    },
    {
      id: 'invert-selection',
      name: 'Invert the selection',
      category: 'Files',
      icon: ArrowLeftRight,
      shortcut: 'Numpad *',
      action: () => fileListCommand(activePane, 'invert-selection'),
    },
    {
      id: 'find-changed',
      name: 'Find what changed (files changed recently in this folder)',
      category: 'Files',
      icon: History,
      action: () => {
        const fs = useFileSystemStore.getState();
        const conn = activePane === 'local' ? (leftConnectionId || 'local') : activeConnection?.connection_id;
        if (!conn) {
          notify('Connect to a server first.', 'info');
          return;
        }
        openChanged({ pane: activePane, connectionId: conn, root: activePane === 'local' ? fs.localPath : fs.remotePath });
      },
    },
    {
      id: 'toggle-hidden',
      name: 'Show or hide hidden files (dotfiles)',
      category: 'View',
      icon: Eye,
      action: () => fileListCommand(activePane, 'toggle-hidden'),
    },
    {
      id: 'create-file',
      name: 'Create New Empty File',
      category: 'Files',
      icon: FileCode,
      action: async () => {
        const name = await prompt('Create File', 'Enter new file name:');
        if (!name) return;
        // The store joins the name onto the pane's folder and refreshes it.
        const connectionId = activePane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');
        if (!connectionId) {
          notify('Connect to a server first.', 'warning');
          return;
        }
        try {
          await useFileSystemStore.getState().createFile(connectionId, name);
        } catch (err) {
          notify('Failed to create file: ' + err, 'error', 8000);
        }
      },
    },
    {
      id: 'settings',
      name: 'Open Application Settings',
      category: 'Preferences',
      shortcut: 'Ctrl + S',
      icon: Settings,
      action: () => window.dispatchEvent(new CustomEvent('open-settings-modal')),
    },
    {
      id: 'open-about',
      name: 'Open About FilePilot Panel',
      category: 'Help',
      icon: HelpCircle,
      action: () => window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'about' } })),
    },
    {
      id: 'open-credits',
      name: 'Open Credits & Open Source Thanks',
      category: 'Help',
      icon: Sliders,
      action: () => window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'credits' } })),
    },
    {
      id: 'shortcuts',
      name: 'Open Keyboard Shortcuts Panel',
      category: 'Help',
      shortcut: '?',
      icon: HelpCircle,
      action: () => window.dispatchEvent(new CustomEvent('open-shortcuts-modal')),
    },
    {
      id: 'new-tab',
      name: 'New Tab (Local Session)',
      category: 'Tabs',
      icon: Laptop,
      action: () => addTab('Local Session'),
    },
    {
      id: 'dup-tab',
      name: 'Duplicate Active Session Tab',
      category: 'Tabs',
      icon: Laptop,
      action: () => duplicateTab(activeTabId),
    },
    {
      id: 'close-tab',
      name: 'Close Active Session Tab',
      category: 'Tabs',
      icon: LogOut,
      action: () => closeTab(activeTabId),
    },
    {
      id: 'refresh',
      name: 'Refresh Directory Listings',
      category: 'Navigation',
      shortcut: 'Ctrl + R',
      icon: RefreshCw,
      action: async () => {
        if (activePane === 'local') {
          await refreshLocal();
        } else if (activeConnection) {
          await refreshRemote(activeConnection.connection_id);
        }
      },
    },
    {
      id: 'compare-toggle',
      name: 'Toggle Comparison Mode',
      category: 'Files',
      icon: Sliders,
      action: () => toggleCompareActive(),
    },
    {
      id: 'sync-browse-toggle',
      name: 'Toggle Synchronized Browsing',
      category: 'Navigation',
      icon: RefreshCw,
      action: () => toggleSynchronizedBrowsing(),
    },
    {
      id: 'console-toggle',
      name: 'Toggle Console Panel (Logs & Queue)',
      category: 'Layout',
      icon: Sliders,
      action: () => {
        const isOpen = showMessageLog || showTransferPanel;
        if (isOpen) {
          if (showMessageLog) toggleMessageLog();
          if (showTransferPanel) toggleTransferPanel();
        } else {
          toggleTransferPanel();
        }
      },
    },
    {
      id: 'search-files',
      name: 'Search Files recursively',
      category: 'Files',
      shortcut: 'Ctrl + F',
      icon: Search,
      action: () => setSearchOpen(true),
    },
    {
      id: 'fetch-url',
      name: 'Direct URL Download (Fetch Web File)',
      category: 'Files',
      icon: RefreshCw,
      action: async () => {
        const url = await prompt('Direct URL Download', 'Enter Web URL to download directly into active directory:');
        if (!url) return;
        const isLeft = activePane === 'local';
        const connId = isLeft ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');
        if (!connId) {
          notify('Connect to a server first.', 'warning');
          return;
        }
        try {
          notify(`Downloading ${url}…`, 'info', 3000);
          await api.downloadUrlToPath(url, connId === 'local' ? null : connId, isLeft ? localPath : remotePath);
          notify('Download complete.', 'success');
          void useFileSystemStore.getState().refreshPlace(connId);
        } catch (err) {
          notify('Failed to download URL: ' + err, 'error', 10000);
        }
      },
    },
    {
      id: 'focus-local',
      name: 'Focus Local Pane',
      category: 'Navigation',
      icon: HardDrive,
      action: () => useFileSystemStore.getState().setActivePane('local'),
    },
    {
      id: 'focus-remote',
      name: 'Focus Remote Pane',
      category: 'Navigation',
      icon: Server,
      action: () => {
        if (activeConnection) {
          useFileSystemStore.getState().setActivePane('remote');
        } else {
          notify('No active remote connection.', 'warning');
        }
      },
    },
    {
      id: 'disconnect',
      name: 'Disconnect from Current Server',
      category: 'Session',
      icon: LogOut,
      action: () => {
        if (activeConnection) {
          disconnect();
        }
      },
    },
    {
      id: 'toggle-theme',
      name: 'Toggle Dark / Light Mode',
      category: 'Preferences',
      icon: Shuffle,
      action: () => useThemeStore.getState().toggleTheme(),
    },
    {
      id: 'plugins-show',
      name: 'Show plugins',
      category: 'Plugins',
      icon: FileCode,
      action: () => showPluginsView(),
    },
    {
      id: 'plugins-install-folder',
      name: 'Install a plugin from a folder…',
      category: 'Plugins',
      icon: FileCode,
      action: () => void installFromFolder(),
    },
    {
      id: 'plugin-guide',
      name: 'Open Plugin Creator Developer Guide',
      category: 'Help',
      icon: FileCode,
      action: () => useFileSystemStore.getState().addPluginDocsTab(),
    },
    {
      id: 'macro-docs',
      name: 'Open the workflows and scripts guide',
      category: 'Help',
      icon: HelpCircle,
      action: () => useFileSystemStore.getState().addMacroDocsTab(),
    },
  ];

  // Saved profile connect shortcuts
  // Favourites, then recently used, then the rest; the group is searchable too.
  const recentOrder = new Map(recentIds().map((id, i) => [id, i]));
  const rank = (p: ConnectionProfile) => (isFavorite(p) ? -1000 : 0) + (recentOrder.get(p.id) ?? 500);
  const profileCommands: PaletteItem[] = (profiles || [])
    .filter(Boolean)
    .sort((a, b) => rank(a) - rank(b))
    .map((p) => ({
      id: `connect-profile-${p.id}`,
      name: `Connect to ${isFavorite(p) ? '★ ' : ''}${p.name}${p.folder ? ` (${p.folder})` : ''}`,
      category: 'Connections',
      shortcut: p.protocol?.toUpperCase() || '',
      icon: Server,
      action: async () => {
        notify(`Opening "${p.name}"…`, 'info', 3000);
        try {
          await openProfile(p);
        } catch (err) {
          if (!(err instanceof ConnectCancelled)) notify('Connection failed: ' + err, 'error', 10000);
        }
      },
    }));

  // Symmetrical pane switching controls
  const activeConnCommands: PaletteItem[] = [];
  
  // Left local switch option
  if (leftConnectionId !== null) {
    activeConnCommands.push({
      id: 'switch-left-local',
      name: 'Switch Left Pane to: Local Drive',
      category: 'Layout',
      icon: HardDrive,
      action: () => setLeftConnectionId(null),
    });
  }

  const activeConnList = Array.isArray(activeConnections) ? activeConnections.filter(Boolean) : [];
  activeConnList.forEach(c => {
    // Switch left pane
    if (leftConnectionId !== c.connection_id && (activeConnection?.connection_id !== c.connection_id)) {
      activeConnCommands.push({
        id: `switch-left-conn-${c.connection_id}`,
        name: `Switch Left Pane to Server: ${c.host}`,
        category: 'Layout',
        icon: Server,
        action: () => setLeftConnectionId(c.connection_id),
      });
    }
    // Switch right pane
    if (activeConnection?.connection_id !== c.connection_id && leftConnectionId !== c.connection_id) {
      activeConnCommands.push({
        id: `switch-right-conn-${c.connection_id}`,
        name: `Switch Right Pane to Server: ${c.host}`,
        category: 'Layout',
        icon: Server,
        action: () => {
          updateTabConnection(c.connection_id, c.host);
          navigateRemote(c.connection_id, '.');
        },
      });
    }
  });

  // Workflows: run any of them, or make a new one.
  const workflowCommands: PaletteItem[] = [
    {
      id: 'wf-new',
      name: 'New workflow',
      category: 'Workflows',
      icon: WorkflowIcon,
      action: () => window.dispatchEvent(new CustomEvent('open-new-workflow')),
    },
    ...useWorkflowStore
      .getState()
      .workflows.filter((w) => w.enabled)
      .map((w) => ({
        id: `wf-run-${w.id}`,
        name: `Run workflow: ${w.name}`,
        category: 'Workflows',
        shortcut: w.trigger.type === 'manual' ? w.trigger.shortcut : undefined,
        icon: Play,
        action: () => void runByHand(w.id),
      })),
    ...useWorkflowStore.getState().workflows.map((w) => ({
      id: `wf-open-${w.id}`,
      name: `Edit workflow: ${w.name}`,
      category: 'Workflows',
      icon: WorkflowIcon,
      action: () => useFileSystemStore.getState().addWorkflowTab(w.id, w.name),
    })),
  ];

  // Plugin commands offered in the palette: they act on the selected files.
  const pluginCommands: PaletteItem[] = usePluginStore
    .getState()
    .registeredCommands.filter((c) => c.where?.includes('palette'))
    .map((c) => ({
      id: `plugin-${c.pluginId}-${c.id}`,
      name: c.title,
      category: `Plugin: ${c.pluginName}`,
      icon: Puzzle,
      action: () => {
        const { files: selected, connectionId, pane } = activeSelection();
        const place = placeOf(connectionId);
        if (!commandOn(c, place)) {
          useToastStore.getState().addToast(`${c.title} works on ${(c.on ?? []).map((o) => (o === 'local' ? 'this computer' : `${o.toUpperCase()} connections`)).join(' and ')} only.`, 'warning');
          return;
        }
        // Nothing selected: a "here" command runs on the folder you are in.
        const files = selected.length === 0 && c.here ? [hereFolder(pane)] : selected;
        if (!commandApplies(c, files, place)) {
          useToastStore.getState().addToast(`${c.title}: select ${c.files ? `files like ${c.files}` : 'one or more files'} first.`, 'warning');
          return;
        }
        void runCommandOnFiles(c.pluginId, c.id, c.title, files, connectionId, pane);
      },
    }));

  // Every open tab, by its name: one way to any of them when many are open.
  const openTabCommands: PaletteItem[] = (() => {
    const fs = useFileSystemStore.getState();
    const { sessions, profiles } = useConnectionStore.getState();
    const pending = useRestoreStore.getState().pending;
    return fs.tabs
      .filter((t) => t.id !== fs.activeTabId)
      .map((t) => {
        const conn = t.connectionId ?? t.leftConnectionId;
        const profileId = conn ? sessions[conn]?.profileId : null;
        const name = (profileId && profiles.find((pr) => pr.id === profileId)?.name) || (isPlace(t) && !conn && !pending[t.id] ? 'This computer' : t.title);
        const n = fs.tabs.indexOf(t);
        return {
          id: `open-tab-${t.id}`,
          name: `Go to ${name}`,
          category: 'Open tabs',
          shortcut: n < 8 ? `Alt+${n + 1}` : n === fs.tabs.length - 1 ? 'Alt+9' : undefined,
          icon: isPlace(t) ? (conn ? Server : HardDrive) : WorkflowIcon,
          action: () => {
            fs.setActiveTabId(t.id);
            if (pending[t.id]) void resumePending(t.id);
          },
        };
      });
  })();

  // A plugin page, workflow or guide in front: no commands for "this folder"
  // or the panes (they would act on the hidden ones of that tab).
  const noFiles = toolInFront();
  const FOLDER_COMMANDS = new Set([
    'create-dir', 'create-file', 'select-pattern', 'invert-selection', 'find-changed', 'toggle-hidden',
    'refresh', 'compare-toggle', 'sync-browse-toggle', 'search-files', 'fetch-url', 'focus-local', 'focus-remote',
  ]);
  const allCommands = [
    ...openTabCommands,
    ...staticCommands.filter((c) => !(noFiles && FOLDER_COMMANDS.has(c.id))),
    ...workflowCommands,
    ...pluginCommands,
    ...profileCommands,
    ...(noFiles ? [] : activeConnCommands),
  ];

  // Resolve files list
  const activeEntries = noFiles ? [] : activePane === 'local' ? localEntries : remoteEntries;
  const filesList: PaletteItem[] = (activeEntries || [])
    .filter((e) => e && e.name !== '..' && e.name !== '.')
    .map((e) => ({
      id: e.path,
      name: e.name,
      category: 'Files',
      path: e.path,
      isDir: e.entry_type === 'directory',
      icon: FileCode,
      action: () => {
        if (e.entry_type === 'directory') {
          if (activePane === 'local') {
            navigateLocal(e.path);
          } else if (activeConnection) {
            navigateRemote(activeConnection.connection_id, e.path);
          }
        } else {
          if (activePane === 'local') {
            useFileSystemStore.getState().selectLocalPaths([e.path], true);
          } else {
            useFileSystemStore.getState().selectRemotePaths([e.path], true);
          }
        }
      }
    }));

  // Filtering list
  const queryLower = query.toLowerCase();
  const rawItems = isModeFile ? filesList : allCommands;

  const filteredItems = rawItems.filter((item) =>
    item && (
      item.name?.toLowerCase().includes(queryLower) ||
      item.category?.toLowerCase().includes(queryLower)
    )
  );

  // Group items by category to render category headers
  const categories: { [key: string]: typeof filteredItems } = {};
  filteredItems.forEach(item => {
    if (!item) return;
    const cat = item.category || 'Other';
    if (!categories[cat]) {
      categories[cat] = [];
    }
    categories[cat].push(item);
  });

  // Keep a flattened version of the grouped items to match index selection precisely
  const orderedItems: typeof filteredItems = [];
  Object.keys(categories).forEach(cat => {
    orderedItems.push(...(categories[cat] || []));
  });

  // Adjust scroll position for active index
  const adjustScroll = (index: number) => {
    if (!scrollContainerRef.current) return;
    const container = scrollContainerRef.current;
    const itemElements = container.querySelectorAll('.palette-item');
    if (itemElements.length > index) {
      const activeEl = itemElements[index] as HTMLElement;
      const containerTop = container.scrollTop;
      const containerBottom = containerTop + container.clientHeight;
      const elemTop = activeEl.offsetTop;
      const elemBottom = elemTop + activeEl.clientHeight;

      if (elemTop < containerTop) {
        container.scrollTop = elemTop;
      } else if (elemBottom > containerBottom) {
        container.scrollTop = elemBottom - container.clientHeight;
      }
    }
  };

  // Keep selectedIndex in bounds of matching items safely at render time
  const maxIdx = orderedItems.length - 1;
  const safeSelectedIndex = Math.max(0, Math.min(selectedIndex, maxIdx >= 0 ? maxIdx : 0));

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => {
        const next = prev + 1 >= orderedItems.length ? 0 : prev + 1;
        adjustScroll(next);
        return next;
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => {
        const next = prev - 1 < 0 ? orderedItems.length - 1 : prev - 1;
        adjustScroll(next);
        return next;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (orderedItems.length === 0) return;

      const activeItem = orderedItems[safeSelectedIndex];
      if (activeItem) {
        closePalette();
        activeItem.action();
      }
    } else if (e.key === 'Backspace' && query === '' && isModeFile) {
      e.preventDefault();
      setIsModeFile(false);
      setSelectedIndex(0);
    }
  };

  // Helper to render inline highlighted query text
  const highlightText = (text: string, highlight: string) => {
    if (!highlight.trim()) return <span>{text}</span>;
    const regex = new RegExp(`(${highlight.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')})`, 'gi');
    const parts = text.split(regex);
    return (
      <span>
        {parts.map((part, i) => 
          regex.test(part) ? (
            <mark key={i} className="bg-[#00b857]/30 text-[#00b857] font-semibold rounded-sm px-0.5">{part}</mark>
          ) : (
            <span key={i}>{part}</span>
          )
        )}
      </span>
    );
  };


  // Flattened ordered render array builders
  let absoluteIndex = 0;

  return (
    <div role="dialog" aria-modal="true" aria-label={isModeFile ? 'Go to file' : 'Command palette'} className="fixed inset-0 z-[100] flex items-start justify-center pt-[12vh] p-4 select-none">
      {/* Premium glassmorphic background overlay */}
      <div 
        className="absolute inset-0 bg-[#000a10]/80 backdrop-blur-md transition-opacity duration-200 animate-fade-in" 
        onClick={closePalette} 
      />

      {/* Glossy Palette Container with border glow */}
      <div className="relative w-full max-w-xl bg-surface-1 border border-border rounded-[12px] shadow-2xl overflow-hidden flex flex-col max-h-[70vh] animate-scale-in">
        
        {/* Search Input Box */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border">
          {isModeFile ? (
            <FileCode size={15} className="text-[#00b857] shrink-0" />
          ) : (
            <Search size={15} className="text-text-muted shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-autocomplete="list"
            aria-activedescendant={orderedItems.length > 0 ? `palette-item-${safeSelectedIndex}` : undefined}
            aria-label={isModeFile ? 'File name' : 'Command, or > and a file name'}
            placeholder={
              isModeFile
                ? "Search files in active directory (Backspace to exit)..."
                : "Type a command or '>' to filter files..."
            }
            className="flex-1 bg-transparent border-none text-text-primary text-[13px] focus:outline-none placeholder:text-text-muted font-sans"
          />
          <kbd aria-hidden className="shrink-0 bg-surface-2 border border-border rounded-[5px] px-1.5 py-0.5 text-[10px] font-semibold font-sans text-text-muted">
            Esc
          </kbd>
        </div>

        {/* Grouped Category Options List */}
        <div
          ref={scrollContainerRef}
          id="palette-results"
          role="listbox"
          aria-label="Results"
          className="flex-1 min-h-0 overflow-y-auto p-1.5 max-h-[min(440px,60vh)] scrollbar-thin"
        >
          {orderedItems.length === 0 ? (
            <div role="status" className="flex flex-col items-center justify-center py-10 text-center text-text-muted gap-2">
              <HelpCircle size={22} className="opacity-30" aria-hidden />
              <span className="text-[11px] font-bold">No results found for "{query}"</span>
            </div>
          ) : (
            Object.keys(categories).map((catName) => (
              <div key={catName} role="group" aria-label={catName}>
                {/* Category Header */}
                <div aria-hidden className="sticky top-0 z-[1] px-2.5 pt-2.5 pb-1 text-[10px] uppercase tracking-wider text-text-muted font-bold bg-surface-1">
                  {catName}
                </div>

                {/* Items */}
                {categories[catName].map((item) => {
                  const currentAbsIdx = absoluteIndex++;
                  const isActive = currentAbsIdx === safeSelectedIndex;
                  const Icon = item.icon || Laptop;

                  return (
                    <div
                      key={item.id}
                      id={`palette-item-${currentAbsIdx}`}
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setSelectedIndex(currentAbsIdx)}
                      onClick={() => {
                        closePalette();
                        item.action();
                      }}
                      className={`palette-item flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-[6px] cursor-pointer text-text-primary transition-colors ${
                        isActive ? 'bg-brand-500/10' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Icon size={13} aria-hidden className={`shrink-0 ${isActive ? 'text-text-primary' : 'text-text-muted'}`} />
                        <div className="flex flex-col min-w-0">
                          <span className="text-[12px] truncate leading-tight">
                            {highlightText(item.name, query)}
                          </span>
                          {isModeFile && (
                            <span className="text-[11px] text-text-muted truncate font-mono mt-0.5">
                              {item.id}
                            </span>
                          )}
                        </div>
                      </div>

                      {!isModeFile && item.shortcut && (
                        <span className="text-[10.5px] font-semibold text-text-muted bg-surface-2 border border-border px-1.5 py-px rounded-[5px] shrink-0">
                          <span className="sr-only">, shortcut </span>
                          {item.shortcut}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
