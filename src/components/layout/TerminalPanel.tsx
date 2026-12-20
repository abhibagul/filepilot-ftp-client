import { useState, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useFileSystemStore, joinPath, getParentPath, toolInFront } from '../../stores/fileSystemStore';
import type { RemoteEntry } from '../../types/file';
import { useConnectionStore } from '../../stores/connectionStore';
import * as api from '../../lib/tauri-api';
import { CornerDownLeft, Terminal, Trash2, HelpCircle } from 'lucide-react';
import { formatBytes } from '../../lib/formatters';
import { Select } from '../ui/Select';

interface TerminalLine {
  text: string;
  type: 'input' | 'output' | 'error' | 'success' | 'system';
  prompt?: string;
}

/** Absolute path? Local paths may be "C:\..." or UNC "\\server\share". */
const isAbsolutePath = (p: string, isLocalFs: boolean) =>
  p.startsWith('/') || (isLocalFs && (/^[a-zA-Z]:/.test(p) || p.startsWith('\\\\')));

interface PaneContext {
  connId: string;
  dir: string;
  isLocalFs: boolean;
  entries: RemoteEntry[];
  refresh: () => Promise<void>;
  navigate: (path: string) => Promise<void>;
}

const resolvePath = (p: string, pane: PaneContext) =>
  isAbsolutePath(p, pane.isLocalFs) ? p : joinPath(pane.dir, p, pane.isLocalFs);

type ThemeType = 'matrix' | 'cyber' | 'dracula' | 'classic';

