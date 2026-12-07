import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { SearchAddon } from 'xterm-addon-search';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { invoke } from '@tauri-apps/api/core';
import { 
  Globe, 
  Key, 
  RefreshCw, 
  Sliders, 
  Trash2, 
  Plug, 
  Plus,
  X,
  Play,
  Monitor,
  Terminal as TermIcon,
  Folder as FolderIcon,
  File as FileIcon,
  Zap,
  Download,
  FileCode,
  Pin,
  PinOff,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Move,
  LayoutGrid
} from 'lucide-react';

import { SplitPane } from './SplitPane';
import 'xterm/css/xterm.css';

/**
 * The command typed after a shell prompt ("user@host:~$ ls", "root# ls"),
 * or null when the line has no prompt. Only the first $ or # ends the
 * prompt: the command itself may contain them ("echo $HOME").
 */
const commandAfterPrompt = (line: string): string | null => {
  const m = line.match(/^[^$#]*[$#] ?(.*)$/);
  return m ? m[1] : null;
};

// Pinned commands are stored lightly obfuscated (a fixed-key XOR, so they are
// not readable at a glance in localStorage). This is not encryption.
const OBFUSCATION_KEY = 'filepilot_ssh_history_secret';

const encryptText = (text: string, key: string = OBFUSCATION_KEY) => {
  // XOR the UTF-8 bytes: btoa() only accepts Latin-1, so XOR-ing UTF-16
  // characters threw for any non-Latin-1 command (Cyrillic, CJK, emoji…).
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ^ (key.charCodeAt(i % key.length) & 0xff));
  }
  return 'v2:' + btoa(binary);
};

const decryptText = (encrypted: string, key: string = OBFUSCATION_KEY) => {
  if (encrypted.startsWith('v2:')) {
    try {
      const binary = atob(encrypted.slice(3));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i) ^ (key.charCodeAt(i % key.length) & 0xff);
      }
      return new TextDecoder().decode(bytes);
    } catch {
      return '';
    }
  }
  // Older format (character-wise XOR).
  try {
    const decoded = atob(encrypted);
    let result = '';
    for (let i = 0; i < decoded.length; i++) {
      const charCode = decoded.charCodeAt(i) ^ key.charCodeAt(i % key.length);
      result += String.fromCharCode(charCode);
    }
    return result;
  } catch {
    return '';
  }
};

import 'xterm/css/xterm.css';

interface TerminalTab {
  id: string;
  name: string;
  host: string;
  port: string;
  user: string;
  pass: string;
  connectionStatus: 'connected' | 'disconnected' | 'connecting';
  currentDir: string;
  homeDir?: string;
  sftpHomeDir?: string;
  layout?: 'single' | 'split-h' | 'split-v' | 'grid' | 'grid-h' | 'grid-v' | 'rows-3-1' | 'rows-1-3';
  activePane?: 'primary' | 'secondary';
  panes?: string[];
  activePaneId?: string;
  splitSizes?: number[];
  maximizedPaneId?: string;
}

interface MacroSnippet {
  id?: string;
  label: string;
  command: string;
  category: string;
}

interface HistoryItem {
  command: string;
  timestamp: number;
}

const DEFAULT_MACROS: MacroSnippet[] = [
  { id: 'sys-res', label: 'System Resource Monitor', command: 'top', category: 'Monitor' },
  { id: 'disk-use', label: 'Disk Space Usage', command: 'df -h', category: 'Monitor' },
  { id: 'net-port', label: 'Network Port Status', command: 'ss -tulpn', category: 'Network' },
  { id: 'act-web', label: 'Active Web Connections', command: 'netstat -anp | grep :80', category: 'Network' },
  { id: 'upd-pkg', label: 'Update Package List', command: 'sudo apt update', category: 'Admin' },
  { id: 'os-info', label: 'Show OS Release Info', command: 'cat /etc/os-release', category: 'Admin' },
  { id: 'mem-use', label: 'Check Memory Usage', command: 'free -h', category: 'Monitor' },
  { id: 'lst-svc', label: 'Show Listening Services', command: 'sudo lsof -i -P -n | grep LISTEN', category: 'Network' },
];

interface CommandSuggestion {
  value: string;
  type: 'command' | 'folder' | 'file';
  desc?: string;
}

