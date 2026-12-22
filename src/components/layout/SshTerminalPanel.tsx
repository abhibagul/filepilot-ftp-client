import { useEffect, useRef, useState, useCallback } from 'react';
import { takeTerminalDir, cdCommand, shellWord, TERMINAL_HERE_EVENT, TERMINAL_RUN_EVENT, takeTerminalRuns, looksLikePrompt, quietCdCommand } from '../../lib/terminalHere';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { SearchAddon } from 'xterm-addon-search';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore, toolInFront } from '../../stores/fileSystemStore';
import { invoke } from '@tauri-apps/api/core';
import {   
  RefreshCw, 
  Sliders, 
  Trash2, 
  Plug, 
  Plus,
  X,
  Play,
  Terminal as TermIcon,
  Folder as FolderIcon,
  File as FileIcon,
  Download,
  FileCode,
  Pin,
  PinOff,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Move,
  LayoutGrid,
  SquareTerminal,
  FolderInput,
  Columns2,
  Eraser,
  PanelRight,
  Loader2,
  Unplug,
} from 'lucide-react';
import { useThemeStore } from '../../stores/themeStore';
import { terminalTheme } from './ssh/terminalTheme';
import { FolderLinkMenu, IconButton, StatusDot } from './ssh/SshControls';

import { SplitPane } from './SplitPane';
import { useWorkflowStore } from '../../stores/workflowStore';
import { createWorkflow } from '../workflows/WorkflowsPanel';
import type { Workflow } from '../../lib/workflows/types';

/** Workflows shown as quick commands: their SSH commands, typed into the terminal. */
function terminalWorkflowSnippets(workflows: Workflow[]): MacroSnippet[] {
  return workflows
    .filter((w) => w.enabled && w.trigger.type === 'manual' && w.trigger.inTerminal)
    .map((w) => ({
      id: `workflow:${w.id}`,
      label: w.name,
      command: w.steps
        .filter((s) => s.enabled && s.kind === 'ssh')
        .map((s) => String(s.params.commands ?? ''))
        .join('\n'),
      category: 'Workflows',
    }))
    .filter((m) => m.command.trim());
}

const isWorkflowSnippet = (m: MacroSnippet) => !!m.id?.startsWith('workflow:');

function openSnippetWorkflow(id: string) {
  const wf = useWorkflowStore.getState().workflows.find((w) => w.id === id.slice('workflow:'.length));
  if (wf) useFileSystemStore.getState().addWorkflowTab(wf.id, wf.name);
}

/** A new quick command: a workflow with an SSH step, shown in the terminal. */
function newTerminalWorkflow() {
  createWorkflow('blocks', 'New quick command', {
    trigger: { type: 'manual', inTerminal: true },
    steps: [{ id: `s-${Date.now().toString(36)}`, kind: 'ssh', params: { server: 'active', commands: '' }, enabled: true, onError: 'stop' }],
  });
}
import 'xterm/css/xterm.css';

import {
  commandAfterPrompt,
  encryptText,
  decryptText,
  DEFAULT_MACROS,
  COMMANDS_LIST,
  renderHighlightedValue,
  getHomePrefix,
  translateSshToSftp,
  translateSftpToSsh,
} from './ssh/terminalHelpers';
import { saveDurable } from '../../lib/durableStorage';
import type { TerminalTab, MacroSnippet, HistoryItem, CommandSuggestion } from './ssh/terminalHelpers';

// Module-level cache to persist terminal instances and tabs list across component mounts/unmounts
const globalTerminals: Record<string, { term: Terminal; fit: FitAddon; search?: SearchAddon; unlisten?: () => void }> = {};
let globalTabs: TerminalTab[] = [];
let globalActiveTabId: string | null = null;