export function TerminalPanel() {
  const { activePane, localPath, remotePath, localEntries, remoteEntries, navigateLocal, navigateRemote, refreshLocal, refreshRemote, leftConnectionId } = useFileSystemStore(useShallow((s) => ({ activePane: s.activePane, localPath: s.localPath, remotePath: s.remotePath, localEntries: s.localEntries, remoteEntries: s.remoteEntries, navigateLocal: s.navigateLocal, navigateRemote: s.navigateRemote, refreshLocal: s.refreshLocal, refreshRemote: s.refreshRemote, leftConnectionId: s.leftConnectionId })));

  const activeConnection = useConnectionStore((s) => s.activeConnection);

  /** The active pane: the left one may be the local disk or a server. */
  const pane = (): PaneContext => {
    // A plugin page, workflow or guide in front: its folder is not shown.
    if (toolInFront()) throw new Error('open a files tab first: the console works in the folder it shows');
    if (activePane === 'local') {
      return {
        connId: leftConnectionId || 'local',
        dir: localPath,
        isLocalFs: !leftConnectionId,
        entries: localEntries,
        refresh: refreshLocal,
        navigate: (p) => navigateLocal(p),
      };
    }
    const connId = activeConnection?.connection_id || '';
    return {
      connId,
      dir: remotePath,
      isLocalFs: false,
      entries: remoteEntries,
      refresh: () => refreshRemote(connId),
      navigate: (p) => navigateRemote(connId, p),
    };
  };

  const [history, setHistory] = useState<TerminalLine[]>([
    { text: `FilePilot Direct Access CLI Shell v${__APP_VERSION__}`, type: 'system' },
    { text: 'Type "help" for a list of available file operations and transfer commands.', type: 'system' },
  ]);

  const [inputVal, setInputVal] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [terminalTheme, setTerminalTheme] = useState<ThemeType>(() => {
    const saved = localStorage.getItem('filepilot_terminal_theme');
    if (saved && ['matrix', 'cyber', 'dracula', 'classic'].includes(saved)) {
      return saved as ThemeType;
    }
    return 'classic';
  });

  useEffect(() => {
    localStorage.setItem('filepilot_terminal_theme', terminalTheme);
  }, [terminalTheme]);

  // Tab completion state
  const [tabMatches, setTabMatches] = useState<string[]>([]);
  const [tabMatchIdx, setTabMatchIdx] = useState(-1);
  const [lastTabPrefix, setLastTabPrefix] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll terminal on output
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [history]);

  // Click container to focus terminal input
  const handleContainerClick = () => {
    inputRef.current?.focus();
  };

  // Construct dynamic prompt based on active pane and directories
  const getPromptString = () => {
    if (activePane === 'local') {
      return `local:${localPath}`;
    } else {
      const host = activeConnection?.host || 'remote';
      return `${host}:${remotePath}`;
    }
  };

  // Custom quotes-aware argument parser
  const parseArgs = (input: string): string[] => {
    const args: string[] = [];
    let current = '';
    let inQuotes = false;
    let quoteChar = '';

    for (let i = 0; i < input.length; i++) {
      const char = input[i];
      if ((char === '"' || char === "'") && (i === 0 || input[i - 1] !== '\\')) {
        if (inQuotes && char === quoteChar) {
          inQuotes = false;
        } else if (!inQuotes) {
          inQuotes = true;
          quoteChar = char;
        }
      } else if (char === ' ' && !inQuotes) {
        if (current) {
          args.push(current);
          current = '';
        }
      } else {
        current += char;
      }
    }
    if (current) {
      args.push(current);
    }
    return args;
  };

  const handleCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = inputVal.trim();
    if (!cmd) return;

    // Reset tab completion state
    setTabMatches([]);
    setTabMatchIdx(-1);
    setLastTabPrefix('');

    // Record history
    const promptStr = getPromptString();
    setHistory((prev) => [...prev, { text: cmd, type: 'input', prompt: promptStr }]);
    setCommandHistory((prev) => [...prev, cmd]);
    setHistoryIdx(-1);
    setInputVal('');

    const tokens = parseArgs(cmd);
    const commandName = tokens[0].toLowerCase();
    const args = tokens.slice(1);

    try {
      switch (commandName) {
        case 'clear':
        case 'cls':
          setHistory([]);
          break;

        case 'help':
          setHistory((prev) => [
            ...prev,
            { text: '----------------------------------------', type: 'output' },
            { text: 'FilePilot Available CLI Commands:', type: 'success' },
            { text: '  help                        - Displays this helper list', type: 'output' },
            { text: '  clear | cls                 - Clears the terminal screen', type: 'output' },
            { text: '  theme [matrix|cyber|dracula] - Changes terminal color theme', type: 'output' },
            { text: '  pwd                         - Prints active path directory', type: 'output' },
            { text: '  ls | dir                    - Lists all files in active path', type: 'output' },
            { text: '  cd <path>                   - Changes directory (use ".." to go up)', type: 'output' },
            { text: '  mkdir | md <name>           - Creates a new directory', type: 'output' },
            { text: '  rm | del <path>             - Deletes file or directory', type: 'output' },
            { text: '  mv | move <src> <dest>      - Moves or renames file', type: 'output' },
            { text: '  cat | type <file>           - Displays text file contents directly', type: 'output' },
            { text: '  touch <file>                - Creates an empty file', type: 'output' },
            { text: '  info <file>                 - Shows detailed file properties', type: 'output' },
            { text: '  upload <local> [remote]     - Uploads file to remote directory', type: 'output' },
            { text: '  download <remote> [local]   - Downloads file to local directory', type: 'output' },
            { text: '----------------------------------------', type: 'output' },
          ]);
          break;

        case 'theme': {
          if (args.length === 0) {
            setHistory((prev) => [
              ...prev,
              { text: 'Available themes: matrix, cyber, dracula, classic. Syntax: theme matrix', type: 'output' }
            ]);
            break;
          }
          const selectedTheme = args[0].toLowerCase();
          if (['matrix', 'cyber', 'dracula', 'classic'].includes(selectedTheme)) {
            setTerminalTheme(selectedTheme as ThemeType);
            setHistory((prev) => [...prev, { text: `Theme successfully set to "${selectedTheme}"`, type: 'success' }]);
          } else {
            setHistory((prev) => [...prev, { text: `Unknown theme "${selectedTheme}". Choose matrix, cyber, dracula, or classic.`, type: 'error' }]);
          }
          break;
        }

        case 'pwd':
          setHistory((prev) => [
            ...prev,
            { text: activePane === 'local' ? `Local directory: ${localPath}` : `Remote directory: ${remotePath}`, type: 'output' }
          ]);
          break;

        case 'ls':
        case 'dir': {
          const currentList = pane().entries;
          if (currentList.length === 0) {
            setHistory((prev) => [...prev, { text: 'Empty directory', type: 'output' }]);
          } else {
            const listLines = currentList.map((entry) => {
              const typeStr = entry.entry_type === 'directory' ? '[DIR]' : '[FILE]';
              const sizeStr = entry.size !== undefined ? formatBytes(entry.size) : '';
              return `${typeStr.padEnd(8)} ${entry.name.padEnd(30)} ${sizeStr}`;
            });
            setHistory((prev) => [
              ...prev,
              ...listLines.map((line) => ({ text: line, type: 'output' as const }))
            ]);
          }
          break;
        }

        case 'cd': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'cd: missing destination argument', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'cd: No active remote connection', type: 'error' }]);
            break;
          }
          const dest = args[0] === '..' ? getParentPath(p.dir, p.isLocalFs) : resolvePath(args[0], p);
          await p.navigate(dest);
          const fs = useFileSystemStore.getState();
          const err = activePane === 'local' ? fs.localError : fs.remoteError;
          if (err) {
            setHistory((prev) => [...prev, { text: `cd: ${err}`, type: 'error' }]);
          } else {
            const now = activePane === 'local' ? fs.localPath : fs.remotePath;
            setHistory((prev) => [...prev, { text: now, type: 'success' }]);
          }
          break;
        }

        case 'mkdir':
        case 'md': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'mkdir: missing directory name', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'mkdir: Active connection missing', type: 'error' }]);
            break;
          }
          await api.createDirectory(p.connId, resolvePath(args[0], p), true);
          await p.refresh();
          setHistory((prev) => [...prev, { text: `Directory "${args[0]}" created.`, type: 'success' }]);
          break;
        }

        case 'rm':
        case 'del': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'rm: missing target argument', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'rm: Active connection missing', type: 'error' }]);
            break;
          }
          const full = resolvePath(args[0], p);
          // Only entries of the current folder are known, so the type
          // (file or folder) comes from the listing.
          const target = p.entries.find((e) => e.path === full || e.name === args[0]);
          if (!target) {
            setHistory((prev) => [...prev, { text: `rm: "${args[0]}" not found in the current folder`, type: 'error' }]);
            break;
          }
          await api.deleteEntry(p.connId, target.path, target.entry_type === 'directory');
          await p.refresh();
          setHistory((prev) => [...prev, { text: `Deleted "${target.name}"`, type: 'success' }]);
          break;
        }

        case 'mv':
        case 'move': {
          if (args.length < 2) {
            setHistory((prev) => [...prev, { text: 'mv: usage: mv <source> <destination>', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'mv: Active connection missing', type: 'error' }]);
            break;
          }
          const src = resolvePath(args[0], p);
          let dest = resolvePath(args[1], p);
          // "mv file folder" moves the file into an existing folder.
          const destDir = p.entries.find((e) => (e.path === dest || e.name === args[1]) && e.entry_type === 'directory');
          if (destDir) dest = joinPath(destDir.path, src.split(/[/\\]/).pop() || '', p.isLocalFs);
          await api.renameEntry(p.connId, src, dest);
          await p.refresh();
          setHistory((prev) => [...prev, { text: `Moved "${args[0]}" to "${dest}"`, type: 'success' }]);
          break;
        }

        case 'cat':
        case 'type': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'cat: missing filename', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'cat: Active connection missing', type: 'error' }]);
            break;
          }
          const content = await api.readFileContent(p.connId, resolvePath(args[0], p));
          const catLines = content.split('\n');
          const MAX_LINES = 2000;
          setHistory((prev) => [
            ...prev,
            ...catLines.slice(0, MAX_LINES).map((line) => ({ text: line, type: 'output' as const })),
            ...(catLines.length > MAX_LINES
              ? [{ text: `… ${catLines.length - MAX_LINES} more lines (open the file in the editor to see all)`, type: 'system' as const }]
              : []),
          ]);
          break;
        }

        case 'touch': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'touch: missing filename', type: 'error' }]);
            break;
          }
          const p = pane();
          if (!p.connId) {
            setHistory((prev) => [...prev, { text: 'touch: Active connection missing', type: 'error' }]);
            break;
          }
          const full = resolvePath(args[0], p);
          if (p.entries.some((e) => e.path === full || e.name === args[0])) {
            setHistory((prev) => [...prev, { text: `touch: "${args[0]}" already exists (left unchanged)`, type: 'output' }]);
            break;
          }
          await api.writeFileContent(p.connId, full, '');
          await p.refresh();
          setHistory((prev) => [...prev, { text: `File "${args[0]}" created.`, type: 'success' }]);
          break;
        }

        case 'info': {
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'info: missing target filename', type: 'error' }]);
            break;
          }
          const infoTarget = args[0];
          const infoEntry = pane().entries.find((e) => e.name.toLowerCase() === infoTarget.toLowerCase() || e.path === infoTarget);
          if (!infoEntry) {
            setHistory((prev) => [...prev, { text: `info: target "${infoTarget}" not found in active directory`, type: 'error' }]);
          } else {
            setHistory((prev) => [
              ...prev,
              { text: `Name:        ${infoEntry.name}`, type: 'output' },
              { text: `Path:        ${infoEntry.path}`, type: 'output' },
              { text: `Type:        ${infoEntry.entry_type}`, type: 'output' },
              { text: `Size:        ${infoEntry.size !== undefined ? formatBytes(infoEntry.size) : 'N/A'}`, type: 'output' },
              { text: `Modified:    ${infoEntry.modified || 'N/A'}`, type: 'output' },
              { text: `Permissions: ${infoEntry.permissions || 'N/A'}`, type: 'output' },
              { text: `Owner:       ${infoEntry.owner || 'N/A'}`, type: 'output' },
            ]);
          }
          break;
        }

        case 'upload': {
          if (!activeConnection) {
            setHistory((prev) => [...prev, { text: 'upload: No active connection', type: 'error' }]);
            break;
          }
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'upload: missing local file path', type: 'error' }]);
            break;
          }
          if (leftConnectionId && !isAbsolutePath(args[0], true)) {
            setHistory((prev) => [...prev, { text: 'upload: the left pane is on a server; give an absolute local path', type: 'error' }]);
            break;
          }
          const localSrc = isAbsolutePath(args[0], true) ? args[0] : joinPath(localPath, args[0], true);
          const remoteDestName = args[1] || localSrc.split(/[/\\]/).pop() || '';
          const remoteDestPath = isAbsolutePath(remoteDestName, false) ? remoteDestName : joinPath(remotePath, remoteDestName, false);

          setHistory((prev) => [...prev, { text: `Queueing upload of "${localSrc}" to "${remoteDestPath}"`, type: 'system' }]);
          await api.uploadFile(activeConnection.connection_id, localSrc, remoteDestPath);
          setHistory((prev) => [...prev, { text: 'Upload added to the transfer queue.', type: 'success' }]);
          break;
        }

        case 'download': {
          if (!activeConnection) {
            setHistory((prev) => [...prev, { text: 'download: No active connection', type: 'error' }]);
            break;
          }
          if (args.length === 0) {
            setHistory((prev) => [...prev, { text: 'download: missing remote file path', type: 'error' }]);
            break;
          }
          if (leftConnectionId && !(args[1] && isAbsolutePath(args[1], true))) {
            setHistory((prev) => [...prev, { text: 'download: the left pane is on a server; give an absolute local destination', type: 'error' }]);
            break;
          }
          const remoteSrc = isAbsolutePath(args[0], false) ? args[0] : joinPath(remotePath, args[0], false);
          const localDestName = args[1] || remoteSrc.split('/').pop() || '';
          const localDestPath = isAbsolutePath(localDestName, true) ? localDestName : joinPath(localPath, localDestName, true);

          setHistory((prev) => [...prev, { text: `Queueing download of "${remoteSrc}" to "${localDestPath}"`, type: 'system' }]);
          await api.downloadFile(activeConnection.connection_id, remoteSrc, localDestPath);
          setHistory((prev) => [...prev, { text: 'Download added to the transfer queue.', type: 'success' }]);
          break;
        }

        default:
          setHistory((prev) => [
            ...prev,
            { text: `Shell error: Command "${commandName}" not found. Type "help" for assistance.`, type: 'error' }
          ]);
      }
    } catch (err) {
      setHistory((prev) => [...prev, { text: `Execution failed: ${err}`, type: 'error' }]);
    }
  };

  const handleTabComplete = () => {
    const text = inputVal;
    if (!text) return;

    // Check if we are already cycling matches
    if (tabMatches.length > 0 && text.startsWith(lastTabPrefix)) {
      const nextIdx = (tabMatchIdx + 1) % tabMatches.length;
      setTabMatchIdx(nextIdx);
      
      const tokens = parseArgs(lastTabPrefix);
      const command = tokens[0];
      const match = tabMatches[nextIdx];
      
      if (tokens.length > 1) {
        setInputVal(`${command} "${match}"`);
      } else {
        setInputVal(`${match} `);
      }
      return;
    }

    const tokens = parseArgs(text);
    if (tokens.length === 0) return;

    const command = tokens[0];
    
    // Autocomplete command name
    if (tokens.length === 1 && !text.endsWith(' ')) {
      const availableCommands = ['help', 'clear', 'cls', 'pwd', 'ls', 'dir', 'cd', 'mkdir', 'md', 'rm', 'del', 'mv', 'move', 'upload', 'download', 'cat', 'type', 'touch', 'info', 'theme'];
      const matches = availableCommands.filter((c) => c.startsWith(command.toLowerCase()));
      if (matches.length > 0) {
        setTabMatches(matches);
        setTabMatchIdx(0);
        setLastTabPrefix(command);
        setInputVal(`${matches[0]} `);
      }
      return;
    }

    // Autocomplete file/folder names in active directory
    const partial = tokens.slice(1).join(' ');
    if (toolInFront()) return;
    const entries = pane().entries;
    
    const matches = entries
      .filter((entry) => entry.name.toLowerCase().startsWith(partial.toLowerCase()) && entry.name !== '..')
      .map((entry) => entry.name);

    if (matches.length > 0) {
      setTabMatches(matches);
      setTabMatchIdx(0);
      setLastTabPrefix(text.substring(0, text.length - partial.length));
      setInputVal(`${command} "${matches[0]}"`);
    }
  };

  // Keyboard handlers for history recall & Tab completion
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      handleTabComplete();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commandHistory.length === 0) return;
      const nextIdx = historyIdx === -1 ? commandHistory.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setInputVal(commandHistory[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx === -1) return;
      if (historyIdx === commandHistory.length - 1) {
        setHistoryIdx(-1);
        setInputVal('');
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setInputVal(commandHistory[nextIdx]);
      }
    }
  };

  // Map theme values to colors
  const getThemeStyles = () => {
    switch (terminalTheme) {
      case 'matrix':
        return {
          bg: 'bg-[#02080e]',
          text: 'text-[#00ff66]',
          promptBadge: 'bg-[#00ff66]/10 text-[#00ff66] border border-[#00ff66]/20',
          pathText: 'text-[#00ff66]/80 font-mono',
          input: 'text-[#00ff66] focus:outline-none placeholder-emerald-950 selection:bg-[#00ff66]/30',
        };
      case 'cyber':
        return {
          bg: 'bg-[#050b14]',
          text: 'text-amber-400',
          promptBadge: 'bg-cyan-500/10 text-cyan-400 border border-cyan-500/20',
          pathText: 'text-amber-300 font-mono',
          input: 'text-amber-300 focus:outline-none placeholder-amber-950 selection:bg-cyan-500/30',
        };
      case 'dracula':
        return {
          bg: 'bg-[#282a36]',
          text: 'text-[#f8f8f2]',
          promptBadge: 'bg-[#bd93f9]/10 text-[#bd93f9] border border-[#bd93f9]/20',
          pathText: 'text-[#8be9fd] font-mono',
          input: 'text-[#f8f8f2] focus:outline-none placeholder-purple-950/40 selection:bg-[#bd93f9]/30',
        };
      case 'classic':
      default:
        return {
          bg: 'bg-surface-1',
          text: 'text-text-primary',
          promptBadge: 'bg-[#00b857]/15 text-[#00b857] border border-[#00b857]/20',
          pathText: 'text-text-secondary font-mono',
          input: 'text-text-primary focus:outline-none placeholder-slate-800 selection:bg-[#00b857]/30',
        };
    }
  };

  const themeStyles = getThemeStyles();

  const renderPromptBadge = (promptStr: string | undefined, isHistory = false) => {
    if (!promptStr) return null;
    const colonIdx = promptStr.indexOf(':');
    if (colonIdx === -1) {
      return <span className={`${themeStyles.text} font-bold mr-1.5`}>{promptStr} $</span>;
    }
    const label = promptStr.slice(0, colonIdx);
    const path = promptStr.slice(colonIdx + 1);

    return (
      <span className="inline-flex items-center gap-1.5 mr-2 select-none text-[11px] align-middle">
        <span className={`px-2 py-0.5 rounded-md font-bold uppercase tracking-wider text-[11px] ${themeStyles.promptBadge}`}>
          {label}
        </span>
        <span className={`${themeStyles.pathText} ${isHistory ? 'opacity-70' : ''} truncate max-w-[220px]`} title={path}>
          {path}
        </span>
        <span className="text-slate-500 font-bold">$</span>
      </span>
    );
  };

  return (
    <div className="h-full flex flex-col overflow-hidden bg-surface-1">
      {/* Top Controls Toolbar */}
      <div className="flex items-center justify-between px-3 py-2 bg-surface-1 border-b border-border shrink-0 select-none text-xs">
        <div className="flex items-center gap-2">
          <Terminal size={14} className="text-[#00b857]" />
          <span className="font-bold text-text-primary uppercase tracking-wider text-[11px]">
            CLI Terminal
          </span>
          <span className="px-1.5 py-0.5 rounded bg-surface-hover text-[11px] font-bold text-slate-400 uppercase">
            {activePane === 'local' ? 'Local System' : 'Remote Host'}
          </span>
        </div>
        <div className="flex items-center gap-3">
          {/* Theme Selector */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider">Theme:</span>
            <Select
              value={terminalTheme}
              onChange={(v) => setTerminalTheme(v as ThemeType)}
              size="sm"
              fullWidth={false}
              aria-label="Terminal colours"
              options={[
                { value: 'classic', label: 'Classic Dev' },
                { value: 'matrix', label: 'Matrix Green' },
                { value: 'dracula', label: 'Dracula Vamp' },
                { value: 'cyber', label: 'Cyberpunk' },
              ]}
            />
          </div>
          <div className="h-3 w-px bg-surface-hover" />
          <button
            type="button"
            onClick={() => setHistory([])}
            className="p-1 rounded hover:bg-surface-hover text-slate-400 hover:text-white transition-colors bg-transparent border-none cursor-pointer flex items-center gap-1 text-[11px] font-bold"
            title="Clear terminal screen"
          >
            <Trash2 size={11} />
            <span>Clear</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setInputVal('help');
              inputRef.current?.focus();
            }}
            className="p-1 rounded hover:bg-surface-hover text-slate-400 hover:text-white transition-colors bg-transparent border-none cursor-pointer flex items-center gap-1 text-[11px] font-bold"
            title="Show commands help"
          >
            <HelpCircle size={11} />
            <span>Help</span>
          </button>
        </div>
      </div>

      {/* Main terminal screen box */}
      <div
        onClick={handleContainerClick}
        className={`flex-1 flex flex-col p-4 overflow-hidden select-text cursor-text transition-all duration-150 ${themeStyles.bg}`}
        style={{ fontFamily: "'JetBrains Mono', 'Fira Code', 'Courier New', monospace" }}
      >
        {/* Scrollable Output Screen */}
        <div
          ref={containerRef}
          className="flex-1 overflow-y-auto space-y-1.5 pr-2 scrollbar-thin select-text"
        >
          {history.map((line, idx) => (
            <div key={idx} className="leading-5 whitespace-pre-wrap select-text flex items-start flex-wrap">
              {line.prompt && renderPromptBadge(line.prompt, true)}
              <span
                className={
                  line.type === 'input'
                    ? 'text-text-primary font-medium bg-surface-hover/25 px-1.5 py-0.5 rounded'
                    : line.type === 'error'
                    ? 'text-red-400 font-bold'
                    : line.type === 'success'
                    ? 'text-accent-green font-semibold'
                    : line.type === 'system'
                    ? 'text-brand-400 font-semibold opacity-85'
                    : themeStyles.text
                }
              >
                {line.text}
              </span>
            </div>
          ))}
        </div>

        {/* Input Form */}
        <form
          onSubmit={handleCommand}
          className="flex items-center gap-2 border-t border-border pt-3 mt-2 shrink-0 select-none"
        >
          {renderPromptBadge(getPromptString(), false)}
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder='Type a command (e.g. "ls", "cd ..", "theme dracula", "help")'
            className={`flex-1 bg-transparent border-none text-xs py-0.5 ${themeStyles.input}`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck="false"
          />
          <button aria-label="Run command" title="Run command"
            type="submit"
            className="p-1 rounded text-slate-500 hover:text-white transition-colors bg-transparent border-none cursor-pointer flex items-center"
          >
            <CornerDownLeft size={13} />
          </button>
        </form>
      </div>
    </div>
  );
}