const COMMANDS_LIST: CommandSuggestion[] = [
  { value: 'cd', type: 'command', desc: 'Change working directory' },
  { value: 'ls', type: 'command', desc: 'List directory contents' },
  { value: 'll', type: 'command', desc: 'List files in detailed format (alias)' },
  { value: 'la', type: 'command', desc: 'List all files including hidden (alias)' },
  { value: 'l', type: 'command', desc: 'List files in compact format (alias)' },
  { value: 'pwd', type: 'command', desc: 'Print absolute path of working directory' },
  { value: 'mkdir', type: 'command', desc: 'Create new directory' },
  { value: 'rmdir', type: 'command', desc: 'Remove empty directory' },
  { value: 'rm', type: 'command', desc: 'Remove files or directories' },
  { value: 'mv', type: 'command', desc: 'Move or rename files/directories' },
  { value: 'cp', type: 'command', desc: 'Copy files or directories' },
  { value: 'touch', type: 'command', desc: 'Create empty file or update timestamp' },
  { value: 'cat', type: 'command', desc: 'Concatenate and display file content' },
  { value: 'less', type: 'command', desc: 'View file content with pagination' },
  { value: 'more', type: 'command', desc: 'View file content page-by-page' },
  { value: 'head', type: 'command', desc: 'Output the first part of files' },
  { value: 'tail', type: 'command', desc: 'Output the last part of files' },
  { value: 'nano', type: 'command', desc: 'Sleek built-in terminal text editor' },
  { value: 'vim', type: 'command', desc: 'Advanced terminal text editor' },
  { value: 'vi', type: 'command', desc: 'Standard terminal text editor' },
  { value: 'grep', type: 'command', desc: 'Search text patterns using regex' },
  { value: 'find', type: 'command', desc: 'Search files in directory tree' },
  { value: 'locate', type: 'command', desc: 'Find files by name quickly via DB' },
  { value: 'chmod', type: 'command', desc: 'Change file mode/permissions' },
  { value: 'chown', type: 'command', desc: 'Change file owner and group' },
  { value: 'df', type: 'command', desc: 'Display disk space usage' },
  { value: 'du', type: 'command', desc: 'Estimate file space usage' },
  { value: 'free', type: 'command', desc: 'Display free and used memory' },
  { value: 'top', type: 'command', desc: 'Display system tasks and processes' },
  { value: 'htop', type: 'command', desc: 'Interactive process viewer' },
  { value: 'ps', type: 'command', desc: 'Report snapshot of current processes' },
  { value: 'kill', type: 'command', desc: 'Send signal to terminate process' },
  { value: 'killall', type: 'command', desc: 'Kill processes by name' },
  { value: 'systemctl', type: 'command', desc: 'Control systemd system and service manager' },
  { value: 'service', type: 'command', desc: 'Run a System V init script' },
  { value: 'journalctl', type: 'command', desc: 'Query systemd journal logs' },
  { value: 'tar', type: 'command', desc: 'Archive utility (create/extract .tar)' },
  { value: 'zip', type: 'command', desc: 'Package and compress files (.zip)' },
  { value: 'unzip', type: 'command', desc: 'Extract compressed files from .zip' },
  { value: 'gzip', type: 'command', desc: 'Compress files using Lempel-Ziv coding' },
  { value: 'gunzip', type: 'command', desc: 'Decompress files (.gz)' },
  { value: 'ping', type: 'command', desc: 'Send ICMP ECHO_REQUEST packets' },
  { value: 'curl', type: 'command', desc: 'Transfer data from or to a server' },
  { value: 'wget', type: 'command', desc: 'Non-interactive network downloader' },
  { value: 'ssh', type: 'command', desc: 'Secure shell client remote login' },
  { value: 'scp', type: 'command', desc: 'Secure copy files between hosts' },
  { value: 'rsync', type: 'command', desc: 'Fast, versatile remote file copy utility' },
  { value: 'git', type: 'command', desc: 'Distributed version control system' },
  { value: 'docker', type: 'command', desc: 'Manage containers and images' },
  { value: 'npm', type: 'command', desc: 'Node package manager' },
  { value: 'node', type: 'command', desc: 'JavaScript runtime environment' },
  { value: 'python', type: 'command', desc: 'Python programming language' },
  { value: 'pip', type: 'command', desc: 'Python package installer' },
  { value: 'php', type: 'command', desc: 'PHP hypertext preprocessor language' },
  { value: 'composer', type: 'command', desc: 'PHP dependency manager' },
  { value: 'clear', type: 'command', desc: 'Clear the terminal screen' },
  { value: 'exit', type: 'command', desc: 'Close terminal session' },
  { value: 'history', type: 'command', desc: 'Show shell command history' },
  { value: 'uptime', type: 'command', desc: 'Show system run time and load averages' },
  { value: 'whoami', type: 'command', desc: 'Print active username' },
  { value: 'uname', type: 'command', desc: 'Print system information' },
  { value: 'sudo', type: 'command', desc: 'Execute command as superuser' },
  { value: 'apt', type: 'command', desc: 'Advanced package tool (Debian/Ubuntu)' },
  { value: 'yum', type: 'command', desc: 'Yellowdog Updater Modified (CentOS/RHEL)' },
];

const renderHighlightedValue = (value: string, query: string) => {
  if (!query) return <span>{value}</span>;
  const idx = value.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return <span>{value}</span>;
  
  const prefix = value.slice(0, idx);
  const match = value.slice(idx, idx + query.length);
  const suffix = value.slice(idx + query.length);
  
  return (
    <span>
      {prefix}
      <mark className="bg-[#00b857]/30 text-[#00b857] font-semibold rounded-sm px-0.5">{match}</mark>
      {suffix}
    </span>
  );
};

const getHomePrefix = (username: string, homeDir?: string) => {
  if (homeDir) return homeDir;
  const user = username || 'root';
  return user === 'root' ? '/root' : `/home/${user}`;
};

const translateSshToSftp = (
  sshPath: string,
  username: string,
  homeDir: string | undefined,
  sftpHomeDir: string | undefined
) => {
  const sshHome = homeDir || getHomePrefix(username);
  const sftpHome = sftpHomeDir || sshHome;

  if (sshPath.startsWith(sshHome)) {
    let relative = sshPath.slice(sshHome.length).trim();
    if (!relative.startsWith('/')) {
      relative = '/' + relative;
    }
    const target = `${sftpHome}/${relative}`;
    return target.replace(/\/+/g, '/').replace(/(?!^\/)\/$/, '') || '/';
  }
  return sshPath;
};

