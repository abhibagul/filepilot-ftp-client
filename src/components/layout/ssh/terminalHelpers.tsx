// Data and pure helpers of the SSH terminal (see ../SshTerminalPanel.tsx).

/**
 * The command typed after a shell prompt ("user@host:~$ ls", "root# ls"),
 * or null when the line has no prompt. Only the first $ or # ends the
 * prompt: the command itself may contain them ("echo $HOME").
 */
export const commandAfterPrompt = (line: string): string | null => {
  const m = line.match(/^[^$#]*[$#] ?(.*)$/);
  return m ? m[1] : null;
};

// Pinned commands are stored lightly obfuscated (a fixed-key XOR, so they are
// not readable at a glance in localStorage). This is not encryption.
export const OBFUSCATION_KEY = 'filepilot_ssh_history_secret';

export const encryptText = (text: string, key: string = OBFUSCATION_KEY) => {
  // XOR the UTF-8 bytes: btoa() only accepts Latin-1, so XOR-ing UTF-16
  // characters threw for any non-Latin-1 command (Cyrillic, CJK, emoji…).
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ^ (key.charCodeAt(i % key.length) & 0xff));
  }
  return 'v2:' + btoa(binary);
};

export const decryptText = (encrypted: string, key: string = OBFUSCATION_KEY) => {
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


export interface TerminalTab {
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
  /** Its own login's key options and saved connection (a tab a plugin opened for a server). */
  options?: Record<string, string>;
  profileId?: string;
  /** Typed once the shell is ready (a plugin's command, e.g. docker exec). */
  runOnConnect?: string;
}

export interface MacroSnippet {
  id?: string;
  label: string;
  command: string;
  category: string;
}

export interface HistoryItem {
  command: string;
  timestamp: number;
}

export const DEFAULT_MACROS: MacroSnippet[] = [
  { id: 'sys-res', label: 'System Resource Monitor', command: 'top', category: 'Monitor' },
  { id: 'disk-use', label: 'Disk Space Usage', command: 'df -h', category: 'Monitor' },
  { id: 'net-port', label: 'Network Port Status', command: 'ss -tulpn', category: 'Network' },
  { id: 'act-web', label: 'Active Web Connections', command: 'netstat -anp | grep :80', category: 'Network' },
  { id: 'upd-pkg', label: 'Update Package List', command: 'sudo apt update', category: 'Admin' },
  { id: 'os-info', label: 'Show OS Release Info', command: 'cat /etc/os-release', category: 'Admin' },
  { id: 'mem-use', label: 'Check Memory Usage', command: 'free -h', category: 'Monitor' },
  { id: 'lst-svc', label: 'Show Listening Services', command: 'sudo lsof -i -P -n | grep LISTEN', category: 'Network' },
];

export interface CommandSuggestion {
  value: string;
  type: 'command' | 'folder' | 'file';
  desc?: string;
}

export const COMMANDS_LIST: CommandSuggestion[] = [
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

export const renderHighlightedValue = (value: string, query: string) => {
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

export const getHomePrefix = (username: string, homeDir?: string) => {
  if (homeDir) return homeDir;
  const user = username || 'root';
  return user === 'root' ? '/root' : `/home/${user}`;
};

export const translateSshToSftp = (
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

export const translateSftpToSsh = (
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