export function SshTerminalPanel() {
  const terminalsRef = { current: globalTerminals };

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const lastConnectRequest = useConnectionStore((s) => s.lastConnectRequest);
  const remotePath = useFileSystemStore((s) => s.remotePath);

  // Multi-tab state (initialized from module-level cache to persist connections)
  const [tabs, setTabsState] = useState<TerminalTab[]>(globalTabs);
  const [activeTabId, setActiveTabIdState] = useState<string | null>(globalActiveTabId);

  const setTabs = (val: TerminalTab[] | ((prev: TerminalTab[]) => TerminalTab[])) => {
    setTabsState((prev) => {
      const next = typeof val === 'function' ? val(prev) : val;
      globalTabs = next;
      return next;
    });
  };

  const setActiveTabId = (val: string | null | ((prev: string | null) => string | null)) => {
    setActiveTabIdState((prev) => {
      const next = typeof val === 'function' ? val(prev) : val;
      globalActiveTabId = next;
      return next;
    });
  };

  // Settings Drawer states (tied to the active tab values)
  const [sshHost, setSshHost] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [sshUser, setSshUser] = useState('root');
  const [sshPass, setSshPass] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  /** Per session: why it is not connected (the error), and whether it ever was. */
  const [tabNotes, setTabNotes] = useState<Record<string, { error?: string; ended?: boolean }>>({});
  const appTheme = useThemeStore((s) => s.theme);

  // Macro panel state
  const [showMacroPanel, setShowMacroPanel] = useState(true);
  // Folder linking (remembered): the file pane follows the terminal, and the other way.
  const [autoFollow, setAutoFollowState] = useState(() => localStorage.getItem('filepilot_ssh_files_follow') !== 'false');
  const [syncSftpToSsh, setSyncSftpToSshState] = useState(() => localStorage.getItem('filepilot_ssh_terminal_follows') !== 'false');
  const setAutoFollow = (on: boolean) => {
    localStorage.setItem('filepilot_ssh_files_follow', String(on));
    setAutoFollowState(on);
  };
  const setSyncSftpToSsh = (on: boolean) => {
    localStorage.setItem('filepilot_ssh_terminal_follows', String(on));
    setSyncSftpToSshState(on);
  };

  // Keepalive state
  const [keepaliveInterval, setKeepaliveInterval] = useState(() => {
    const saved = localStorage.getItem('filepilot_ssh_keepalive');
    return saved ? parseInt(saved) || 30 : 30;
  });

  useEffect(() => {
    localStorage.setItem('filepilot_ssh_keepalive', keepaliveInterval.toString());
  }, [keepaliveInterval]);

  // Keepalive is sent by the backend as SSH protocol messages (passed when a
  // session starts); nothing is typed into the shell.

  // Synchronize active SSH PTY tab/pane ID to global store for access by Macro Editors
  useEffect(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    const targetPaneId = tab?.activePaneId || activeTabId;
    useFileSystemStore.getState().setActiveSshTabId(targetPaneId);
  }, [activeTabId, tabs]);

  // Command typed history state
  const [commandHistory, setCommandHistory] = useState<HistoryItem[]>(() => {
    const saved = localStorage.getItem('filepilot_ssh_history');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return parsed.map((item: any) => {
          if (typeof item === 'string') {
            return { command: item, timestamp: Date.now() };
          }
          return item;
        });
      } catch {
        return [];
      }
    }
    return [];
  });

  const [sidebarTab, setSidebarTab] = useState<'macros' | 'history'>('macros');
  const [sidebarWidth, setSidebarWidth] = useState(224);

  // Pinned commands state (loaded and decrypted from local storage)
  const [pinnedCommands, setPinnedCommands] = useState<string[]>(() => {
    const saved = localStorage.getItem('filepilot_ssh_pinned');
    if (saved) {
      try {
        const parsed: string[] = JSON.parse(saved);
        return parsed.map((p) => decryptText(p)).filter(Boolean);
      } catch {
        return [];
      }
    }
    return [];
  });

  const togglePinCommand = (cmd: string) => {
    setPinnedCommands((prev) => {
      const updated = prev.includes(cmd) ? prev.filter((c) => c !== cmd) : [...prev, cmd];
      const encrypted = updated.map((c) => encryptText(c));
      saveDurable('filepilot_ssh_pinned', JSON.stringify(encrypted));
      return updated;
    });
  };

  // Execution Confirmation & Right-click Context Menu states
  const [confirmCommand, setConfirmCommand] = useState<string | null>(null);
  const [macroContextMenu, setMacroContextMenu] = useState<{
    x: number;
    y: number;
    macro: MacroSnippet;
  } | null>(null);

  useEffect(() => {
    const handleCloseMenu = () => {
      setMacroContextMenu(null);
    };
    window.addEventListener('click', handleCloseMenu);
    return () => window.removeEventListener('click', handleCloseMenu);
  }, []);

  // Editing tab name state
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editTabValue, setEditTabValue] = useState('');

  const connTriggerRef = useRef<Record<string, number>>({});
  const [connTrigger, setConnTrigger] = useState(0);

  const lastHostRef = useRef<string | null>(null);

  // Auto-provision and connect tab on connection request changes
  useEffect(() => {
    if (lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp') {
      const currentReqKey = `${lastConnectRequest.username || 'root'}@${lastConnectRequest.host}:${lastConnectRequest.port || 22}`;
      if (lastHostRef.current === currentReqKey) return;
      lastHostRef.current = currentReqKey;

      // Decided here, not inside a state update: React may run those twice
      // (development), which made a session whose id was not the one in front.
      const existing = globalTabs.find(
        (t) => t.host === lastConnectRequest.host && t.user === (lastConnectRequest.username || 'root')
      );
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      {
        const tabId = crypto.randomUUID();
        const newTab: TerminalTab = {
          id: tabId,
          name: `${lastConnectRequest.username || 'root'}@${lastConnectRequest.host}`,
          host: lastConnectRequest.host,
          port: String(lastConnectRequest.port || 22),
          user: lastConnectRequest.username || 'root',
          pass: lastConnectRequest.password || '',
          connectionStatus: 'disconnected',
          currentDir: '~',
          layout: 'single',
          panes: [tabId],
          activePaneId: tabId,
        };
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(tabId);
        setShowSettings(false);
      }
    } else if (tabs.length === 0) {
      // Spawn empty default tab if no active sftp connection is present and tabs are empty
      const tabId = crypto.randomUUID();
      const newTab: TerminalTab = {
        id: tabId,
        name: 'New Session',
        host: '',
        port: '22',
        user: 'root',
        pass: '',
        connectionStatus: 'disconnected',
        currentDir: '~',
        layout: 'single',
        panes: [tabId],
        activePaneId: tabId,
      };
      setTabs([newTab]);
      setActiveTabId(tabId);
      setShowSettings(true);
    }
  }, [lastConnectRequest]);

  // Sessions but none in front (or one that is gone): the last one comes forward.
  useEffect(() => {
    if (tabs.length > 0 && !tabs.some((t) => t.id === activeTabId)) setActiveTabId(tabs[tabs.length - 1].id);
  }, [tabs, activeTabId]);

  // Sync state helpers
  const updateTabStatus = (tabId: string, status: 'connected' | 'disconnected' | 'connecting') => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, connectionStatus: status } : t))
    );
  };

  const updateTabDirectory = (tabId: string, dir: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, currentDir: dir } : t))
    );
  };

  // Autocomplete states
  const [suggestions, setSuggestions] = useState<CommandSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [cursorPos, setCursorPos] = useState({ top: 0, left: 0 });

  // Autocomplete refs to bypass React stale closures in xterm handlers
  const showSuggestionsRef = useRef(showSuggestions);
  const suggestionsRef = useRef(suggestions);
  const activeIndexRef = useRef(activeIndex);
  const acceptSuggestionRef = useRef(() => {});

  useEffect(() => {
    showSuggestionsRef.current = showSuggestions;
    suggestionsRef.current = suggestions;
    activeIndexRef.current = activeIndex;
  }, [showSuggestions, suggestions, activeIndex]);

  const getActivePaneId = () => {
    if (!activeTabId) return null;
    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab) return null;
    return tab.activePaneId || activeTabId;
  };

  const getActiveCommandLine = () => {
    const paneId = getActivePaneId();
    if (!paneId) return '';
    const session = terminalsRef.current[paneId];
    if (!session) return '';
    const buffer = session.term.buffer.active;
    const line = buffer.getLine(buffer.cursorY + buffer.baseY);
    if (!line) return '';
    const lineText = line.translateToString(true);
    return commandAfterPrompt(lineText) ?? '';
  };

  const getQueryWord = () => {
    const cmdLine = getActiveCommandLine();
    const rawWords = cmdLine.split(/\s+/);
    return rawWords[rawWords.length - 1] || '';
  };

  const updateCursorPosition = (currentList?: CommandSuggestion[]) => {
    const paneId = getActivePaneId();
    if (!paneId) return;
    const paneEl = terminalElementsRef.current[paneId];
    if (paneEl) {
      const cursorEl = paneEl.querySelector('.xterm-cursor');
      if (cursorEl) {
        const rect = cursorEl.getBoundingClientRect();
        const parentEl = document.getElementById('ssh-terminal-workspace-container');
        const parentRect = parentEl?.getBoundingClientRect();
        if (parentRect) {
          const listToUse = currentList || suggestionsRef.current;
          const estHeight = Math.min(listToUse.length * 26 + 8, 192);

          const spaceBelow = window.innerHeight - rect.bottom;
          const spaceAbove = rect.top - parentRect.top;

          let topPos = rect.bottom - parentRect.top + 4;
          if (spaceBelow < estHeight + 15 && spaceAbove > spaceBelow) {
            topPos = rect.top - parentRect.top - estHeight - 4;
          }

          const maxLeft = parentRect.width - 330;
          const leftPos = Math.max(10, Math.min(rect.left - parentRect.left, maxLeft));

          setCursorPos({
            top: topPos,
            left: leftPos,
          });
        }
      }
    }
  };

  const updateSuggestionsList = useCallback(() => {
    if (!activeTabId) {
      setShowSuggestions(false);
      return;
    }
    const tab = tabsRef.current.find(t => t.id === activeTabId);
    if (!tab || tab.connectionStatus !== 'connected') {
      setShowSuggestions(false);
      return;
    }

    const cmdLine = getActiveCommandLine();
    const words = cmdLine.split(/\s+/).filter(Boolean);
    const rawWords = cmdLine.split(/\s+/);
    const lastWord = rawWords[rawWords.length - 1] || '';

    if (!cmdLine.trim()) {
      setShowSuggestions(false);
      return;
    }

    let newList: CommandSuggestion[] = [];
    const firstWord = words[0] || '';
    const remoteEntries = useFileSystemStore.getState().remoteEntries;

    if (words.length <= 1 && !cmdLine.endsWith(' ')) {
      newList = COMMANDS_LIST.filter(c => c.value.toLowerCase().startsWith(firstWord.toLowerCase()));
    } else {
      const isCd = firstWord === 'cd' || firstWord === 'ls';
      const entries: CommandSuggestion[] = remoteEntries.map(e => ({
        value: e.name,
        type: e.entry_type === 'directory' ? 'folder' as const : 'file' as const,
        desc: e.entry_type === 'directory' ? 'Directory' : `File (${e.size} bytes)`
      }));

      if (isCd) {
        entries.unshift({ value: '..', type: 'folder', desc: 'Parent directory' });
      }

      const filtered = entries.filter(e => e.value.toLowerCase().startsWith(lastWord.toLowerCase()));
      
      if (isCd) {
        newList = filtered.filter(e => e.type === 'folder');
      } else {
        newList = filtered;
      }
    }

    if (newList.length > 0) {
      setSuggestions(newList);
      setActiveIndex(prev => prev >= newList.length ? 0 : prev);
      setShowSuggestions(true);
      updateCursorPosition(newList);
    } else {
      setShowSuggestions(false);
    }
  }, [activeTabId, tabs]);

  const acceptSuggestion = useCallback(() => {
    const current = suggestionsRef.current[activeIndexRef.current];
    if (!current) return;

    const cmdLine = getActiveCommandLine();
    const words = cmdLine.split(' ');
    const lastWord = words[words.length - 1] || '';

    const backspaceChar = '\x7f';
    const backspaces = backspaceChar.repeat(lastWord.length);
    
    let replacement = current.value;
    if (current.type === 'folder' && !replacement.endsWith('/')) {
      replacement += '/';
    } else if (current.type === 'command') {
      replacement += ' ';
    }

    const payload = backspaces + replacement;
    const bytes = Array.from(new TextEncoder().encode(payload));
    const paneId = getActivePaneId();
    invoke('write_ssh_input', { tabId: paneId || activeTabId, data: bytes }).catch(() => {});

    setShowSuggestions(false);
  }, [activeTabId, tabs]);

  useEffect(() => {
    acceptSuggestionRef.current = acceptSuggestion;
  }, [acceptSuggestion]);

  // Click outside listener to dismiss suggestions dropdown and snap selector
  const [showSnapSelector, setShowSnapSelector] = useState(false);

  useEffect(() => {
    const handleOutsideClick = () => {
      setShowSuggestions(false);
      setShowSnapSelector(false);
    };
    window.addEventListener('click', handleOutsideClick);
    return () => window.removeEventListener('click', handleOutsideClick);
  }, []);


  const handleAddTab = () => {
    const tabId = crypto.randomUUID();
    const newTab: TerminalTab = {
      id: tabId,
      name: 'New Session',
      host: lastConnectRequest?.host || '',
      port: lastConnectRequest?.protocol.toLowerCase() === 'sftp' ? String(lastConnectRequest.port || 22) : '22',
      user: lastConnectRequest?.username || 'root',
      pass: lastConnectRequest?.password || '',
      connectionStatus: 'disconnected',
      currentDir: '~',
      layout: 'single',
      panes: [tabId],
      activePaneId: tabId,
    };
    setTabs([...tabs, newTab]);
    setActiveTabId(tabId);
    setShowSettings(true);
  };

  const handleCloseTab = (tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (tab) {
      const activePanes = tab.panes || [tabId];
      activePanes.forEach((paneId: string) => {
        // Shutdown PTY on backend
        invoke('close_ssh_pty', { tabId: paneId }).catch(() => {});

        // Clean up local listeners and instance
        const session = terminalsRef.current[paneId];
        if (session) {
          if (session.unlisten) session.unlisten();
          session.term.dispose();
          delete terminalsRef.current[paneId];
        }
      });
    }

    if (connTriggerRef.current[tabId]) {
      delete connTriggerRef.current[tabId];
    }

    const tabIndex = tabs.findIndex((t) => t.id === tabId);
    const newTabs = tabs.filter((t) => t.id !== tabId);
    setTabs(newTabs);

    if (activeTabId === tabId) {
      if (newTabs.length > 0) {
        const nextActiveIndex = Math.max(0, tabIndex - 1);
        setActiveTabId(newTabs[nextActiveIndex].id);
      } else {
        setActiveTabId(null);
      }
    }
  };

  const handleApplySettings = () => applyConnection({ host: sshHost, port: sshPort, user: sshUser, pass: sshPass });

  /** (Re)connect the session in front with these details. */
  const applyConnection = (c: { host: string; port: string; user: string; pass: string }) => {
    if (!activeTabId) return;
    setSshHost(c.host);
    setSshPort(c.port);
    setSshUser(c.user);
    setSshPass(c.pass);
    setTabNotes((n) => ({ ...n, [activeTabId]: {} }));
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId
          ? {
              ...t,
              host: c.host,
              port: c.port,
              user: c.user,
              pass: c.pass,
              name: c.host ? `${c.user}@${c.host}` : 'New Session',
              connectionStatus: 'disconnected',
            }
          : t
      )
    );

    // Clean up old session instance
    const oldSession = terminalsRef.current[activeTabId];
    if (oldSession) {
      if (oldSession.unlisten) oldSession.unlisten();
      oldSession.term.dispose();
      delete terminalsRef.current[activeTabId];
    }

    setShowSettings(false);
    // Trigger reconnection
    connTriggerRef.current[activeTabId] = (connTriggerRef.current[activeTabId] || 0) + 1;
    setConnTrigger((t) => t + 1);
  };

  /** Connect the session in front to the server of the file pane (its SFTP login). */
  const connectToPaneServer = () => {
    if (!lastConnectRequest) return;
    applyConnection({
      host: lastConnectRequest.host,
      port: lastConnectRequest.protocol.toLowerCase() === 'sftp' ? String(lastConnectRequest.port || 22) : '22',
      user: lastConnectRequest.username || 'root',
      pass: lastConnectRequest.password || '',
    });
  };

  const handleAutoFill = () => {
    if (lastConnectRequest && activeTabId) {
      setSshHost(lastConnectRequest.host);
      setSshPort(
        lastConnectRequest.protocol.toLowerCase() === 'sftp'
          ? String(lastConnectRequest.port || 22)
          : '22'
      );
      setSshUser(lastConnectRequest.username || 'root');
      setSshPass(lastConnectRequest.password || '');
    }
  };

  /** A folder the terminal should go to as soon as it is free (the newest wins). */
  const pendingCdRef = useRef<{ paneId: string; target: string; since: number } | null>(null);
  const cdTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (cdTimerRef.current) window.clearTimeout(cdTimerRef.current);
  }, []);

  /**
   * Take a terminal to `target` without getting in the way: only at a
   * prompt (never into vim, top or a half-typed command: it waits until the
   * shell is back), and the line it types is erased once it worked.
   */
  const typeCd = (paneId: string, target: string) => {
    pendingCdRef.current = { paneId, target, since: Date.now() };
    if (cdTimerRef.current) window.clearTimeout(cdTimerRef.current);
    const tryNow = () => {
      cdTimerRef.current = null;
      const p = pendingCdRef.current;
      const session = p && terminalsRef.current[p.paneId];
      if (!p || !session) return;
      const b = session.term.buffer.active;
      const line = b.getLine(b.baseY + b.cursorY)?.translateToString(false) ?? '';
      const ready = b.type !== 'alternate' && looksLikePrompt(line.slice(0, b.cursorX)) && line.slice(b.cursorX).trim() === '';
      if (!ready) {
        // Busy: look again shortly, for a while.
        if (Date.now() - p.since < 10 * 60 * 1000) cdTimerRef.current = window.setTimeout(tryNow, 700);
        else pendingCdRef.current = null;
        return;
      }
      pendingCdRef.current = null;
      const cmd = quietCdCommand(p.target, b.cursorX, session.term.cols);
      invoke('write_ssh_input', { tabId: p.paneId, data: Array.from(new TextEncoder().encode(cmd)) }).catch(() => {});
    };
    tryNow();
  };

  const handleSyncPath = () => {
    const currentRemotePath = useFileSystemStore.getState().remotePath;
    if (!activeTabId || !currentRemotePath) return;
    const tab = tabs.find(t => t.id === activeTabId);
    if (!tab) return;

    const sshTarget = translateSftpToSsh(currentRemotePath || '/', tab.user, tab.homeDir, tab.sftpHomeDir);
    updateTabDirectory(activeTabId, sshTarget);
    lastSyncPathRef.current = currentRemotePath;

    // Take the terminal there (at its prompt, without leaving a line behind).
    typeCd(activeTabId, sshTarget);
    
    // Focus terminal
    const session = terminalsRef.current[activeTabId];
    if (session) {
      session.term.focus();
    }
  };

  const handleClear = () => {
    if (activeTabId) {
      const session = terminalsRef.current[activeTabId];
      if (session) {
        session.term.clear();
        // Request clear history on backend for this session connection
        const tab = tabs.find(t => t.id === activeTabId);
        if (tab && tab.host) {
          invoke('clear_ssh_history', { host: tab.host, username: tab.user, port: parseInt(tab.port) || 22 }).catch(() => {});
        }
      }
    }
  };

  const handleRenameTabSubmit = (tabId: string) => {
    if (editTabValue.trim()) {
      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, name: editTabValue.trim() } : t))
      );
    }
    setEditingTabId(null);
  };

  const runMacro = (command: string) => {
    if (!activeTabId) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    const targetPaneId = tab?.activePaneId || activeTabId;
    const session = terminalsRef.current[targetPaneId];
    if (session && session.term) {
      const fullCommand = command.endsWith('\n') ? command : `${command}\n`;
      const bytes = Array.from(new TextEncoder().encode(fullCommand));
      invoke('write_ssh_input', { tabId: targetPaneId, data: bytes }).catch(() => {});
      session.term.focus();
    }
  };

  // Custom Macro creation and deletion helpers
  const [macros, setMacros] = useState<MacroSnippet[]>([]);
  const workflows = useWorkflowStore((s) => s.workflows);

  // Reload macros list from localStorage whenever sidebar tab is displayed or macros are updated
  useEffect(() => {
    let stored: MacroSnippet[];
    const saved = localStorage.getItem('filepilot_ssh_macros');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        stored = parsed.map((m: any) => {
          if (!m.id) {
            return { ...m, id: crypto.randomUUID() };
          }
          return m;
        });
      } catch {
        stored = DEFAULT_MACROS;
      }
    } else {
      stored = DEFAULT_MACROS;
      saveDurable('filepilot_ssh_macros', JSON.stringify(DEFAULT_MACROS));
    }
    // SSH macros you made are workflows now: list those shown in the
    // terminal instead of the old copies.
    const moved = new Set(workflows.filter((w) => w.migratedFrom?.kind === 'ssh-macro').map((w) => w.migratedFrom!.id));
    setMacros([...stored.filter((m) => !moved.has(m.id ?? '')), ...terminalWorkflowSnippets(workflows)]);
  }, [sidebarTab, activeTabId, workflows]);

  /** Only the macros saved here (not the ones that come from workflows). */
  const savedMacros = (list: MacroSnippet[]) => list.filter((m) => !isWorkflowSnippet(m));

  const handleDuplicateMacro = (macro: MacroSnippet) => {
    const newItem: MacroSnippet = {
      id: crypto.randomUUID(),
      label: `${macro.label} - Copy`,
      command: macro.command,
      category: macro.category,
    };
    const updated = [...macros, newItem];
    setMacros(updated);
    saveDurable('filepilot_ssh_macros', JSON.stringify(savedMacros(updated)));
  };

  const handleDeleteMacroById = (id?: string) => {
    if (!id) return;
    if (id.startsWith('workflow:')) {
      // A workflow: change or delete it in Workflows.
      openSnippetWorkflow(id);
      return;
    }
    const updated = macros.filter((m) => m.id !== id);
    setMacros(updated);
    saveDurable('filepilot_ssh_macros', JSON.stringify(savedMacros(updated)));
  };

  // Exposes complete terminal scrollback buffer to download
  const exportTerminalLog = (tabId: string) => {
    const session = terminalsRef.current[tabId];
    if (!session || !session.term) return;
    const term = session.term;
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (line) {
        lines.push(line.translateToString(true));
      }
    }
    const logText = lines.join('\n');
    const blob = new Blob([logText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ssh_session_${tabId}_log.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Draggable sidebar resizing handler
  const handleResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    // Get active workspace container width
    const container = document.getElementById('ssh-terminal-workspace-container');
    const containerWidth = container ? container.getBoundingClientRect().width : window.innerWidth;
    const maxAllowedWidth = Math.max(200, Math.round(containerWidth * 0.6)); // Allow up to 60% width max

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = startX - moveEvent.clientX; // drag left to expand
      const newWidth = Math.max(160, Math.min(maxAllowedWidth, startWidth + deltaX));
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      // Recalculate and resize all active terminal split cells
      setTimeout(() => {
        Object.keys(terminalsRef.current).forEach((paneId) => {
          try {
            terminalsRef.current[paneId]?.fit.fit();
          } catch {}
        });
      }, 50);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const lastSyncPathRef = useRef<string | null>(null);

  // Estimate remote directory sync using client-side CLI parsing
  const handleCdCommand = (cmd: string) => {
    const trimmed = cmd.trim();
    if (trimmed.startsWith('cd ') || trimmed === 'cd') {
      let target = trimmed.slice(3).trim();
      
      // Clean target by removing wrapping single or double quotes
      if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
        target = target.slice(1, -1);
      }
      target = target.replace(/^["']|["']$/g, '').trim();

      const tab = tabs.find(t => t.id === activeTabId);
      if (!tab) return;
      
      let newDir = tab.currentDir;
      const currentRemotePath = useFileSystemStore.getState().remotePath || '/';
      const homePath = translateSftpToSsh(currentRemotePath || '/', tab.user, tab.homeDir, tab.sftpHomeDir);

      if (!target || target === '~') {
        newDir = homePath;
      } else if (target === '..') {
        if (newDir !== '/' && newDir !== homePath) {
          const parts = newDir.split('/').filter(Boolean);
          parts.pop();
          newDir = '/' + parts.join('/');
        } else {
          newDir = '/';
        }
      } else if (target.startsWith('/')) {
        newDir = target;
      } else {
        const base = newDir === '~' ? homePath : newDir;
        newDir = base.endsWith('/') ? `${base}${target}` : `${base}/${target}`;
      }

      // Cleanup path formatting (remove double slashes and trailing slashes)
      newDir = newDir.replace(/\/+/g, '/').replace(/(?!^\/)\/$/, '');
      updateTabDirectory(tab.id, newDir);

      // Follow in the files tab in front, only when it shows this server.
      const fs = useFileSystemStore.getState();
      const front = fs.tabs.find((t) => t.id === fs.activeTabId);
      if (autoFollow && activeConnection && !toolInFront(fs) && front?.connectionId === activeConnection.connection_id) {
        const sftpTarget = translateSshToSftp(newDir, tab.user, tab.homeDir, tab.sftpHomeDir);
        lastSyncPathRef.current = sftpTarget;
        useFileSystemStore.getState().navigateRemote(activeConnection.connection_id, sftpTarget).catch(() => {});
      }
    }
  };

  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  // "Open terminal here": cd the connected terminal into the folder. A
  // terminal still connecting takes the folder when it starts.
  useEffect(() => {
    const goThere = () => {
      const tab = tabsRef.current.find((t) => t.id === activeTabId);
      if (!tab || tab.connectionStatus !== 'connected') return;
      const dir = takeTerminalDir();
      if (!dir) return;
      const paneId = tab.activePaneId || tab.id;
      const sshTarget = translateSftpToSsh(dir, tab.user, tab.homeDir, tab.sftpHomeDir);
      updateTabDirectory(tab.id, sshTarget);
      lastSyncPathRef.current = dir;
      invoke('write_ssh_input', { tabId: paneId, data: Array.from(new TextEncoder().encode(cdCommand(sshTarget))) }).catch(() => {});
      terminalsRef.current[paneId]?.term.focus();
    };
    goThere();
    window.addEventListener(TERMINAL_HERE_EVENT, goThere);
    return () => window.removeEventListener(TERMINAL_HERE_EVENT, goThere);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, tabs]);

  // A plugin's command (e.g. a shell in a Docker container): a new tab for
  // its server, which types the command once the shell is ready.
  useEffect(() => {
    const open = () => {
      const runs = takeTerminalRuns();
      if (!runs.length) return;
      const added: TerminalTab[] = runs.map((r) => {
        const id = crypto.randomUUID();
        return {
          id,
          name: r.title.slice(0, 60),
          host: r.credentials.host,
          port: String(r.credentials.port || 22),
          user: r.credentials.username || 'root',
          pass: r.credentials.password || '',
          options: r.credentials.options,
          profileId: r.credentials.profile_id,
          runOnConnect: r.command,
          connectionStatus: 'disconnected',
          currentDir: '~',
          layout: 'single',
          panes: [id],
          activePaneId: id,
        };
      });
      setTabs((prev) => [...prev, ...added]);
      setActiveTabId(added[added.length - 1].id);
      setShowSettings(false);
    };
    open();
    window.addEventListener(TERMINAL_RUN_EVENT, open);
    return () => window.removeEventListener(TERMINAL_RUN_EVENT, open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync directory from SFTP panel to active SSH terminal PTY (Bi-directional follow)
  useEffect(() => {
    if (!syncSftpToSsh || !activeTabId || !remotePath) return;

    // Check if the file browser is currently loading
    const remoteLoading = useFileSystemStore.getState().remoteLoading;
    if (remoteLoading) return;

    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab || tab.connectionStatus !== 'connected') return;

    const sshTarget = translateSftpToSsh(remotePath || '/', tab.user, tab.homeDir, tab.sftpHomeDir);
    const normalizedRemote = sshTarget.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
    const normalizedTabDir = tab.currentDir.replace(/\/+/g, '/').replace(/\/$/, '') || '/';

    if (normalizedRemote !== normalizedTabDir && lastSyncPathRef.current !== remotePath) {
      lastSyncPathRef.current = remotePath;
      updateTabDirectory(activeTabId, sshTarget);

      // Take the terminal there (at its prompt, without leaving a line behind).
      typeCd(activeTabId, sshTarget);
    }
  }, [remotePath, syncSftpToSsh, activeTabId]);

  // Update tab currentDir when remotePath first becomes available
  useEffect(() => {
    if (activeTabId && remotePath && remotePath !== '/') {
      setTabs((prev) => {
        const tab = prev.find(t => t.id === activeTabId);
        if (!tab) return prev;
        const sshTarget = translateSftpToSsh(remotePath || '/', tab.user, tab.homeDir, tab.sftpHomeDir);
        
        let hasChanges = false;
        const updated = prev.map((t) => {
          if (t.id === activeTabId && (t.currentDir === '~' || t.currentDir === '/')) {
            if (t.currentDir !== sshTarget) {
              hasChanges = true;
              return { ...t, currentDir: sshTarget };
            }
          }
          return t;
        });
        return hasChanges ? updated : prev;
      });
    }
  }, [remotePath, activeTabId]);

  // Find/Search in terminal scrollback states (by pane ID)
  const [showSearch, setShowSearch] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState<Record<string, string>>({});

  // Drag feedback states for reordering splits
  const [draggingPaneId, setDraggingPaneId] = useState<string | null>(null);
  const [dragOverPaneId, setDragOverPaneId] = useState<string | null>(null);

  const handleSearchChange = (paneId: string, query: string) => {
    setSearchQuery((prev) => ({ ...prev, [paneId]: query }));
    const session = terminalsRef.current[paneId];
    if (session && session.search) {
      session.search.findNext(query, { incremental: true });
    }
  };

  const handleSearchNext = (paneId: string) => {
    const query = searchQuery[paneId] || '';
    const session = terminalsRef.current[paneId];
    if (session && session.search && query) {
      session.search.findNext(query);
    }
  };

  const handleSearchPrev = (paneId: string) => {
    const query = searchQuery[paneId] || '';
    const session = terminalsRef.current[paneId];
    if (session && session.search && query) {
      session.search.findPrevious(query);
    }
  };

  const toggleSearch = (paneId: string, show: boolean) => {
    setShowSearch((prev) => ({ ...prev, [paneId]: show }));
    if (!show) {
      setSearchQuery((prev) => ({ ...prev, [paneId]: '' }));
      const session = terminalsRef.current[paneId];
      if (session) {
        session.term.clearSelection();
        session.term.focus();
      }
    }
  };

  // Drag & Drop paste absolute path helper or split rearrangement
  const handleTerminalDrop = (paneId: string, e: React.DragEvent) => {
    e.preventDefault();

    // Check if it is a pane swap (rearranging splits)
    const sourcePaneId = e.dataTransfer.getData('text/plain');
    if (sourcePaneId && activeTabId && (sourcePaneId.startsWith(activeTabId + '-pane') || sourcePaneId === activeTabId)) {
      if (sourcePaneId !== paneId) {
        setTabs((prev) =>
          prev.map((t) => {
            if (t.id === activeTabId) {
              const panes = t.panes || [t.id];
              const idxSource = panes.indexOf(sourcePaneId);
              const idxTarget = panes.indexOf(paneId);
              if (idxSource !== -1 && idxTarget !== -1) {
                const newPanes = [...panes];
                newPanes[idxSource] = paneId;
                newPanes[idxTarget] = sourcePaneId;
                
                // Trigger xterm refitting on swap
                setTimeout(() => {
                  newPanes.forEach((pId) => {
                    try {
                      terminalsRef.current[pId]?.fit.fit();
                    } catch {}
                  });
                }, 50);

                return { ...t, panes: newPanes };
              }
            }
            return t;
          })
        );
      }
      return;
    }

    const draggedItem = useFileSystemStore.getState().draggedItem;
    if (draggedItem && draggedItem.entry) {
      // One shell word: names with spaces, quotes, $ or ` are not expanded.
      const raw = draggedItem.entry.path;
      const path = /^[\w@%+=:,./-]+$/.test(raw) ? raw : shellWord(raw);
      const bytes = Array.from(new TextEncoder().encode(path));
      invoke('write_ssh_input', { tabId: paneId, data: bytes }).catch(() => {});
      
      const session = terminalsRef.current[paneId];
      session?.term.focus();
    }
  };

  const handleSplitSizeChange = (idx: number, size: number) => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id === activeTabId) {
          const currentSizes = t.splitSizes || [];
          const nextSizes = [...currentSizes];
          for (let i = 0; i <= idx; i++) {
            if (nextSizes[i] === undefined) {
              if (i === 0) {
                nextSizes[i] = t.layout === 'split-v' || t.layout === 'grid' ? 250 : 50;
              } else {
                nextSizes[i] = 50;
              }
            }
          }
          nextSizes[idx] = Math.round(size);
          return { ...t, splitSizes: nextSizes };
        }
        return t;
      })
    );
  };

  const handleToggleMaximizePane = (paneId: string) => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id === activeTabId) {
          const isCurrentlyMaximized = t.maximizedPaneId === paneId;
          return {
            ...t,
            maximizedPaneId: isCurrentlyMaximized ? undefined : paneId,
          };
        }
        return t;
      })
    );

    // Fit terminals on grid dimensions change
    setTimeout(() => {
      Object.keys(terminalsRef.current).forEach((pId) => {
        try {
          terminalsRef.current[pId]?.fit.fit();
        } catch {}
      });
    }, 50);
  };

  // Add a new split pane (up to 4 max)
  const handleAddNewSplit = () => {
    if (!activeTabId) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return;

    const activePanes = tab.panes || [activeTabId];
    if (activePanes.length >= 4) return; // Cap at 4 splits

    const nextIndex = activePanes.length + 1;
    const newPaneId = `${activeTabId}-pane${nextIndex}`;
    const newPanes = [...activePanes, newPaneId];

    // Progression layout rules:
    // 2 panes -> split-h (columns)
    // 3 panes -> grid-h (horizontal grid)
    // 4 panes -> grid-v (quad grid)
    let targetLayout = tab.layout || 'single';
    if (newPanes.length === 2) {
      targetLayout = 'split-h';
    } else if (newPanes.length === 3) {
      targetLayout = 'grid-h';
    } else if (newPanes.length === 4) {
      targetLayout = 'grid-v';
    }

    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId
          ? {
              ...t,
              layout: targetLayout,
              panes: newPanes,
              activePaneId: newPaneId,
              splitSizes: undefined,
            }
          : t
      )
    );

    // Trigger connection for the new split pane
    connTriggerRef.current[newPaneId] = (connTriggerRef.current[newPaneId] || 0) + 1;
    setConnTrigger((t) => t + 1);
  };

  // Rearrange existing splits layout mode without adding/removing panes
  const handleSetLayout = (layoutMode: 'split-h' | 'split-v' | 'grid-h' | 'grid-v' | 'rows-3-1' | 'rows-1-3') => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId
          ? {
              ...t,
              layout: layoutMode,
              splitSizes: undefined,
            }
          : t
      )
    );
    // Fit cells for all active terminals
    setTimeout(() => {
      const activePanes = terminalsRef.current;
      Object.keys(activePanes).forEach((pId) => {
        try {
          terminalsRef.current[pId]?.fit.fit();
        } catch {}
      });
    }, 50);
  };

  const handleClosePane = (paneIdToClose: string) => {
    if (!activeTabId) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return;

    const activePanes = tab.panes || [activeTabId];
    if (activePanes.length <= 1) return; // Cannot close the last pane

    // Close PTY session on backend
    invoke('close_ssh_pty', { tabId: paneIdToClose }).catch(() => {});

    // Clean up terminal reference
    const session = terminalsRef.current[paneIdToClose];
    if (session) {
      if (session.unlisten) session.unlisten();
      session.term.dispose();
      delete terminalsRef.current[paneIdToClose];
    }

    const newPanes = activePanes.filter((id: string) => id !== paneIdToClose);
    const newActivePaneId = tab.activePaneId === paneIdToClose ? newPanes[newPanes.length - 1] : tab.activePaneId;

    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId
          ? {
              ...t,
              layout: newPanes.length > 2 ? 'grid' : (t.layout === 'grid' ? 'split-h' : t.layout),
              panes: newPanes,
              activePaneId: newActivePaneId,
              maximizedPaneId: t.maximizedPaneId === paneIdToClose ? undefined : t.maximizedPaneId,
              splitSizes: undefined,
            }
          : t
      )
    );
  };

  const handlePaneFocus = (paneId: string) => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) => (t.id === activeTabId ? { ...t, activePaneId: paneId } : t))
    );
    const session = terminalsRef.current[paneId];
    if (session) {
      session.term.focus();
    }
  };

  const terminalElementsRef = useRef<Record<string, HTMLDivElement>>({});

  const bindTerminalEl = (paneId: string, el: HTMLDivElement | null) => {
    if (el) {
      terminalElementsRef.current[paneId] = el;
      const session = terminalsRef.current[paneId];
      if (session) {
        if (session.term.element !== el) {
          el.innerHTML = '';
          session.term.open(el);
          session.fit.fit();
          
          const tab = tabsRef.current.find((t) => t.id === activeTabId);
          if (tab && paneId === tab.activePaneId) {
            session.term.focus();
          }
        }
      }

      // DOM-level focus listener to coordinate pane selection on viewport clicks
      const handleFocus = () => {
        const tab = tabsRef.current.find((t) => t.id === activeTabId);
        if (tab && tab.activePaneId !== paneId) {
          setTabs((prev) =>
            prev.map((t) => (t.id === activeTabId ? { ...t, activePaneId: paneId } : t))
          );
        }
      };
      
      el.addEventListener('focusin', handleFocus);
      (el as any)._focusHandler = handleFocus;
    } else {
      const oldEl = terminalElementsRef.current[paneId];
      if (oldEl && (oldEl as any)._focusHandler) {
        oldEl.removeEventListener('focusin', (oldEl as any)._focusHandler);
      }
      delete terminalElementsRef.current[paneId];
    }
  };

  const ensureTerminalConnected = (paneId: string, tab: TerminalTab) => {
    let session = terminalsRef.current[paneId];
    if (session) return;

    // Create new xterm terminal
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.2,
      fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
      // The app's theme (and it changes with it, see below).
      theme: terminalTheme(useThemeStore.getState().theme),
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    const searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);

    // Auto-copy on text selection
    term.onSelectionChange(() => {
      if (term.hasSelection()) {
        const selectedText = term.getSelection();
        navigator.clipboard.writeText(selectedText).catch(() => {});
      }
    });

    terminalsRef.current[paneId] = { term, fit: fitAddon, search: searchAddon };


    // Bind DOM container if already rendered
    const el = terminalElementsRef.current[paneId];
    if (el) {
      el.innerHTML = '';
      term.open(el);
      fitAddon.fit();
      term.focus();
    }

    term.attachCustomKeyEventHandler((e) => {
      // Find search overlay keyboard shortcut: Ctrl+F / Cmd+F
      if (e.ctrlKey && e.key === 'f') {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === 'keydown') {
          toggleSearch(paneId, true);
        }
        return false;
      }

      if (showSuggestionsRef.current) {
        const isControlKey = e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab' || e.key === 'Escape';
        if (isControlKey) {
          e.preventDefault();
          e.stopPropagation();
          if (e.type === 'keydown') {
            if (e.key === 'ArrowDown') {
              setActiveIndex((prev) => (prev + 1) % suggestionsRef.current.length);
            } else if (e.key === 'ArrowUp') {
              setActiveIndex((prev) => (prev - 1 + suggestionsRef.current.length) % suggestionsRef.current.length);
            } else if (e.key === 'Tab') {
              acceptSuggestionRef.current();
            } else if (e.key === 'Escape') {
              setShowSuggestions(false);
            }
          }
          return false;
        }
        if (e.key === 'Enter') {
          if (e.type === 'keydown') {
            setShowSuggestions(false);
          }
        }
      }
      return true;
    });

    if (!tab.host) {
      term.writeln('\x1b[31mSSH PTY Session Config Missing\x1b[0m');
      term.writeln('\x1b[90mConfigure remote connection details above to start.\x1b[0m');
      updateTabStatus(tab.id, 'disconnected');
      return;
    }

    updateTabStatus(tab.id, 'connecting');
    term.writeln(`\x1b[90mConnecting to ${tab.user || 'root'}@${tab.host}…\x1b[0m`);

    // Key/agent options and the vault profile belong to the connection they
    // came from: only reuse them when this tab targets that same server.
    const port = parseInt(tab.port) || 22;
    const sameServer =
      !!lastConnectRequest &&
      lastConnectRequest.host === tab.host &&
      (lastConnectRequest.port || 22) === port &&
      lastConnectRequest.username === tab.user;
    const credentials = {
      host: tab.host,
      port,
      username: tab.user,
      password: tab.pass || undefined,
      // A tab opened for a server (a plugin's) has its own key options.
      options: tab.options ?? (sameServer ? lastConnectRequest?.options || undefined : undefined),
      profile_id: tab.profileId ?? (sameServer ? useConnectionStore.getState().activeProfileId || undefined : undefined),
    };

    invoke('start_ssh_pty_session', {
      tabId: paneId,
      credentials,
      cols: term.cols,
      rows: term.rows,
      keepaliveSecs: Math.max(0, keepaliveInterval),
    })
      .then(() => {
        updateTabStatus(tab.id, 'connected');
        setTabNotes((n) => ({ ...n, [tab.id]: {} }));
        term.writeln(`\x1b[90mConnected to ${tab.user || 'root'}@${tab.host}.\x1b[0m\r\n`);

        // Auto-align directory on connection and force shell profile and color aliases
        setTimeout(() => {
          // "Open terminal here" wins over the folder the pane shows. A plugin's
          // tab runs its command where the login starts.
          const currentRemotePath = tab.runOnConnect ? '' : (takeTerminalDir() ?? useFileSystemStore.getState().remotePath);
          const tabSftpHome = currentRemotePath || '/';
          setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, sftpHomeDir: tabSftpHome } : t));

          if (currentRemotePath) {
            const sshTarget = translateSftpToSsh(tabSftpHome, tab.user, tab.homeDir, tabSftpHome);
            updateTabDirectory(tab.id, sshTarget);
            lastSyncPathRef.current = currentRemotePath;
            const initCmd = `export TERM=xterm-256color; [ -f /etc/profile ] && . /etc/profile; [ -f ~/.bashrc ] && . ~/.bashrc; alias ls='ls --color=auto' 2>/dev/null; alias grep='grep --color=auto' 2>/dev/null; export LS_COLORS="di=1;32"; echo "===FP_HOME:\$HOME==="; cd -- ${shellWord(sshTarget)}; clear\n`;
            const initBytes = Array.from(new TextEncoder().encode(initCmd));
            invoke('write_ssh_input', { tabId: paneId, data: initBytes }).catch(() => {});
          } else {
            const initCmd = `export TERM=xterm-256color; [ -f /etc/profile ] && . /etc/profile; [ -f ~/.bashrc ] && . ~/.bashrc; alias ls='ls --color=auto' 2>/dev/null; alias grep='grep --color=auto' 2>/dev/null; export LS_COLORS="di=1;32"; echo "===FP_HOME:\$HOME==="; clear\n`;
            const initBytes = Array.from(new TextEncoder().encode(initCmd));
            invoke('write_ssh_input', { tabId: paneId, data: initBytes }).catch(() => {});
          }
          // Once: a reconnect of this tab does not run it again.
          if (tab.runOnConnect && paneId === tab.id) {
            const run = `${tab.runOnConnect}\n`;
            setTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, runOnConnect: undefined } : t)));
            invoke('write_ssh_input', { tabId: paneId, data: Array.from(new TextEncoder().encode(run)) }).catch(() => {});
          }
        }, 800);

        // Hook PTY event listeners
        import('@tauri-apps/api/event').then(async ({ listen }) => {
          let stdoutAccumulator = '';
          const unlistenStdout = await listen<number[]>(`ssh-stdout:${paneId}`, (event) => {
            const bytes = event.payload;
            term.write(new Uint8Array(bytes));

            // Real-time terminal command syntax highlighting
            setTimeout(() => {
              try {
                const buffer = term.buffer.active;
                const lineIndex = buffer.cursorY + buffer.baseY;
                const line = buffer.getLine(lineIndex);
                if (!line) return;
                const lineText = line.translateToString(true);
                const promptMatch = lineText.match(/^(.*[\$#]\s*)/);
                if (!promptMatch) return;

                const promptLength = promptMatch[1].length;
                const cmdPart = lineText.slice(promptLength);
                if (!cmdPart.trim()) return;

                if (buffer.cursorX < promptLength) return;

                const firstWord = cmdPart.split(/\s+/)[0];
                if (COMMANDS_LIST.some(c => c.value === firstWord)) {
                  const originalCursorX = buffer.cursorX;
                  const moveToStart = `\r\x1b[${promptLength}C`;
                  const clearRight = `\x1b[K`;
                  const coloredCmd = `\x1b[1;32m${firstWord}\x1b[0m` + cmdPart.slice(firstWord.length);
                  const restoreCursor = `\r\x1b[${originalCursorX}C`;

                  if (!(term as any).isRepainting) {
                    (term as any).isRepainting = true;
                    term.write(moveToStart + clearRight + coloredCmd + restoreCursor, () => {
                      (term as any).isRepainting = false;
                    });
                  }
                }
              } catch {}
            }, 20);

            // Accumulate to parse home directory silently
            const text = new TextDecoder().decode(new Uint8Array(bytes));
            stdoutAccumulator += text;
            if (stdoutAccumulator.includes('===FP_HOME:')) {
              const match = stdoutAccumulator.match(/===FP_HOME:([^\s=]+)===/);
              if (match && match[1]) {
                const homeDir = match[1].trim();
                setTabs((prev) =>
                  prev.map((t) =>
                    t.id === tab.id
                      ? { ...t, homeDir, currentDir: t.currentDir === '~' || t.currentDir === '/' || t.currentDir === getHomePrefix(t.user) ? homeDir : t.currentDir }
                      : t
                  )
                );
                stdoutAccumulator = '';
              }
            }

            // Re-evaluate suggestions after terminal renders
            setTimeout(() => {
              updateSuggestionsList();
            }, 30);
          });

          const unlistenClosed = await listen<void>(`ssh-closed:${paneId}`, () => {
            updateTabStatus(tab.id, 'disconnected');
            setTabNotes((n) => ({ ...n, [tab.id]: { ended: true } }));
            term.writeln('\r\n\x1b[90mThe session ended.\x1b[0m');
          });

          if (terminalsRef.current[paneId]) {
            terminalsRef.current[paneId].unlisten = () => {
              unlistenStdout();
              unlistenClosed();
            };
          }
        });

        // Redirect keyboard inputs to PTY
        term.onData((data) => {
          if (data === '\r' || data === '\n') {
            setShowSuggestions(false);
            const buffer = term.buffer.active;
            const cmdLineIndex = buffer.cursorY + buffer.baseY;
            const line = buffer.getLine(cmdLineIndex);
            if (line) {
              const lineText = line.translateToString(true);
              const typed = commandAfterPrompt(lineText);
              if (typed !== null) {
                const cmd = typed.trim();
                handleCdCommand(cmd);
                if (cmd) {
                  setCommandHistory((prev) => {
                    if (prev[0]?.command === cmd) return prev;
                    const newItem: HistoryItem = { command: cmd, timestamp: Date.now() };
                    const updated = [newItem, ...prev.filter((c) => c.command !== cmd)].slice(0, 50);
                    localStorage.setItem('filepilot_ssh_history', JSON.stringify(updated));
                    return updated;
                  });
                }
              }
            }
          }

          const bytes = Array.from(new TextEncoder().encode(data));
          invoke('write_ssh_input', { tabId: paneId, data: bytes }).catch(() => {});
        });

        // Resize PTY
        term.onResize(({ cols, rows }) => {
          invoke('resize_ssh_pty', { tabId: paneId, cols, rows }).catch(() => {});
        });
      })
      .catch((err: any) => {
        updateTabStatus(tab.id, 'disconnected');
        setTabNotes((n) => ({ ...n, [tab.id]: { error: String(err) } }));
        term.writeln(`\r\n\x1b[31mCould not connect: ${err.toString()}\x1b[0m`);
      });
  };

  // The terminals take the app's light or dark colours.
  useEffect(() => {
    const theme = terminalTheme(appTheme);
    for (const session of Object.values(terminalsRef.current)) session.term.options.theme = theme;
  }, [appTheme]);

  // Central connection coordinator effect
  useEffect(() => {
    if (!activeTabId) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab) return;

    setSshHost(tab.host);
    setSshPort(tab.port);
    setSshUser(tab.user);
    setSshPass(tab.pass);

    const activePanes = tab.panes || [activeTabId];
    activePanes.forEach((paneId) => {
      ensureTerminalConnected(paneId, tab);
    });
  }, [activeTabId, connTrigger, tabs]);

  // Observer coordinating resizing on panel resizing completions
  useEffect(() => {
    const handleResize = () => {
      Object.keys(terminalsRef.current).forEach((paneId) => {
        try {
          terminalsRef.current[paneId]?.fit.fit();
        } catch {}
      });
    };
    window.addEventListener('resize', handleResize);
    
    const resizeObserver = new ResizeObserver(() => {
      handleResize();
    });
    
    const panelContainer = document.getElementById('ssh-terminal-workspace-container');
    if (panelContainer) {
      resizeObserver.observe(panelContainer);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      resizeObserver.disconnect();
    };
  }, []);

  // Context menu right click copy / paste handler (MobaXterm/PuTTY style)
  useEffect(() => {
    const handleContextMenu = async (e: MouseEvent) => {
      if (!activeTabId) return;
      const tab = tabs.find(t => t.id === activeTabId);
      if (!tab) return;
      const activePanes = tab.panes || [activeTabId];

      // Find which pane element contains the clicked context menu target
      let targetPaneId = tab.activePaneId || activeTabId;
      let clickedInsideTerminal = false;
      for (const paneId of activePanes) {
        const el = terminalElementsRef.current[paneId];
        if (el && el.contains(e.target as Node)) {
          targetPaneId = paneId;
          clickedInsideTerminal = true;
          break;
        }
      }

      if (!clickedInsideTerminal) return; // Only capture right clicks inside terminal viewports

      e.preventDefault();
      try {
        // Focus the target pane
        handlePaneFocus(targetPaneId);

        const session = terminalsRef.current[targetPaneId];
        const hasSelection = session && session.term.hasSelection();

        if (hasSelection) {
          // Copy selection to clipboard
          const selectedText = session.term.getSelection();
          await navigator.clipboard.writeText(selectedText);
          session.term.clearSelection();
        } else {
          // Paste clipboard content to terminal PTY input
          const text = await navigator.clipboard.readText();
          // As the terminal's own paste: with bracketed paste (when the shell
          // asks for it) several lines wait for Enter instead of running.
          if (text) session?.term.paste(text);
        }
      } catch (err) {
        console.error('Failed to handle right click copy/paste:', err);
      }
    };

    window.addEventListener('contextmenu', handleContextMenu);
    return () => {
      window.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [activeTabId, tabs, connTrigger]);



  const activeTab = tabs.find((t) => t.id === activeTabId);

  return (
    <div className="w-full h-full bg-surface-0 overflow-hidden flex flex-col relative text-[11px] text-text-primary select-none">
      
      {/* Sessions, and what acts on the one in front */}
      <div className="h-10 flex items-center gap-2 px-2 bg-surface-1 border-b border-border shrink-0 select-none">
        <div role="tablist" aria-label="SSH sessions" className="flex items-center gap-1 min-w-0 overflow-x-auto scrollbar-none">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isEditing = editingTabId === tab.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                onClick={() => setActiveTabId(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setActiveTabId(tab.id);
                }}
                onDoubleClick={() => {
                  setEditingTabId(tab.id);
                  setEditTabValue(tab.name);
                }}
                title={`${tab.name} · double-click to rename`}
                className={`group relative flex items-center gap-2 h-7 pl-2.5 pr-1 rounded-md cursor-pointer shrink-0 ${
                  isActive
                    ? 'bg-surface-2 text-text-primary shadow-[inset_0_-2px_0_var(--color-brand-500)]'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                }`}
              >
                <StatusDot status={tab.connectionStatus} />
                {isEditing ? (
                  <input
                    type="text"
                    value={editTabValue}
                    onChange={(e) => setEditTabValue(e.target.value)}
                    onBlur={() => handleRenameTabSubmit(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleRenameTabSubmit(tab.id);
                      if (e.key === 'Escape') setEditingTabId(null);
                    }}
                    autoFocus
                    aria-label="Session name"
                    className="bg-surface-1 border border-brand-500 text-text-primary px-1 py-0.5 rounded text-[11.5px] w-28 focus:outline-none"
                  />
                ) : (
                  <span className="max-w-[160px] truncate text-[11.5px] font-medium">{tab.name}</span>
                )}
                <button
                  type="button"
                  aria-label={`Close ${tab.name}`}
                  title="Close session"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(tab.id);
                  }}
                  className={`w-5 h-5 rounded inline-flex items-center justify-center border-none bg-transparent cursor-pointer text-text-muted hover:text-text-primary hover:bg-surface-hover ${
                    isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                  }`}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <IconButton title="New SSH session" onClick={handleAddTab}>
            <Plus size={14} />
          </IconButton>
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-0.5 shrink-0">
          {/* The terminal and the file pane can keep to the same folder. */}
          <div className="hidden md:block mr-1.5">
            <FolderLinkMenu
              filesFollow={autoFollow}
              terminalFollows={syncSftpToSsh}
              onFilesFollow={setAutoFollow}
              onTerminalFollows={setSyncSftpToSsh}
              onGoNow={activeTab && activeTab.connectionStatus === 'connected' && remotePath ? handleSyncPath : undefined}
            />
          </div>

          {activeTab && activeTab.connectionStatus === 'connected' && remotePath && (
            <IconButton title="Go to the file pane's folder" onClick={handleSyncPath}>
              <FolderInput size={14} />
            </IconButton>
          )}

          {activeTab && activeTab.connectionStatus === 'connected' && (
            <>
              <IconButton
                title={activeTab.panes && activeTab.panes.length >= 4 ? 'Four consoles side by side is the most' : 'Split: another console beside this one'}
                disabled={!!activeTab.panes && activeTab.panes.length >= 4}
                onClick={handleAddNewSplit}
              >
                <Columns2 size={14} />
              </IconButton>
              {/* Layout Snap Selector (visible if splits count > 1) */}
              {activeTab.panes && activeTab.panes.length > 1 && (
                <>
                  <div className="relative">
                    <IconButton title="Arrange the consoles" pressed={showSnapSelector} onClick={() => setShowSnapSelector(!showSnapSelector)}>
                      <LayoutGrid size={14} />
                    </IconButton>

                    {showSnapSelector && (
                      <div
                        className="absolute top-9 right-0 z-50 bg-surface-1 border border-border rounded-lg shadow-xl p-3 w-64 motion-pop"
                        style={{ ['--menu-origin' as string]: 'top right' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="block text-[11.5px] font-semibold text-text-primary mb-2.5 text-left">Arrange the consoles</span>
                        
                        <div className="grid grid-cols-2 gap-3.5">
                          {activeTab.panes.length === 2 && (
                            <>
                              {/* 2-pane Columns */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-h');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Columns (1x2)
                                </span>
                              </div>

                              {/* 2-pane Rows */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-v');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Rows (2x1)
                                </span>
                              </div>
                            </>
                          )}

                          {activeTab.panes.length === 3 && (
                            <>
                              {/* 3-pane Columns */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-h');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Columns (1x3)
                                </span>
                              </div>

                              {/* 3-pane Rows */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-v');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Rows (3x1)
                                </span>
                              </div>

                              {/* Grid H */}
                              <div
                                onClick={() => {
                                  handleSetLayout('grid-h');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex flex-col gap-0.5">
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  </div>
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Grid Horizontal
                                </span>
                              </div>

                              {/* Grid V */}
                              <div
                                onClick={() => {
                                  handleSetLayout('grid-v');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  </div>
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Grid Vertical
                                </span>
                              </div>
                            </>
                          )}

                          {activeTab.panes.length === 4 && (
                            <>
                              {/* 4-pane Columns */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-h');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Columns (1x4)
                                </span>
                              </div>

                              {/* 4-pane Rows */}
                              <div
                                onClick={() => {
                                  handleSetLayout('split-v');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Rows (4x1)
                                </span>
                              </div>

                              {/* Quad Grid */}
                              <div
                                onClick={() => {
                                  handleSetLayout('grid-v');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="grid grid-cols-2 w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  Quad Grid (2x2)
                                </span>
                              </div>

                              {/* 3 Top / 1 Bottom */}
                              <div
                                onClick={() => {
                                  handleSetLayout('rows-3-1');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  </div>
                                  <div className="h-3 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  3 Top / 1 Bottom
                                </span>
                              </div>

                              {/* 1 Top / 3 Bottom */}
                              <div
                                onClick={() => {
                                  handleSetLayout('rows-1-3');
                                  setShowSnapSelector(false);
                                }}
                                className="flex flex-col gap-1.5 cursor-pointer group col-span-2 mx-auto w-28"
                              >
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-border group-hover:border-[#00b857] rounded bg-surface-0 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="h-3 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-text-muted/40 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  </div>
                                </div>
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-450 group-hover:text-[#00b857] text-center font-mono">
                                  1 Top / 3 Bottom
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          <IconButton title="Clear the screen" onClick={handleClear}>
            <Eraser size={14} />
          </IconButton>
          {activeTab && activeTab.connectionStatus === 'connected' && (
            <IconButton title="Save the session's output to a file" onClick={() => exportTerminalLog(activeTabId!)}>
              <Download size={14} />
            </IconButton>
          )}
          <div className="w-px h-4 bg-border mx-1" />
          <IconButton title="Connection details" pressed={showSettings} onClick={() => setShowSettings(!showSettings)}>
            <Sliders size={14} />
          </IconButton>
          <IconButton
            title={showMacroPanel ? 'Hide commands and history' : 'Show commands and history'}
            pressed={showMacroPanel}
            onClick={() => setShowMacroPanel(!showMacroPanel)}
          >
            <PanelRight size={14} />
          </IconButton>
        </div>
      </div>

      {/* Connection details of the session in front */}
      {showSettings && activeTab && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleApplySettings();
          }}
          data-exit="collapse-y"
          className="bg-surface-1 border-b border-border px-3 py-2.5 shrink-0 flex items-end gap-3 flex-wrap animate-slide-down select-none"
        >
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-text-secondary">Server</span>
              <input type="text" value={sshHost} onChange={(e) => setSshHost(e.target.value)} placeholder="example.com" className="w-44 h-7 px-2 bg-surface-0 border border-border rounded-md text-[12px] text-text-primary focus:outline-none focus:border-brand-500 font-mono" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-text-secondary">Port</span>
              <input type="text" inputMode="numeric" value={sshPort} onChange={(e) => setSshPort(e.target.value)} className="w-14 text-center h-7 px-2 bg-surface-0 border border-border rounded-md text-[12px] text-text-primary focus:outline-none focus:border-brand-500 font-mono" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-text-secondary">User</span>
              <input type="text" value={sshUser} onChange={(e) => setSshUser(e.target.value)} className="w-28 h-7 px-2 bg-surface-0 border border-border rounded-md text-[12px] text-text-primary focus:outline-none focus:border-brand-500 font-mono" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-text-secondary">Password</span>
              <input type="password" value={sshPass} onChange={(e) => setSshPass(e.target.value)} placeholder="Key or agent if empty" className="w-40 h-7 px-2 bg-surface-0 border border-border rounded-md text-[12px] text-text-primary focus:outline-none focus:border-brand-500 font-mono" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-text-secondary">Keep alive (seconds)</span>
              <input type="number" min={0} value={keepaliveInterval} onChange={(e) => setKeepaliveInterval(Math.max(0, parseInt(e.target.value) || 0))} className="w-20 text-center h-7 px-2 bg-surface-0 border border-border rounded-md text-[12px] text-text-primary focus:outline-none focus:border-brand-500 font-mono" />
            </label>
          <div className="flex items-center gap-2 ml-auto">
            {lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp' && (
              <button
                type="button"
                onClick={handleAutoFill}
                title="Fill in the server and login of the file pane"
                className="h-7 px-2.5 rounded-md text-[11.5px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer inline-flex items-center gap-1.5"
              >
                <Plug size={12} /> Use the file pane's login
              </button>
            )}
            <button
              type="submit"
              className="h-7 px-3 rounded-md text-[11.5px] font-semibold bg-brand-600 hover:bg-brand-500 text-white border-none cursor-pointer inline-flex items-center gap-1.5"
            >
              <RefreshCw size={12} /> Connect
            </button>
          </div>
        </form>
      )}

      {/* Terminal Workspace + Macros panel layout */}
      <div id="ssh-terminal-workspace-container" className="flex-1 flex w-full h-full min-h-0 relative">
        {/* Terminal screen: the theme's terminal colour, edge to edge for one console */}
        <div
          className={`flex-1 min-w-0 h-full relative ${activeTab?.panes && activeTab.panes.length > 1 ? 'p-1.5' : ''}`}
          style={{ background: terminalTheme(appTheme).background }}
        >
          {/* Not connected: what is going on, and the way to a shell. */}
          {activeTab && activeTab.connectionStatus !== 'connected' && (() => {
            const note = tabNotes[activeTab.id] ?? {};
            const connecting = activeTab.connectionStatus === 'connecting';
            const paneServer = lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp' ? lastConnectRequest : null;
            const target = activeTab.host ? `${activeTab.user || 'root'}@${activeTab.host}` : '';
            if (note.ended && !connecting) {
              return (
                <div role="status" className="absolute left-1/2 -translate-x-1/2 bottom-3 z-30 flex items-center gap-3 pl-3 pr-1.5 py-1.5 rounded-lg bg-surface-1 border border-border shadow-lg animate-fade-in">
                  <Unplug size={13} className="text-text-muted" />
                  <span className="text-[12px] text-text-primary">The session ended.</span>
                  <button type="button" onClick={handleApplySettings} className="h-7 px-3 rounded-md text-[12px] font-semibold bg-brand-600 hover:bg-brand-500 text-white border-none cursor-pointer">
                    Reconnect
                  </button>
                </div>
              );
            }
            return (
              <div role="status" className="absolute inset-0 z-30 flex items-center justify-center p-6 animate-fade-in" style={{ background: terminalTheme(appTheme).background }}>
                <div className="flex flex-col items-center gap-2.5 text-center max-w-md">
                  <div className="w-11 h-11 rounded-full flex items-center justify-center bg-brand-500/10 text-brand-500 mb-1">
                    {connecting ? <Loader2 size={20} className="animate-spin" /> : note.error ? <Unplug size={20} /> : <SquareTerminal size={20} />}
                  </div>
                  <p className="text-[13px] font-semibold text-text-primary">
                    {connecting
                      ? `Connecting to ${target}…`
                      : note.error
                        ? `Could not connect to ${target}`
                        : target
                          ? `Not connected to ${target}`
                          : 'A terminal on your server'}
                  </p>
                  <p className="text-[12px] text-text-muted break-words">
                    {note.error
                      ? note.error
                      : connecting
                        ? 'Signing in…'
                        : target
                          ? 'Connect to open a shell here.'
                          : paneServer
                            ? "Open a shell on the file pane's server, or enter another server's details."
                            : "Enter a server's details to open a shell on it."}
                  </p>
                  {!connecting && (
                    <div className="flex items-center gap-2 mt-1.5 flex-wrap justify-center">
                      {target && (
                        <button type="button" onClick={handleApplySettings} className="h-7 px-3 rounded-md text-[12px] font-semibold bg-brand-600 hover:bg-brand-500 text-white border-none cursor-pointer">
                          {note.error ? 'Try again' : 'Connect'}
                        </button>
                      )}
                      {paneServer && paneServer.host !== activeTab.host && (
                        <button type="button" onClick={connectToPaneServer} className={target ? 'h-7 px-3 rounded-md text-[12px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer' : 'h-7 px-3 rounded-md text-[12px] font-semibold bg-brand-600 hover:bg-brand-500 text-white border-none cursor-pointer'}>
                          Connect to {paneServer.host}
                        </button>
                      )}
                      <button type="button" onClick={() => setShowSettings(true)} className="h-7 px-3 rounded-md text-[12px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer">
                        Connection details
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
          {(() => {
            const activePanes = (activeTab && activeTab.panes) || (activeTabId ? [activeTabId] : []);
            const numPanes = activePanes.length;

            const renderPane = (paneId: string, _idx?: number) => {
              const isActivePane = activeTab && activeTab.activePaneId === paneId;
              const consoleIndex = activePanes.indexOf(paneId) + 1;
              const paneTitle = `Console ${consoleIndex}`;

              return (
                <div
                  key={paneId}
                  className={`w-full h-full min-w-0 min-h-0 relative overflow-hidden flex flex-col ${
                    numPanes === 1
                      ? ''
                      : `rounded-md border transition-[border-color,opacity,transform] duration-200 ${
                          draggingPaneId === paneId
                            ? 'opacity-40 border-border scale-[0.98]'
                            : dragOverPaneId === paneId
                              ? 'border-brand-500 border-dashed z-20'
                              : isActivePane
                                ? 'border-brand-500/70'
                                : 'border-border hover:border-text-muted/40'
                        }`
                  }`}
                  onClick={() => handlePaneFocus(paneId)}
                  onDragOver={(e) => {
                    e.preventDefault();
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    if (draggingPaneId && draggingPaneId !== paneId) {
                      setDragOverPaneId(paneId);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverPaneId === paneId) {
                      setDragOverPaneId(null);
                    }
                  }}
                  onDrop={(e) => {
                    setDraggingPaneId(null);
                    setDragOverPaneId(null);
                    handleTerminalDrop(paneId, e);
                  }}
                >
                  {/* With several consoles: a slim header to tell them apart and move them */}
                  {numPanes > 1 && (
                  <>
                  {/* Pane Header (Drag Handle + Title + Actions) */}
                  <div 
                    className="h-6 px-2 bg-surface-2 border-b border-border flex items-center justify-between select-none shrink-0"
                    onDragOver={(e) => e.preventDefault()}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {/* Drag handle icon */}
                      <div
                        draggable
                        onDragStart={(e) => {
                          setDraggingPaneId(paneId);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', paneId);
                          
                          // Create a custom styled green drag-ghost badge
                          const dragImage = document.createElement('div');
                          dragImage.className = 'fixed pointer-events-none bg-[#00b857] text-white px-3 py-1.5 rounded-lg text-xs font-mono font-bold flex items-center gap-1.5 shadow-2xl z-50 border border-emerald-450/40 uppercase tracking-wider scale-95';
                          dragImage.style.top = '-1000px';
                          dragImage.innerHTML = `
                            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 2px;"><path d="m15 9-3-3-3 3"/><path d="m9 15 3 3 3-3"/><path d="m15 9-3 3H3"/><path d="m9 15 3-3h12"/></svg>
                            <span>Move ${paneTitle}</span>
                          `;
                          document.body.appendChild(dragImage);
                          e.dataTransfer.setDragImage(dragImage, 15, 15);
                          // Clean up dynamically created element instantly after browser registers it
                          setTimeout(() => dragImage.remove(), 0);
                        }}
                        onDragEnd={() => {
                          setDraggingPaneId(null);
                          setDragOverPaneId(null);
                        }}
                        className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-text-secondary p-0.5 rounded hover:bg-surface-hover/50 transition-colors shrink-0"
                        title="Drag to rearrange pane"
                      >
                        <GripHorizontal size={12} />
                      </div>
                      
                      <span className={`text-[11px] font-medium truncate ${
                        isActivePane ? 'text-text-primary' : 'text-text-muted'
                      }`}>
                        {paneTitle}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      {/* Maximize / Restore button (show if there is more than 1 pane) */}
                      {numPanes > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleMaximizePane(paneId);
                          }}
                          className="p-1 hover:bg-surface-hover/60 text-slate-500 hover:text-text-primary rounded cursor-pointer transition-colors flex items-center justify-center border-none bg-transparent"
                          title={activeTab?.maximizedPaneId === paneId ? "Restore split layout" : "Maximize console"}
                        >
                          {activeTab?.maximizedPaneId === paneId ? (
                            <Minimize2 size={10} />
                          ) : (
                            <Maximize2 size={10} />
                          )}
                        </button>
                      )}

                      {/* Close button (if more than 1 pane) */}
                      {numPanes > 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleClosePane(paneId);
                          }}
                          className="p-1 hover:bg-red-950/40 text-slate-500 hover:text-red-450 rounded cursor-pointer transition-colors flex items-center justify-center border-none bg-transparent"
                          title="Close pane"
                        >
                          <X size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                  </>
                  )}
                  <div className="flex-1 min-h-0 relative">
                    <div
                      ref={(el) => bindTerminalEl(paneId, el)}
                      className="w-full h-full pl-2.5 pt-1.5"
                      style={{ background: terminalTheme(appTheme).background }}
                    />

                    {/* Move drop target indicator overlay */}
                    {dragOverPaneId === paneId && draggingPaneId !== paneId && (
                      <div className="absolute inset-0 bg-surface-0/90 z-40 flex flex-col items-center justify-center gap-2.5 border-2 border-dashed border-[#00b857] animate-fade-in backdrop-blur-[2px] select-none pointer-events-none">
                        <div className="p-3 bg-[#00b857]/10 rounded-full text-[#00b857] animate-pulse border border-[#00b857]/20 shadow-[0_0_15px_rgba(0,184,87,0.15)]">
                          <Move size={20} />
                        </div>
                        <span className="text-[11px] font-bold uppercase tracking-widest text-[#00b857] font-sans">
                          Move Console Here
                        </span>
                      </div>
                    )}

                    {/* Floating find bar overlay */}
                    {showSearch[paneId] && (
                      <div
                        className="absolute top-3 right-3 z-30 bg-surface-1/95 border border-border rounded-md p-1.5 shadow-2xl flex items-center gap-1.5 animate-scale-in select-none text-[11px] backdrop-blur-md"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          placeholder="Find..."
                          value={searchQuery[paneId] || ''}
                          onChange={(e) => handleSearchChange(paneId, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (e.shiftKey) {
                                handleSearchPrev(paneId);
                              } else {
                                handleSearchNext(paneId);
                              }
                            } else if (e.key === 'Escape') {
                              toggleSearch(paneId, false);
                            }
                          }}
                          autoFocus
                          className="bg-surface-0 border border-border text-text-primary px-2 py-1 rounded focus:outline-none focus:border-[#00b857] text-[11px] w-28 font-sans"
                        />
                        <button
                          onClick={() => handleSearchPrev(paneId)}
                          className="p-1 hover:bg-slate-850 text-slate-400 hover:text-white rounded border-none bg-transparent cursor-pointer font-bold"
                          title="Find Previous (Shift+Enter)"
                        >
                          ▲
                        </button>
                        <button
                          onClick={() => handleSearchNext(paneId)}
                          className="p-1 hover:bg-slate-850 text-slate-400 hover:text-white rounded border-none bg-transparent cursor-pointer font-bold"
                          title="Find Next (Enter)"
                        >
                          ▼
                        </button>
                        <button
                          onClick={() => toggleSearch(paneId, false)}
                          className="p-1 hover:bg-slate-850 text-slate-450 hover:text-red-400 rounded border-none bg-transparent cursor-pointer"
                          title="Close Find (Escape)"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            };

            if (!activeTabId) {
              return <div className="w-full h-full text-slate-400 flex items-center justify-center">No terminal active</div>;
            }

            // If a pane is currently maximized, bypass the splits grid and render it full screen!
            if (activeTab?.maximizedPaneId && activePanes.includes(activeTab.maximizedPaneId)) {
              return renderPane(activeTab.maximizedPaneId, activePanes.indexOf(activeTab.maximizedPaneId));
            }

            if (numPanes === 1) {
              return renderPane(activePanes[0], 0);
            }

            const layout = activeTab?.layout || 'single';

            if (numPanes === 2) {
              const defaultSize = layout === 'split-v' ? 300 : 50;
              return (
                <SplitPane
                  direction={layout === 'split-v' ? 'vertical' : 'horizontal'}
                  initialSize={activeTab?.splitSizes?.[0] ?? defaultSize}
                  onChange={(size) => handleSplitSizeChange(0, size)}
                >
                  {renderPane(activePanes[0], 0)}
                  {renderPane(activePanes[1], 1)}
                </SplitPane>
              );
            }

            if (numPanes === 3) {
              if (layout === 'split-h') {
                return (
                  <SplitPane
                    direction="horizontal"
                    initialSize={activeTab?.splitSizes?.[0] ?? 33}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 50}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      {renderPane(activePanes[2], 2)}
                    </SplitPane>
                  </SplitPane>
                );
              } else if (layout === 'split-v') {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 200}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="vertical"
                      initialSize={activeTab?.splitSizes?.[1] ?? 200}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      {renderPane(activePanes[2], 2)}
                    </SplitPane>
                  </SplitPane>
                );
              } else if (layout === 'grid-h') {
                return (
                  <SplitPane
                    direction="horizontal"
                    initialSize={activeTab?.splitSizes?.[0] ?? 50}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="vertical"
                      initialSize={activeTab?.splitSizes?.[1] ?? 250}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      {renderPane(activePanes[2], 2)}
                    </SplitPane>
                  </SplitPane>
                );
              } else {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 250}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 50}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      {renderPane(activePanes[2], 2)}
                    </SplitPane>
                  </SplitPane>
                );
              }
            }

            if (numPanes === 4) {
              if (layout === 'split-h') {
                return (
                  <SplitPane
                    direction="horizontal"
                    initialSize={activeTab?.splitSizes?.[0] ?? 25}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 33}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      <SplitPane
                        direction="horizontal"
                        initialSize={activeTab?.splitSizes?.[2] ?? 50}
                        onChange={(size) => handleSplitSizeChange(2, size)}
                      >
                        {renderPane(activePanes[2], 2)}
                        {renderPane(activePanes[3], 3)}
                      </SplitPane>
                    </SplitPane>
                  </SplitPane>
                );
              } else if (layout === 'split-v') {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 150}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="vertical"
                      initialSize={activeTab?.splitSizes?.[1] ?? 150}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      <SplitPane
                        direction="vertical"
                        initialSize={activeTab?.splitSizes?.[2] ?? 150}
                        onChange={(size) => handleSplitSizeChange(2, size)}
                      >
                        {renderPane(activePanes[2], 2)}
                        {renderPane(activePanes[3], 3)}
                      </SplitPane>
                    </SplitPane>
                  </SplitPane>
                );
              } else if (layout === 'grid-h') {
                return (
                  <SplitPane
                    direction="horizontal"
                    initialSize={activeTab?.splitSizes?.[0] ?? 50}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    <SplitPane
                      direction="vertical"
                      initialSize={activeTab?.splitSizes?.[1] ?? 250}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[0], 0)}
                      {renderPane(activePanes[1], 1)}
                    </SplitPane>
                    <SplitPane
                      direction="vertical"
                      initialSize={activeTab?.splitSizes?.[2] ?? 250}
                      onChange={(size) => handleSplitSizeChange(2, size)}
                    >
                      {renderPane(activePanes[2], 2)}
                      {renderPane(activePanes[3], 3)}
                    </SplitPane>
                  </SplitPane>
                );
              } else if (layout === 'rows-3-1') {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 250}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 33}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[0], 0)}
                      <SplitPane
                        direction="horizontal"
                        initialSize={activeTab?.splitSizes?.[2] ?? 50}
                        onChange={(size) => handleSplitSizeChange(2, size)}
                      >
                        {renderPane(activePanes[1], 1)}
                        {renderPane(activePanes[2], 2)}
                      </SplitPane>
                    </SplitPane>
                    {renderPane(activePanes[3], 3)}
                  </SplitPane>
                );
              } else if (layout === 'rows-1-3') {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 200}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    {renderPane(activePanes[0], 0)}
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 33}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[1], 1)}
                      <SplitPane
                        direction="horizontal"
                        initialSize={activeTab?.splitSizes?.[2] ?? 50}
                        onChange={(size) => handleSplitSizeChange(2, size)}
                      >
                        {renderPane(activePanes[2], 2)}
                        {renderPane(activePanes[3], 3)}
                      </SplitPane>
                    </SplitPane>
                  </SplitPane>
                );
              } else {
                return (
                  <SplitPane
                    direction="vertical"
                    initialSize={activeTab?.splitSizes?.[0] ?? 250}
                    onChange={(size) => handleSplitSizeChange(0, size)}
                  >
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[1] ?? 50}
                      onChange={(size) => handleSplitSizeChange(1, size)}
                    >
                      {renderPane(activePanes[0], 0)}
                      {renderPane(activePanes[1], 1)}
                    </SplitPane>
                    <SplitPane
                      direction="horizontal"
                      initialSize={activeTab?.splitSizes?.[2] ?? 50}
                      onChange={(size) => handleSplitSizeChange(2, size)}
                    >
                      {renderPane(activePanes[2], 2)}
                      {renderPane(activePanes[3], 3)}
                    </SplitPane>
                  </SplitPane>
                );
              }
            }
          })()}

          {/* Autocomplete suggestions overlay */}
          {showSuggestions && suggestions.length > 0 && (
            <div
              className="absolute z-50 bg-surface-1/95 border border-border rounded-md shadow-[0_0_30px_rgba(0,184,87,0.12)] p-0 py-1 max-h-48 overflow-y-auto w-80 backdrop-blur-md"
              style={{
                top: cursorPos.top,
                left: cursorPos.left,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {suggestions.map((item, idx) => (
                <div
                  key={item.value}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={`flex items-center justify-between px-3.5 py-1.5 rounded-none text-[11px] cursor-pointer select-none transition-all border-l-[3px] font-sans ${
                    idx === activeIndex
                      ? 'bg-surface-hover border-[#00b857] text-text-primary shadow-inner'
                      : 'border-transparent text-text-secondary hover:bg-surface-0 hover:text-text-primary'
                  }`}
                  onClick={() => {
                    setActiveIndex(idx);
                    setTimeout(() => {
                      acceptSuggestionRef.current();
                    }, 0);
                  }}
                >
                  <div className="flex items-center gap-2 truncate">
                    {item.type === 'command' && <TermIcon size={11} className={`${idx === activeIndex ? 'text-text-primary' : 'text-slate-400'} shrink-0`} />}
                    {item.type === 'folder' && <FolderIcon size={11} className={`${idx === activeIndex ? 'text-text-primary' : 'text-slate-400'} shrink-0`} />}
                    {item.type === 'file' && <FileIcon size={11} className={`${idx === activeIndex ? 'text-text-primary' : 'text-slate-400'} shrink-0`} />}
                    <span className={`font-mono truncate ${
                      idx === activeIndex ? 'text-text-primary font-semibold' : 'text-text-primary'
                    }`}>
                      {renderHighlightedValue(item.value, getQueryWord())}
                    </span>
                  </div>
                  {item.desc && (
                    <span className={`text-[11px] truncate max-w-[150px] font-sans font-medium ${
                      idx === activeIndex ? 'text-slate-400' : 'text-slate-500'
                    }`}>
                      {item.desc}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Drag to resize the side panel */}
        {showMacroPanel && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the commands panel"
            className="w-[3px] h-full cursor-col-resize bg-border/60 hover:bg-brand-500/50 active:bg-brand-500/70 shrink-0"
            onMouseDown={handleResizeMouseDown}
          />
        )}

        {/* Commands and history, to run in the session in front */}
        {showMacroPanel && (
          <div style={{ width: sidebarWidth }} className="bg-surface-1 flex flex-col h-full shrink-0 select-none">
            <div className="flex items-center gap-1.5 px-2 h-10 border-b border-border shrink-0">
              <div role="tablist" aria-label="Commands panel" className="flex items-center gap-0.5 p-0.5 rounded-md bg-surface-2 border border-border flex-1">
                {(['macros', 'history'] as const).map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={sidebarTab === id}
                    onClick={() => setSidebarTab(id)}
                    className={`flex-1 h-6 rounded text-[11.5px] font-medium border-none cursor-pointer ${
                      sidebarTab === id ? 'bg-surface-1 text-text-primary shadow-sm' : 'bg-transparent text-text-muted hover:text-text-primary'
                    }`}
                  >
                    {id === 'macros' ? 'Commands' : 'History'}
                  </button>
                ))}
              </div>
              {sidebarTab === 'macros' ? (
                <IconButton title="New command (a workflow you can run here)" onClick={() => newTerminalWorkflow()}>
                  <Plus size={14} />
                </IconButton>
              ) : (
                <IconButton
                  title="Clear the history"
                  onClick={() => {
                    setCommandHistory([]);
                    localStorage.removeItem('filepilot_ssh_history');
                  }}
                >
                  <Trash2 size={13} />
                </IconButton>
              )}
            </div>

            {sidebarTab === 'macros' ? (
              <div className="flex-1 overflow-y-auto py-1 scrollbar-thin">
                {Array.from(new Set(macros.map((m) => m.category || 'Custom'))).map((cat) => {
                  const list = macros.filter((m) => (m.category || 'Custom') === cat);
                  if (list.length === 0) return null;
                  return (
                    <div key={cat} className="mb-1.5">
                      <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold text-text-muted">{cat}</div>
                      {list.map((m, idx) => (
                        <button
                          key={m.id ?? `${cat}-${idx}`}
                          type="button"
                          onClick={() => setConfirmCommand(m.command)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setMacroContextMenu({ x: e.clientX, y: e.clientY, macro: m });
                          }}
                          title={`Run: ${m.command}\nRight-click to edit or delete`}
                          className="group w-full text-left px-3 py-1.5 flex items-center gap-2 border-none bg-transparent hover:bg-surface-hover cursor-pointer"
                        >
                          <span className="flex-1 min-w-0">
                            <span className="block text-[12px] text-text-primary truncate">{m.label}</span>
                            <span className="block text-[10.5px] font-mono text-text-muted truncate">{m.command}</span>
                          </span>
                          <Play size={11} className="shrink-0 text-brand-500 opacity-0 group-hover:opacity-100" />
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto py-1 scrollbar-thin">
                {pinnedCommands.length > 0 && (
                  <div className="mb-1.5">
                    <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold text-text-muted flex items-center gap-1">
                      <Pin size={10} /> Pinned
                    </div>
                    {pinnedCommands.map((cmd, idx) => (
                      <div key={`pinned-${idx}`} className="group flex items-center gap-1 pl-3 pr-1.5 hover:bg-surface-hover">
                        <button
                          type="button"
                          onClick={() => setConfirmCommand(cmd)}
                          title={`Run: ${cmd}`}
                          className="flex-1 min-w-0 text-left py-1.5 border-none bg-transparent cursor-pointer text-[11.5px] font-mono text-text-primary truncate"
                        >
                          {cmd}
                        </button>
                        <IconButton title="Unpin" onClick={() => togglePinCommand(cmd)}>
                          <PinOff size={12} />
                        </IconButton>
                      </div>
                    ))}
                  </div>
                )}
                <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold text-text-muted">Recent</div>
                {commandHistory.length === 0 ? (
                  <p className="px-3 py-6 text-center text-[11.5px] text-text-muted">Commands you type appear here.</p>
                ) : (
                  commandHistory.map((item, idx) => {
                    const isPinned = pinnedCommands.includes(item.command);
                    return (
                      <div key={idx} className="group flex items-center gap-1 pl-3 pr-1.5 hover:bg-surface-hover">
                        <button
                          type="button"
                          onClick={() => setConfirmCommand(item.command)}
                          title={`Run: ${item.command}`}
                          className="flex-1 min-w-0 text-left py-1.5 border-none bg-transparent cursor-pointer text-[11.5px] font-mono text-text-primary truncate"
                        >
                          {item.command}
                        </button>
                        <span className="text-[10.5px] text-text-muted tabular-nums shrink-0 group-hover:hidden">
                          {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        <span className={isPinned ? '' : 'hidden group-hover:inline-flex'}>
                          <IconButton title={isPinned ? 'Unpin' : 'Pin'} pressed={isPinned} onClick={() => togglePinCommand(item.command)}>
                            {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
                          </IconButton>
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Custom Context Menu for Sidebar Macros */}
      {macroContextMenu && (
        <div 
          className="fixed z-50 bg-surface-1 border border-border rounded-md shadow-[0_4px_25px_rgba(0,0,0,0.5)] py-1 w-32 font-sans select-none text-[11px]"
          style={{ top: macroContextMenu.y, left: macroContextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              setConfirmCommand(macroContextMenu.macro.command);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-text-primary border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <Play size={10} /> Run Macro
          </button>
          <button
            onClick={() => {
              if (isWorkflowSnippet(macroContextMenu.macro)) openSnippetWorkflow(macroContextMenu.macro.id!);
              else useFileSystemStore.getState().addSshMacroEditorTab(macroContextMenu.macro.id || '', macroContextMenu.macro.label);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-text-primary border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <FileCode size={10} /> Edit Macro
          </button>
          <button
            onClick={() => {
              handleDuplicateMacro(macroContextMenu.macro);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-text-primary border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <Plus size={10} /> Duplicate
          </button>
          <div className="border-t border-border/80 my-1" />
          <button
            onClick={() => {
              handleDeleteMacroById(macroContextMenu.macro.id);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-red-950/30 hover:text-red-400 text-slate-400 border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <Trash2 size={10} /> Delete
          </button>
        </div>
      )}

      {/* Run a command from the panel: shown first, with a warning when it deletes */}
      {confirmCommand && (() => {
        const destructive = /(rm\s|rmdir\s|delete\s|remove\s|truncate\s|drop\s|wipe\s|dd\s|mkfs)/i.test(confirmCommand);
        const where = activeTab?.host ? `${activeTab.user || 'root'}@${activeTab.host}` : 'the server';
        return (
          <div role="dialog" aria-modal="true" aria-labelledby="ssh-run-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setConfirmCommand(null)} />
            <div className="relative bg-surface-1 border border-border rounded-xl max-w-md w-full p-4 shadow-2xl">
              <h4 id="ssh-run-title" className="text-[13px] font-semibold text-text-primary mb-1">Run this command?</h4>
              <p className="text-[12px] text-text-muted mb-3">In the terminal of {where}.</p>
              <pre className="bg-surface-0 border border-border rounded-md px-3 py-2 mb-3 max-h-32 overflow-y-auto font-mono text-[12px] text-text-primary whitespace-pre-wrap break-all scrollbar-thin">{confirmCommand}</pre>
              {destructive && (
                <p className="mb-3 px-3 py-2 rounded-md bg-accent-red/10 border border-accent-red/30 text-[12px] text-accent-red">
                  It deletes or overwrites things: check what it acts on first.
                </p>
              )}
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setConfirmCommand(null)}
                  className="h-8 px-3 rounded-md text-[12px] font-medium bg-transparent border border-border text-text-primary hover:bg-surface-hover cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  autoFocus={!destructive}
                  onClick={() => {
                    runMacro(confirmCommand);
                    setConfirmCommand(null);
                  }}
                  className={`h-8 px-3.5 rounded-md text-[12px] font-semibold text-white border-none cursor-pointer ${
                    destructive ? 'bg-accent-red hover:opacity-90' : 'bg-brand-600 hover:bg-brand-500'
                  }`}
                >
                  Run
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