const translateSftpToSsh = (
  sftpPath: string,
  username: string,
  homeDir: string | undefined,
  sftpHomeDir: string | undefined
) => {
  const sshHome = homeDir || getHomePrefix(username);
  const sftpHome = sftpHomeDir || sshHome;

  if (sftpPath.startsWith(sftpHome)) {
    let relative = sftpPath.slice(sftpHome.length).trim();
    if (!relative.startsWith('/')) {
      relative = '/' + relative;
    }
    const target = `${sshHome}/${relative}`;
    return target.replace(/\/+/g, '/').replace(/(?!^\/)\/$/, '') || '/';
  }
  return sftpPath;
};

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

  // Macro panel state
  const [showMacroPanel, setShowMacroPanel] = useState(true);
  const [autoFollow, setAutoFollow] = useState(true);
  const [syncSftpToSsh, setSyncSftpToSsh] = useState(true);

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
      localStorage.setItem('filepilot_ssh_pinned', JSON.stringify(encrypted));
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

      setTabs((prev) => {
        const exists = prev.some(
          (t) =>
            t.host === lastConnectRequest.host &&
            t.user === (lastConnectRequest.username || 'root')
        );
        if (exists) {
          const tab = prev.find(
            (t) =>
              t.host === lastConnectRequest.host &&
              t.user === (lastConnectRequest.username || 'root')
          );
          if (tab) {
            setActiveTabId(tab.id);
          }
          return prev;
        }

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
        setActiveTabId(tabId);
        setShowSettings(false);
        return [...prev, newTab];
      });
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

  const handleApplySettings = () => {
    if (!activeTabId) return;
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabId
          ? {
              ...t,
              host: sshHost,
              port: sshPort,
              user: sshUser,
              pass: sshPass,
              name: sshHost ? `${sshUser}@${sshHost}` : 'New Session',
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

  const handleSyncPath = () => {
    const currentRemotePath = useFileSystemStore.getState().remotePath;
    if (!activeTabId || !currentRemotePath) return;
    const tab = tabs.find(t => t.id === activeTabId);
    if (!tab) return;

    const sshTarget = translateSftpToSsh(currentRemotePath || '/', tab.user, tab.homeDir, tab.sftpHomeDir);
    updateTabDirectory(activeTabId, sshTarget);
    lastSyncPathRef.current = currentRemotePath;

    // Send cd command to terminal to force it to align
    const cdCmd = `cd "${sshTarget}"\n`;
    const bytes = Array.from(new TextEncoder().encode(cdCmd));
    invoke('write_ssh_input', { tabId: activeTabId, data: bytes }).catch(() => {});
    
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

  // Reload macros list from localStorage whenever sidebar tab is displayed or macros are updated
  useEffect(() => {
    const saved = localStorage.getItem('filepilot_ssh_macros');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const migrated = parsed.map((m: any) => {
          if (!m.id) {
            return { ...m, id: crypto.randomUUID() };
          }
          return m;
        });
        setMacros(migrated);
      } catch {
        setMacros(DEFAULT_MACROS);
      }
    } else {
      setMacros(DEFAULT_MACROS);
      localStorage.setItem('filepilot_ssh_macros', JSON.stringify(DEFAULT_MACROS));
    }
  }, [sidebarTab, activeTabId]);

  const handleDuplicateMacro = (macro: MacroSnippet) => {
    const newItem: MacroSnippet = {
      id: crypto.randomUUID(),
      label: `${macro.label} - Copy`,
      command: macro.command,
      category: macro.category,
    };
    const updated = [...macros, newItem];
    setMacros(updated);
    localStorage.setItem('filepilot_ssh_macros', JSON.stringify(updated));
  };

  const handleDeleteMacroById = (id?: string) => {
    if (!id) return;
    const updated = macros.filter((m) => m.id !== id);
    setMacros(updated);
    localStorage.setItem('filepilot_ssh_macros', JSON.stringify(updated));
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

      if (autoFollow && activeConnection) {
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

      // Send cd command to the terminal
      const cdCmd = `cd "${sshTarget}"\n`;
      const bytes = Array.from(new TextEncoder().encode(cdCmd));
      invoke('write_ssh_input', { tabId: activeTabId, data: bytes }).catch(() => {});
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
      let path = draggedItem.entry.path;
      if (path.includes(' ')) {
        path = `"${path}"`;
      }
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
      theme: {
        background: '#050b14',
        foreground: '#e2e8f0',
        cursor: '#00b857',
        black: '#0f172a',
        red: '#f87171',
        green: '#00b857',
        yellow: '#facc15',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#2dd4bf',
        white: '#cbd5e1',
      },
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
    term.writeln('\x1b[90mConnecting to host and initiating PTY shell stream...\x1b[0m');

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
      options: sameServer ? lastConnectRequest?.options || undefined : undefined,
      profile_id: sameServer ? useConnectionStore.getState().activeProfileId || undefined : undefined,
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
        term.writeln('\r\n\x1b[1;36mFilePilot Stateful PTY Console Established\x1b[0m');
        term.writeln('\x1b[90mConnected. Double-click tab header to rename. Type "exit" to close.\x1b[0m\r\n');

        // Auto-align directory on connection and force shell profile and color aliases
        setTimeout(() => {
          const currentRemotePath = useFileSystemStore.getState().remotePath;
          const tabSftpHome = currentRemotePath || '/';
          setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, sftpHomeDir: tabSftpHome } : t));

          if (currentRemotePath) {
            const sshTarget = translateSftpToSsh(tabSftpHome, tab.user, tab.homeDir, tabSftpHome);
            updateTabDirectory(tab.id, sshTarget);
            lastSyncPathRef.current = currentRemotePath;
            const initCmd = `export TERM=xterm-256color; [ -f /etc/profile ] && . /etc/profile; [ -f ~/.bashrc ] && . ~/.bashrc; alias ls='ls --color=auto' 2>/dev/null; alias grep='grep --color=auto' 2>/dev/null; export LS_COLORS="di=1;32"; echo "===FP_HOME:\$HOME==="; cd "${sshTarget}"; clear\n`;
            const initBytes = Array.from(new TextEncoder().encode(initCmd));
            invoke('write_ssh_input', { tabId: paneId, data: initBytes }).catch(() => {});
          } else {
            const initCmd = `export TERM=xterm-256color; [ -f /etc/profile ] && . /etc/profile; [ -f ~/.bashrc ] && . ~/.bashrc; alias ls='ls --color=auto' 2>/dev/null; alias grep='grep --color=auto' 2>/dev/null; export LS_COLORS="di=1;32"; echo "===FP_HOME:\$HOME==="; clear\n`;
            const initBytes = Array.from(new TextEncoder().encode(initCmd));
            invoke('write_ssh_input', { tabId: paneId, data: initBytes }).catch(() => {});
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
            term.writeln('\r\n\x1b[31mSSH Connection closed.\x1b[0m');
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
        term.writeln(`\r\n\x1b[31mSSH PTY Connection failed: ${err.toString()}\x1b[0m`);
      });
  };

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
          if (text) {
            const bytes = Array.from(new TextEncoder().encode(text));
            invoke('write_ssh_input', { tabId: targetPaneId, data: bytes }).catch(() => {});
          }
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
    <div className="w-full h-full bg-[#050b14] overflow-hidden flex flex-col relative text-[11px] text-text-primary select-none">
      
      {/* Tabs Header bar */}
      <div className="flex items-center justify-between px-3 bg-[#001721] border-b border-slate-800/80 shrink-0 select-none">
        
        {/* Tab row */}
        <div className="flex items-center gap-1.5 overflow-x-auto py-1.5 scrollbar-thin">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isEditing = editingTabId === tab.id;
            
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={() => {
                  setEditingTabId(tab.id);
                  setEditTabValue(tab.name);
                }}
                className={`group relative flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-all duration-150 cursor-pointer ${
                  isActive
                    ? 'bg-[#001e2b] border-[#00b857]/45 text-[#00b857]'
                    : 'bg-[#00121a]/60 border-slate-900 text-slate-400 hover:text-slate-200 hover:bg-[#001721]'
                }`}
              >
                {/* Status dot */}
                <span className={`h-1.5 w-1.5 rounded-full ${
                  tab.connectionStatus === 'connected'
                    ? 'bg-emerald-400 animate-pulse'
                    : tab.connectionStatus === 'connecting'
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-red-400'
                }`} />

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
                    className="bg-[#001721] border border-[#00b857] text-slate-200 px-1 py-0.5 rounded text-[11px] w-20 focus:outline-none"
                  />
                ) : (
                  <span className="font-semibold max-w-[110px] truncate text-[11px]">{tab.name}</span>
                )}

                {/* Close tab */}
                <button aria-label="Close"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(tab.id);
                  }}
                  className="p-0.5 rounded hover:bg-slate-800 text-slate-500 hover:text-white border-none bg-transparent cursor-pointer ml-1 opacity-60 group-hover:opacity-100 transition-opacity"
                >
                  <X size={10} />
                </button>
              </div>
            );
          })}

          <button
            onClick={handleAddTab}
            className="p-1.5 rounded-lg border border-dashed border-slate-700 hover:border-slate-500 text-slate-400 hover:text-white transition-all bg-transparent cursor-pointer flex items-center justify-center"
            title="Open new SSH session tab"
          >
            <Plus size={12} />
          </button>
        </div>

        {/* Console Controls */}
        <div className="flex items-center gap-2.5">
          {/* Sync Terminal -> Panel (Auto-Follow) */}
          <label className="flex items-center gap-1.5 cursor-pointer select-none" title="Sync directory from SSH terminal to SFTP browser">
            <input
              type="checkbox"
              checked={autoFollow}
              onChange={(e) => setAutoFollow(e.target.checked)}
              className="rounded border-slate-800 text-[#00b857] focus:ring-[#00b857]/30 bg-[#00121a] h-3.5 w-3.5 cursor-pointer"
            />
            <span className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wide">Sync to Panel</span>
          </label>

          {/* Sync SFTP -> Terminal */}
          <label className="flex items-center gap-1.5 mr-2 cursor-pointer select-none" title="Sync directory from SFTP browser to SSH terminal">
            <input
              type="checkbox"
              checked={syncSftpToSsh}
              onChange={(e) => setSyncSftpToSsh(e.target.checked)}
              className="rounded border-slate-800 text-[#00b857] focus:ring-[#00b857]/30 bg-[#00121a] h-3.5 w-3.5 cursor-pointer"
            />
            <span className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wide">Sync to SSH</span>
          </label>

          {activeTab && activeTab.connectionStatus === 'connected' && remotePath && (
            <button
              onClick={handleSyncPath}
              className="px-2 py-1 bg-[#00b857]/15 hover:bg-[#00b857]/25 text-[#00b857] hover:text-white border border-[#00b857]/30 transition-all font-bold text-[11px] uppercase rounded-lg cursor-pointer flex items-center gap-1"
              title="Force sync terminal directory to match the active SFTP browser directory"
            >
              <RefreshCw size={9} />
              <span>Sync Path</span>
            </button>
          )}

          {lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp' && (
            <button
              onClick={handleAutoFill}
              className="px-2 py-1 bg-[#00b857]/15 hover:bg-[#00b857]/25 text-[#00b857] hover:text-white border border-[#00b857]/30 transition-all font-bold text-[11px] uppercase rounded-lg cursor-pointer flex items-center gap-1"
              title="Sync connection settings from active SFTP session"
            >
              <Plug size={9} />
              <span>Sync SFTP</span>
            </button>
          )}

          <button
            onClick={() => setShowSettings(!showSettings)}
            className={`p-1.5 rounded-lg border transition-all cursor-pointer flex items-center bg-transparent ${
              showSettings 
                ? 'border-[#00b857] text-[#00b857] hover:bg-[#00b857]/10' 
                : 'border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white'
            }`}
            title="Configure connection"
          >
            <Sliders size={11} />
          </button>

          {activeTab && activeTab.connectionStatus === 'connected' && (
            <button
              onClick={() => exportTerminalLog(activeTabId!)}
              className="p-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white transition-all bg-transparent cursor-pointer flex items-center"
              title="Download terminal scrollback log"
            >
              <Download size={11} />
            </button>
          )}

          <button
            onClick={() => setShowMacroPanel(!showMacroPanel)}
            className={`p-1.5 rounded-lg border transition-all cursor-pointer flex items-center bg-transparent ${
              showMacroPanel 
                ? 'border-[#00b857] text-[#00b857] hover:bg-[#00b857]/10' 
                : 'border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white'
            }`}
            title="Toggle Quick commands bar"
          >
            <Monitor size={11} />
          </button>

          <div className="h-3 w-px bg-slate-800" />

          <button
            onClick={handleClear}
            className="p-1.5 rounded-lg border border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white transition-all bg-transparent cursor-pointer flex items-center"
            title="Clear console log buffer"
          >
            <Trash2 size={11} />
          </button>

          {activeTab && activeTab.connectionStatus === 'connected' && (
            <>
              {/* Add Split Panel Button */}
              <button
                onClick={handleAddNewSplit}
                disabled={activeTab.panes && activeTab.panes.length >= 4}
                className="p-1.5 rounded-lg border border-slate-800 hover:border-slate-750 hover:bg-slate-800/25 text-slate-400 hover:text-white transition-all bg-transparent disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1 shrink-0"
                title="Add new split console panel (Up to 4)"
              >
                <Plus size={11} />
                <span className="text-[11px] font-bold uppercase tracking-wider font-mono">Add Console</span>
              </button>

              {/* Layout Snap Selector (visible if splits count > 1) */}
              {activeTab.panes && activeTab.panes.length > 1 && (
                <>
                  <div className="h-3 w-px bg-slate-800 mx-1" />
                  
                  <div className="relative">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowSnapSelector(!showSnapSelector);
                      }}
                      className={`p-1.5 rounded-lg border transition-all cursor-pointer flex items-center bg-transparent gap-1 ${
                        showSnapSelector
                          ? 'border-[#00b857] text-[#00b857] hover:bg-[#00b857]/10 bg-[#00b857]/5'
                          : 'border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white'
                      }`}
                      title="Select terminal snap layout template (Windows 11 snap style)"
                    >
                      <LayoutGrid size={11} />
                      <span className="text-[11px] font-bold uppercase tracking-wider font-mono">Snap Layouts</span>
                    </button>

                    {showSnapSelector && (
                      <div
                        className="absolute top-8 right-0 z-50 bg-[#001721]/95 border border-[#113243] rounded-lg shadow-[0_10px_45px_rgba(0,184,87,0.2)] p-3 w-64 backdrop-blur-md animate-scale-in"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="block text-[11px] font-bold text-slate-400 uppercase tracking-widest mb-2.5 text-left border-b border-slate-800/80 pb-1">
                          Snap to Grid Templates:
                        </span>
                        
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
                                <div className="flex w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex flex-col gap-0.5">
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="grid grid-cols-2 w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  </div>
                                  <div className="h-3 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
                                <div className="flex flex-col w-full h-10 gap-0.5 border border-slate-800 group-hover:border-[#00b857] rounded bg-slate-950 p-1 transition-all duration-200 shadow-inner group-hover:shadow-[0_0_10px_rgba(0,184,87,0.1)]">
                                  <div className="h-3 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                  <div className="flex-1 flex gap-0.5">
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
                                    <div className="flex-1 bg-slate-700 group-hover:bg-[#00b857]/45 rounded transition-colors" />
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
        </div>
      </div>

      {/* Settings Drawer */}
      {showSettings && activeTab && (
        <div className="bg-[#001721] border-b border-slate-800 px-4 py-3 shrink-0 flex items-center gap-4 flex-wrap animate-scale-in shadow-inner select-none">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
              <Globe size={10} className="text-slate-500" /> Host:
            </span>
            <input
              type="text"
              value={sshHost}
              onChange={(e) => setSshHost(e.target.value)}
              className="w-40 px-2.5 py-1 bg-[#001e2b] border border-slate-800 hover:border-slate-750 focus:border-[#00b857] rounded-lg text-[11px] text-slate-200 focus:outline-none font-mono transition-all"
              placeholder="e.g. 192.168.1.1"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Port:</span>
            <input
              type="text"
              value={sshPort}
              onChange={(e) => setSshPort(e.target.value)}
              className="w-12 px-2 py-1 bg-[#001e2b] border border-slate-800 hover:border-slate-750 focus:border-[#00b857] rounded-lg text-[11px] text-slate-200 focus:outline-none font-mono text-center transition-all"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">User:</span>
            <input
              type="text"
              value={sshUser}
              onChange={(e) => setSshUser(e.target.value)}
              className="w-24 px-2.5 py-1 bg-[#001e2b] border border-slate-800 hover:border-slate-750 focus:border-[#00b857] rounded-lg text-[11px] text-slate-200 focus:outline-none font-mono transition-all"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
              <Key size={10} className="text-slate-500" /> Password:
            </span>
            <input
              type="password"
              value={sshPass}
              onChange={(e) => setSshPass(e.target.value)}
              placeholder="••••••••"
              className="w-32 px-2.5 py-1 bg-[#001e2b] border border-slate-800 hover:border-slate-750 focus:border-[#00b857] rounded-lg text-[11px] text-slate-200 focus:outline-none font-mono transition-all"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
              <Zap size={10} className="text-slate-500" /> Keepalive (s):
            </span>
            <input
              type="number"
              value={keepaliveInterval}
              onChange={(e) => setKeepaliveInterval(Math.max(0, parseInt(e.target.value) || 0))}
              className="w-14 px-2 py-1 bg-[#001e2b] border border-slate-800 hover:border-slate-750 focus:border-[#00b857] rounded-lg text-[11px] text-slate-200 focus:outline-none font-mono text-center transition-all"
            />
          </div>

          <button
            onClick={handleApplySettings}
            className="px-3.5 py-1.5 bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold rounded-lg cursor-pointer border-none shadow-sm transition-all flex items-center gap-1 ml-auto uppercase"
          >
            <RefreshCw size={10} />
            <span>Apply & Connect</span>
          </button>
        </div>
      )}

      {/* Terminal Workspace + Macros panel layout */}
      <div id="ssh-terminal-workspace-container" className="flex-1 flex w-full h-full min-h-0 relative">
        {/* Terminal screen */}
        <div className="flex-1 min-w-0 h-full p-3 bg-[#050b14] relative">
          {(() => {
            const activePanes = (activeTab && activeTab.panes) || (activeTabId ? [activeTabId] : []);
            const numPanes = activePanes.length;

            const renderPane = (paneId: string, _idx?: number) => {
              const isActivePane = activeTab && activeTab.activePaneId === paneId;
              const consoleIndex = activePanes.indexOf(paneId) + 1;
              const paneTitle = `Console #${consoleIndex}`;

              return (
                <div
                  key={paneId}
                  className={`w-full h-full min-w-0 min-h-0 relative border transition-all duration-200 rounded overflow-hidden flex flex-col ${
                    draggingPaneId === paneId
                      ? 'opacity-40 border-slate-700/50 scale-[0.98]'
                      : dragOverPaneId === paneId
                      ? 'border-[#00b857] border-dashed bg-[#00b857]/5 shadow-[0_0_20px_rgba(0,184,87,0.2)] scale-[1.01] z-20'
                      : isActivePane
                      ? 'border-[#00b857] shadow-[0_0_15px_rgba(0,184,87,0.12)]'
                      : 'border-slate-800/80 hover:border-slate-700/60'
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
                  {/* Pane Header (Drag Handle + Title + Actions) */}
                  <div 
                    className="h-7 px-2.5 bg-[#001017] border-b border-slate-800/80 flex items-center justify-between select-none shrink-0"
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
                        className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-slate-300 p-0.5 rounded hover:bg-slate-800/50 transition-colors shrink-0"
                        title="Drag to rearrange pane"
                      >
                        <GripHorizontal size={12} />
                      </div>
                      
                      <span className={`text-[11px] font-mono font-semibold truncate ${
                        isActivePane ? 'text-[#00b857]' : 'text-slate-400'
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
                          className="p-1 hover:bg-slate-800/60 text-slate-500 hover:text-slate-200 rounded cursor-pointer transition-colors flex items-center justify-center border-none bg-transparent"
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

                  <div className="flex-1 min-h-0 relative">
                    <div
                      ref={(el) => bindTerminalEl(paneId, el)}
                      className="w-full h-full p-2 bg-[#050b14]"
                    />

                    {/* Move drop target indicator overlay */}
                    {dragOverPaneId === paneId && draggingPaneId !== paneId && (
                      <div className="absolute inset-0 bg-[#001017]/90 z-40 flex flex-col items-center justify-center gap-2.5 border-2 border-dashed border-[#00b857] animate-fade-in backdrop-blur-[2px] select-none pointer-events-none">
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
                        className="absolute top-3 right-3 z-30 bg-[#001721]/95 border border-[#113243] rounded-md p-1.5 shadow-2xl flex items-center gap-1.5 animate-scale-in select-none text-[11px] backdrop-blur-md"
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
                          className="bg-[#001017] border border-slate-800 text-white px-2 py-1 rounded focus:outline-none focus:border-[#00b857] text-[11px] w-28 font-sans"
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
              className="absolute z-50 bg-[#001721]/95 border border-[#113243] rounded-md shadow-[0_0_30px_rgba(0,184,87,0.12)] p-0 py-1 max-h-48 overflow-y-auto w-80 backdrop-blur-md"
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
                      ? 'bg-[#002534] border-[#00b857] text-white shadow-inner'
                      : 'border-transparent text-slate-300 hover:bg-[#001017] hover:text-white'
                  }`}
                  onClick={() => {
                    setActiveIndex(idx);
                    setTimeout(() => {
                      acceptSuggestionRef.current();
                    }, 0);
                  }}
                >
                  <div className="flex items-center gap-2 truncate">
                    {item.type === 'command' && <TermIcon size={11} className={`${idx === activeIndex ? 'text-slate-200' : 'text-slate-400'} shrink-0`} />}
                    {item.type === 'folder' && <FolderIcon size={11} className={`${idx === activeIndex ? 'text-slate-200' : 'text-slate-400'} shrink-0`} />}
                    {item.type === 'file' && <FileIcon size={11} className={`${idx === activeIndex ? 'text-slate-200' : 'text-slate-400'} shrink-0`} />}
                    <span className={`font-mono truncate ${
                      idx === activeIndex ? 'text-white font-semibold' : 'text-slate-200'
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

        {/* Dynamic Resize Divider Drag-handle */}
        {showMacroPanel && (
          <div 
            className="w-[5px] h-full cursor-col-resize hover:bg-[#00b857] active:bg-[#00b857] bg-slate-800/60 hover:opacity-100 opacity-80 transition-all shrink-0 flex items-center justify-center"
            onMouseDown={handleResizeMouseDown}
          />
        )}

        {/* Side Macro Commands & History panel */}
        {showMacroPanel && (
          <div 
            style={{ width: sidebarWidth }}
            className="border-l border-slate-800/80 bg-[#00121a] flex flex-col h-full shrink-0 select-none"
          >
            {/* Tab Selector Headers */}
            <div className="flex border-b border-slate-800/80">
              <button
                onClick={() => {
                  setSidebarTab('macros');
                }}
                className={`flex-1 py-2 text-[11px] font-extrabold uppercase tracking-wider text-center cursor-pointer border-none bg-transparent transition-all ${
                  sidebarTab === 'macros' 
                    ? 'text-[#00b857] border-b-2 border-[#00b857] bg-[#001721]' 
                    : 'text-slate-500 hover:text-slate-350'
                }`}
              >
                Macros
              </button>
              <button
                onClick={() => {
                  setSidebarTab('history');
                }}
                className={`flex-1 py-2 text-[11px] font-extrabold uppercase tracking-wider text-center cursor-pointer border-none bg-transparent transition-all ${
                  sidebarTab === 'history' 
                    ? 'text-[#00b857] border-b-2 border-[#00b857] bg-[#001721]' 
                    : 'text-slate-500 hover:text-slate-350'
                }`}
              >
                History
              </button>
            </div>

            {/* Panel Content */}
            {sidebarTab === 'macros' ? (
              /* Run macros list view */
              <div className="flex-1 flex flex-col min-h-0 bg-[#00121a]">
                <div className="px-3.5 py-2.5 border-b border-slate-800/80 text-[11px] font-extrabold uppercase text-slate-400 tracking-wider flex items-center justify-between">
                  <span>Quick Macros</span>
                  <button
                    onClick={() => useFileSystemStore.getState().addSshMacroEditorTab('', 'New Macro')}
                    className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-white border-none bg-transparent cursor-pointer flex items-center justify-center transition-all"
                    title="Create new macro in Code Editor Tab"
                  >
                    <Plus size={12} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-2 space-y-3.5 scrollbar-thin">
                  {Array.from(new Set(macros.map((m) => m.category || 'Custom'))).map((cat) => {
                    const list = macros.filter((m) => m.category === cat);
                    if (list.length === 0) return null;
                    return (
                      <div key={cat} className="space-y-1.5">
                        <span className="text-[11px] font-extrabold text-slate-500 uppercase tracking-widest pl-1">{cat}</span>
                        <div className="flex flex-col gap-1">
                          {list.map((m, idx) => (
                            <button
                              key={idx}
                              onClick={() => setConfirmCommand(m.command)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                setMacroContextMenu({
                                  x: e.clientX,
                                  y: e.clientY,
                                  macro: m
                                });
                              }}
                              className="w-full text-left px-2 py-1.5 bg-[#001e2b] hover:bg-[#00b857]/10 border border-slate-800 hover:border-[#00b857]/30 rounded-lg text-slate-350 hover:text-[#00b857] transition-all font-semibold text-[11px] truncate cursor-pointer flex items-center gap-1 group relative"
                              title={`Click to run, right-click to edit/delete: ${m.command}`}
                            >
                              <Play size={7} className="text-slate-400 group-hover:text-[#00b857]" />
                              <span className="truncate flex-1">{m.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* History view */
              <div className="flex-1 flex flex-col min-h-0 bg-[#00121a]">
                <div className="px-3.5 py-2.5 border-b border-slate-800/80 text-[11px] font-extrabold uppercase text-slate-400 tracking-wider flex items-center justify-between">
                  <span>Command History</span>
                  <button
                    onClick={() => {
                      setCommandHistory([]);
                      localStorage.removeItem('filepilot_ssh_history');
                    }}
                    className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-red-400 border-none bg-transparent cursor-pointer"
                    title="Clear history"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-2 space-y-2.5 scrollbar-thin">
                  {/* Pinned Commands Section */}
                  {pinnedCommands.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[11px] font-extrabold text-amber-500 uppercase tracking-widest pl-1 flex items-center gap-1">
                        <Pin size={8} /> Pinned Commands
                      </span>
                      <div className="flex flex-col gap-1">
                        {pinnedCommands.map((cmd, idx) => (
                          <div key={`pinned-${idx}`} className="w-full bg-[#001e2b]/60 border border-amber-900/35 hover:border-[#00b857]/30 rounded-lg text-slate-350 hover:text-[#00b857] transition-all font-mono text-[11px] truncate flex items-center justify-between group pl-2.5 pr-1.5 py-1">
                            <button
                              onClick={() => setConfirmCommand(cmd)}
                              className="flex items-center gap-1.5 min-w-0 flex-1 truncate text-left border-none bg-transparent cursor-pointer text-slate-300 hover:text-[#00b857]"
                              title={`Click to execute: ${cmd}`}
                            >
                              <Play size={7} className="text-amber-500 group-hover:text-[#00b857]" />
                              <span className="truncate">{cmd}</span>
                            </button>
                            <button
                              onClick={() => togglePinCommand(cmd)}
                              className="p-0.5 rounded hover:bg-slate-800 text-amber-500 hover:text-amber-400 border-none bg-transparent cursor-pointer shrink-0 ml-1 opacity-80 group-hover:opacity-100 transition-opacity"
                              title="Unpin Command"
                            >
                              <PinOff size={10} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Recent Commands Section */}
                  <div className="space-y-1">
                    <span className="text-[11px] font-extrabold text-slate-500 uppercase tracking-widest pl-1">
                      Recent Commands
                    </span>
                    {commandHistory.length === 0 ? (
                      <div className="text-center py-8 text-[11px] text-slate-500 italic">No typed history yet</div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        {commandHistory.map((item, idx) => {
                          const isPinned = pinnedCommands.includes(item.command);
                          return (
                            <div
                              key={idx}
                              className="w-full bg-[#001e2b]/50 hover:bg-[#00b857]/10 border border-slate-800/50 hover:border-[#00b857]/30 rounded-lg text-slate-350 hover:text-[#00b857] transition-all font-mono text-[11px] truncate flex items-center justify-between group pl-2.5 pr-1.5 py-1"
                            >
                              <button
                                onClick={() => setConfirmCommand(item.command)}
                                className="flex items-center gap-1.5 min-w-0 flex-1 truncate text-left border-none bg-transparent cursor-pointer text-slate-350 hover:text-[#00b857]"
                                title={`Click to execute: ${item.command}`}
                              >
                                <Play size={7} className="text-slate-400 group-hover:text-[#00b857]" />
                                <span className="truncate">{item.command}</span>
                              </button>
                              <div className="flex items-center gap-1 shrink-0 ml-1">
                                <span className="text-[11px] text-slate-500 font-sans group-hover:text-slate-400 pl-1 shrink-0">
                                  {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                </span>
                                <button
                                  onClick={() => togglePinCommand(item.command)}
                                  className={`p-0.5 rounded hover:bg-slate-800 border-none bg-transparent cursor-pointer shrink-0 transition-opacity ${
                                    isPinned ? 'text-amber-500 opacity-100' : 'text-slate-400 hover:text-amber-500 opacity-0 group-hover:opacity-100'
                                  }`}
                                  title={isPinned ? 'Unpin Command' : 'Pin Command'}
                                >
                                  {isPinned ? <PinOff size={10} /> : <Pin size={10} />}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Custom Context Menu for Sidebar Macros */}
      {macroContextMenu && (
        <div 
          className="fixed z-50 bg-[#001721] border border-slate-800 rounded-md shadow-[0_4px_25px_rgba(0,0,0,0.5)] py-1 w-32 font-sans select-none text-[11px]"
          style={{ top: macroContextMenu.y, left: macroContextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              setConfirmCommand(macroContextMenu.macro.command);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-slate-200 border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <Play size={10} /> Run Macro
          </button>
          <button
            onClick={() => {
              useFileSystemStore.getState().addSshMacroEditorTab(macroContextMenu.macro.id || '', macroContextMenu.macro.label);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-slate-200 border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <FileCode size={10} /> Edit Macro
          </button>
          <button
            onClick={() => {
              handleDuplicateMacro(macroContextMenu.macro);
              setMacroContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#00b857]/15 hover:text-[#00b857] text-slate-200 border-none bg-transparent cursor-pointer transition-all flex items-center gap-1.5"
          >
            <Plus size={10} /> Duplicate
          </button>
          <div className="border-t border-slate-800/80 my-1" />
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

      {/* Interactive Command Execution Confirmation Dialog */}
      {confirmCommand && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 select-none">
          <div className="bg-[#001721] border border-slate-800 rounded-lg max-w-sm w-full p-4 shadow-2xl animate-scale-in">
            <h4 className="text-[11px] font-black uppercase tracking-wider text-white mb-2 flex items-center gap-1.5">
              <Sliders size={13} className="text-[#00b857]" /> Confirm Command Execution
            </h4>
            
            {/* Dangerous warning alert */}
            {/(rm\s|rmdir\s|delete\s|remove\s|truncate\s|drop\s|wipe\s|dd\s|mkfs)/i.test(confirmCommand) && (
              <div className="mb-3 p-2 bg-red-950/40 border border-red-900/60 rounded text-[11px] text-red-300 flex items-start gap-1.5 leading-normal">
                <span className="font-bold shrink-0 text-red-400">⚠️ WARNING:</span>
                <span>This command appears to contain destructive or file-removal statements. Execute with caution!</span>
              </div>
            )}
            
            <p className="text-[11px] text-slate-450 mb-2 leading-relaxed">Are you sure you want to run this command on the remote server?</p>
            
            {/* Command box */}
            <div className="bg-[#001017] border border-slate-800/85 rounded p-2.5 mb-4 max-h-24 overflow-y-auto font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all border-l-2 border-l-[#00b857] scrollbar-thin">
              {confirmCommand}
            </div>
            
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setConfirmCommand(null)}
                className="px-3 py-1.5 bg-[#001017] hover:bg-slate-800 text-slate-400 hover:text-white text-[11px] font-bold rounded-lg cursor-pointer border border-slate-800/80 uppercase transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  runMacro(confirmCommand);
                  setConfirmCommand(null);
                }}
                className="px-3.5 py-1.5 bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold rounded-lg cursor-pointer border-none uppercase shadow-sm transition-all"
              >
                Execute
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
