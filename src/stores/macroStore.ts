import { create } from 'zustand';
import { saveDurable } from '../lib/durableStorage';

export interface MacroScript {
  id: string;
  name: string;
  code: string;
  lastRun?: string;
  /** Old trigger setting; moved to Settings → Automations on start. */
  triggerEvent?: 'on_startup' | 'on_connect' | 'on_disconnect' | null;
}

interface MacroState {
  scripts: MacroScript[];
  logs: string[];
  isRunning: boolean;
  addLog: (msg: string) => void;
  clearLogs: () => void;
  loadScripts: () => void;
  saveScript: (script: MacroScript) => void;
  deleteScript: (id: string) => void;
  setRunning: (running: boolean) => void;
}

const DEFAULT_TEMPLATES: MacroScript[] = [
  {
    id: 'tpl-backup-notify',
    name: 'Back up a folder and post to a webhook',
    code: `// Copy a local folder to a server, then post the result to Slack/Discord.
// Use it from Settings → Automations, or run it here with ▶.
const SERVER = 'My server';              // name of a saved connection
const SOURCE = 'C:/Users/Public/Documents';
const TARGET = '/backups/documents';
const WEBHOOK = '';                      // https://hooks.slack.com/... (optional)

const server = await fp.connect(SERVER);
fp.log('Copying ' + SOURCE + ' to ' + SERVER + ':' + TARGET);
try {
  await fp.copy(null, SOURCE, server, TARGET); // only new and changed files
  fp.log('Backup finished');
  if (WEBHOOK) await fp.notify(WEBHOOK, 'Backup of ' + SOURCE + ' finished');
} catch (err) {
  fp.log('Backup failed: ' + err.message);
  if (WEBHOOK) await fp.notify(WEBHOOK, 'Backup of ' + SOURCE + ' failed: ' + err.message);
  throw err;
}`,
  },
  {
    id: 'tpl-archive-upload',
    name: 'Move each uploaded file into a dated folder',
    code: `// Use with an automation "An upload finishes" (e.g. only *.csv).
// fp.event tells which file was uploaded and where.
const e = fp.event;
if (!e || !e.connectionId) {
  fp.log('Run this from an automation: it needs an uploaded file.');
  return;
}
const day = new Date().toISOString().slice(0, 10);
const folder = e.remotePath.slice(0, e.remotePath.lastIndexOf('/')) + '/archive/' + day;
await fp.mkdir(e.connectionId, folder);
await fp.copy(e.connectionId, e.remotePath, e.connectionId, folder + '/' + e.file);
await fp.delete(e.connectionId, e.remotePath);
fp.log('Moved ' + e.file + ' to ' + folder);`,
  },
  {
    id: 'tpl-clean-tmp',
    name: 'Delete old .tmp files in a local folder',
    code: `// Delete .tmp files in a folder on this computer.
const FOLDER = 'C:/temp';
const files = await fp.list(null, FOLDER);
let count = 0;
for (const f of files) {
  if (!f.isDir && f.name.toLowerCase().endsWith('.tmp')) {
    await fp.delete(null, f.path);
    count++;
  }
}
fp.log('Deleted ' + count + ' temporary file(s).');`,
  },
];

export const useMacroStore = create<MacroState>((set, get) => ({
  scripts: [],
  logs: [],
  isRunning: false,

  addLog: (msg) => {
    const timestamp = new Date().toLocaleTimeString();
    // Keep the console bounded: a looping script would otherwise grow it forever.
    set((state) => ({ logs: [...state.logs, `[${timestamp}] ${msg}`].slice(-2000) }));
  },

  clearLogs: () => set({ logs: [] }),

  loadScripts: () => {
    const raw = localStorage.getItem('filepilot_macros');
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        set({ scripts: parsed });
        return;
      } catch (_) {}
    }
    // Seed default templates if empty
    saveDurable('filepilot_macros', JSON.stringify(DEFAULT_TEMPLATES));
    set({ scripts: DEFAULT_TEMPLATES });
  },

  saveScript: (script) => {
    const { scripts } = get();
    const existing = scripts.find(s => s.id === script.id);
    let updated;
    if (existing) {
      updated = scripts.map(s => s.id === script.id ? { ...script, lastRun: new Date().toISOString() } : s);
    } else {
      updated = [...scripts, script];
    }
    saveDurable('filepilot_macros', JSON.stringify(updated));
    set({ scripts: updated });
  },

  deleteScript: (id) => {
    const { scripts } = get();
    const updated = scripts.filter(s => s.id !== id);
    saveDurable('filepilot_macros', JSON.stringify(updated));
    set({ scripts: updated });
  },

  setRunning: (running) => set({ isRunning: running }),
}));
