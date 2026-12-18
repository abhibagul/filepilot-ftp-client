import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Undo2,
  Trash2,
  Workflow as WorkflowIcon,
  X,
  XCircle,
} from 'lucide-react';
import { getSetting, isMasterPasswordSet, saveSetting } from '../../../lib/tauri-api';
import { useConnectionStore } from '../../../stores/connectionStore';
import { useWorkflowStore } from '../../../stores/workflowStore';
import { useToastStore } from '../../../stores/toastStore';
import { useModalStore } from '../../../stores/modalStore';
import { isProduction } from '../../../lib/connectionMeta';
import { Select } from '../../ui/Select';
import { SettingsSection, Switch, settingsCard } from './PreferencesCards';

// Settings keys, shared with the MCP server (core/src/mcp/policy.rs).
const KEY_ENABLED = 'mcp_enabled';
const KEY_DEFAULT = 'mcp_default_access';
const KEY_ACCESS = 'mcp_access';
const KEY_FOLDERS = 'mcp_folders';
const KEY_ROOTS = 'mcp_roots';
const KEY_WORKFLOWS = 'mcp_workflows';
const KEY_WORKFLOWS_DEFAULT = 'mcp_workflows_default';

/** What agents may do with a workflow. */
type RunAccess = 'none' | 'ask' | 'run';

type Access = 'none' | 'read' | 'ask' | 'write';
type Choice = Access | 'default';

interface McpCommand {
  program: string;
  args: string[];
}

interface AgentApp {
  id: 'claude_code' | 'claude_desktop' | 'cursor';
  installed: boolean;
  added: boolean | null;
  /** Added, but it starts another FilePilot program (an older setup). */
  outdated: boolean;
  config_path: string | null;
}

interface Activity {
  time: string;
  client: string;
  tool: string;
  connection?: string | null;
  target?: string | null;
  ok: boolean;
  detail?: string | null;
  id?: string | null;
  undo?: { kind: 'restore' | 'remove' | 'rename_back'; path?: string; current?: string; original?: string } | null;
  undone?: boolean;
}

function undoText(u: NonNullable<Activity['undo']>): string {
  if (u.kind === 'restore') return `Puts back ${u.path} as it was before this change.`;
  if (u.kind === 'remove') return `Deletes ${u.path}, which the agent created.`;
  return `Renames ${u.current} back to ${u.original}, and puts back what it replaced.`;
}

const APP_NAMES: Record<AgentApp['id'], string> = {
  claude_code: 'Claude Code',
  claude_desktop: 'Claude Desktop',
  cursor: 'Cursor',
};

/** What each tool did, and what it tried to do when it failed. */
const TOOL_LABELS: Record<string, [string, string]> = {
  list_connections: ['Listed connections', 'list connections'],
  list_directory: ['Listed a folder', 'list a folder'],
  get_info: ['Looked up', 'look up'],
  read_text_file: ['Read', 'read'],
  find_files: ['Searched', 'search'],
  download: ['Downloaded', 'download'],
  upload: ['Uploaded', 'upload'],
  write_text_file: ['Wrote', 'write'],
  create_folder: ['Created folder', 'create folder'],
  rename: ['Renamed', 'rename'],
  delete: ['Deleted', 'delete'],
  undo: ['Undid', 'undo'],
  list_workflows: ['Listed workflows', 'list workflows'],
  run_workflow: ['Ran workflow', 'run workflow'],
  get_workflow_run: ['Checked a workflow run', 'check a workflow run'],
  stop_workflow_run: ['Stopped a workflow run', 'stop a workflow run'],
};

const toolLabel = (tool: string, ok: boolean) => {
  const [done, tried] = TOOL_LABELS[tool] ?? [tool, tool];
  return ok ? done : `Could not ${tried}`;
};

const WRITE_TOOLS = new Set(['upload', 'write_text_file', 'create_folder', 'rename', 'delete', 'run_workflow']);

const toast = (msg: string, kind: 'success' | 'error' | 'info' = 'info') => useToastStore.getState().addToast(msg, kind);

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** Settings → AI agents: let agent apps use FilePilot through its MCP server. */
export function AgentsTab() {
  const profiles = useConnectionStore((s) => s.profiles);
  const workflows = useWorkflowStore((s) => s.workflows);
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [defaultAccess, setDefaultAccess] = useState<'none' | 'read'>('read');
  const [access, setAccess] = useState<Record<string, Access>>({});
  const [folders, setFolders] = useState<string[]>([]);
  const [roots, setRoots] = useState<Record<string, string>>({});
  const [workflowDefault, setWorkflowDefault] = useState<'ask' | 'none'>('ask');
  const [workflowAccess, setWorkflowAccess] = useState<Record<string, RunAccess>>({});
  const [undoing, setUndoing] = useState<string | null>(null);
  const [command, setCommand] = useState<McpCommand | null>(null);
  const [apps, setApps] = useState<AgentApp[]>([]);
  const [busyApp, setBusyApp] = useState<string | null>(null);
  const [hasMaster, setHasMaster] = useState(false);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [copied, setCopied] = useState<string | null>(null);

  const loadApps = useCallback(() => {
    invoke<AgentApp[]>('mcp_agent_apps').then(setApps).catch(() => {});
  }, []);
  const loadActivity = useCallback(() => {
    invoke<Activity[]>('mcp_activity', { limit: 200 }).then(setActivity).catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      const [en, def, acc, fol, rts, wdef, wacc] = await Promise.all([
        getSetting(KEY_ENABLED).catch(() => null),
        getSetting(KEY_DEFAULT).catch(() => null),
        getSetting(KEY_ACCESS).catch(() => null),
        getSetting(KEY_FOLDERS).catch(() => null),
        getSetting(KEY_ROOTS).catch(() => null),
        getSetting(KEY_WORKFLOWS_DEFAULT).catch(() => null),
        getSetting(KEY_WORKFLOWS).catch(() => null),
      ]);
      setWorkflowDefault(wdef === 'none' ? 'none' : 'ask');
      setWorkflowAccess(parseJson(wacc, {}));
      setRoots(parseJson(rts, {}));
      setEnabled(en === 'true');
      setDefaultAccess(def === 'none' ? 'none' : 'read');
      setAccess(parseJson(acc, {}));
      setFolders(parseJson(fol, []));
      setLoaded(true);
    })();
    invoke<McpCommand>('mcp_server_command').then(setCommand).catch(() => {});
    isMasterPasswordSet().then(setHasMaster).catch(() => {});
    loadApps();
    loadActivity();
  }, [loadApps, loadActivity]);

  // Agents may be working while this page is open.
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(loadActivity, 5000);
    return () => window.clearInterval(t);
  }, [enabled, loadActivity]);

  const save = (key: string, value: string) => saveSetting(key, value).catch((e) => toast(`Could not save: ${e}`, 'error'));

  const changeEnabled = (v: boolean) => {
    setEnabled(v);
    save(KEY_ENABLED, v ? 'true' : 'false');
  };
  const changeDefault = (v: 'none' | 'read') => {
    setDefaultAccess(v);
    save(KEY_DEFAULT, v);
  };
  const changeAccess = (id: string, choice: Choice) => {
    const next = { ...access };
    if (choice === 'default') delete next[id];
    else next[id] = choice;
    setAccess(next);
    save(KEY_ACCESS, JSON.stringify(next));
  };
  const changeWorkflowDefault = (v: 'ask' | 'none') => {
    setWorkflowDefault(v);
    save(KEY_WORKFLOWS_DEFAULT, v);
  };
  const changeWorkflowAccess = (id: string, choice: RunAccess | 'default') => {
    const next = { ...workflowAccess };
    if (choice === 'default') delete next[id];
    else next[id] = choice;
    setWorkflowAccess(next);
    save(KEY_WORKFLOWS, JSON.stringify(next));
  };
  const changeFolders = (next: string[]) => {
    setFolders(next);
    save(KEY_FOLDERS, JSON.stringify(next));
  };

  const changeRoot = (id: string, value: string) => {
    const v = value.trim();
    if ((roots[id] ?? '') === v) return;
    const next = { ...roots };
    if (v) next[id] = v;
    else delete next[id];
    setRoots(next);
    save(KEY_ROOTS, JSON.stringify(next));
  };

  const undo = async (a: Activity) => {
    if (!a.id || !a.undo) return;
    const ok = await useModalStore
      .getState()
      .confirm('Undo this change?', `${undoText(a.undo)} Changes made to it since then are lost.`, { confirmLabel: 'Undo' });
    if (!ok) return;
    setUndoing(a.id);
    try {
      await invoke<string>('mcp_undo', { id: a.id });
      toast('Change undone', 'success');
    } catch (e) {
      toast(`Could not undo: ${e}`, 'error');
    } finally {
      setUndoing(null);
      loadActivity();
    }
  };

  const addFolder = async () => {
    const picked = await invoke<string | null>('mcp_pick_folder').catch(() => null);
    if (picked && !folders.includes(picked)) changeFolders([...folders, picked]);
  };

  const addToApp = async (app: AgentApp) => {
    setBusyApp(app.id);
    try {
      const msg = await invoke<string>('mcp_add_to_app', { client: app.id });
      toast(msg, 'success');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusyApp(null);
      loadApps();
    }
  };
  const removeFromApp = async (app: AgentApp) => {
    setBusyApp(app.id);
    try {
      await invoke('mcp_remove_from_app', { client: app.id });
      toast(`Removed FilePilot from ${APP_NAMES[app.id]}`, 'success');
    } catch (e) {
      toast(String(e), 'error');
    } finally {
      setBusyApp(null);
      loadApps();
    }
  };

  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      window.setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
    } catch {
      toast('Could not copy', 'error');
    }
  };

  const quoted = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  const shellCommand = command ? [quoted(command.program), ...command.args].join(' ') : '';
  const jsonConfig = command
    ? JSON.stringify({ mcpServers: { filepilot: { command: command.program, args: command.args } } }, null, 2)
    : '';

  const sorted = useMemo(
    () => [...profiles].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [profiles],
  );
  const effective = (id: string, production: boolean): Access => {
    const a = access[id] ?? defaultAccess;
    return (a === 'write' || a === 'ask') && production ? 'read' : a;
  };
  const usable = sorted.filter((p) => effective(p.id, isProduction(p)) !== 'none').length;
  const sortedWorkflows = useMemo(
    () => [...workflows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [workflows],
  );

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-16 text-text-muted">
        <Loader2 size={16} className="animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-8 text-left animate-fade-in">
      {/* On / off */}
      <div className={settingsCard}>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <Bot size={15} className="text-[#00b857]" />
              <span className="font-extrabold text-text-primary text-xs">Let AI agents use FilePilot</span>
            </div>
            <p className="text-[11px] text-text-secondary leading-normal">
              Agents such as Claude Code, Claude Desktop and Cursor can then list, read and download files on the connections you allow
              below, and change files only where you say so. They use FilePilot's MCP server and never see your passwords.
            </p>
          </div>
          <Switch checked={enabled} onChange={changeEnabled} label="Let AI agents use FilePilot" />
        </div>
        {enabled && hasMaster && (
          <div className="flex items-start gap-2 pt-3 border-t border-border text-[11px] text-text-secondary leading-normal">
            <KeyRound size={13} className="text-amber-500 shrink-0 mt-0.5" />
            <span>
              Your saved passwords are protected by a master password. An agent starts its own copy of FilePilot, so it can only open
              connections when its settings give it <code className="font-mono text-text-primary">FILEPILOT_MASTER_PASSWORD</code>.
              Connections without a saved password (keys, cloud sign-ins) work either way.
            </span>
          </div>
        )}
      </div>

      <div className={`space-y-8 transition-opacity ${enabled ? '' : 'opacity-50 pointer-events-none select-none'}`} aria-disabled={!enabled}>
        {/* Agent apps */}
        <SettingsSection title="Connect an agent" description="Add FilePilot to the apps you use. Each app starts FilePilot in the background when it needs it.">
          <div className={`${settingsCard} !space-y-0 divide-y divide-border !p-0`}>
            {apps.map((app) => (
              <div key={app.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-text-primary">{APP_NAMES[app.id]}</div>
                  <div className="text-[11px] text-text-muted truncate" title={app.config_path ?? undefined}>
                    {app.added && app.outdated
                      ? 'Set up for an older FilePilot: update it, then restart the app'
                      : app.added
                      ? 'FilePilot is added'
                      : app.installed
                        ? app.id === 'claude_code'
                          ? 'Adds FilePilot for all your projects'
                          : `Adds FilePilot to ${app.config_path}`
                        : 'Not found on this computer'}
                  </div>
                </div>
                {app.added && !app.outdated && <CheckCircle2 size={14} className="text-accent-green shrink-0" aria-label="Added" />}
                {app.added && app.outdated && (
                  <button
                    type="button"
                    disabled={busyApp === app.id || !command}
                    onClick={() => addToApp(app)}
                    className="h-7 px-3 rounded-lg border-none bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {busyApp === app.id && <Loader2 size={11} className="animate-spin" />}
                    Update
                  </button>
                )}
                {app.added ? (
                  <button
                    type="button"
                    disabled={busyApp === app.id}
                    onClick={() => removeFromApp(app)}
                    className="h-7 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-secondary cursor-pointer disabled:opacity-50"
                  >
                    Remove
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyApp === app.id || !command}
                    onClick={() => addToApp(app)}
                    className="h-7 px-3 rounded-lg border-none bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {busyApp === app.id && <Loader2 size={11} className="animate-spin" />}
                    Add
                  </button>
                )}
              </div>
            ))}
            <div className="px-4 py-3 space-y-2">
              <div className="text-xs font-bold text-text-primary">Other apps</div>
              <p className="text-[11px] text-text-muted">Any app that supports MCP servers over stdio can start this command:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-text-primary bg-surface-1 border border-border rounded-md px-2 py-1.5" title={shellCommand}>
                  {shellCommand || '…'}
                </code>
                <button
                  type="button"
                  onClick={() => copy('cmd', shellCommand)}
                  className="h-7 px-2.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-secondary cursor-pointer flex items-center gap-1 shrink-0"
                >
                  {copied === 'cmd' ? <Check size={11} /> : <Copy size={11} />} Command
                </button>
                <button
                  type="button"
                  onClick={() => copy('json', jsonConfig)}
                  className="h-7 px-2.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-secondary cursor-pointer flex items-center gap-1 shrink-0"
                >
                  {copied === 'json' ? <Check size={11} /> : <Copy size={11} />} JSON
                </button>
              </div>
            </div>
          </div>
        </SettingsSection>

        {/* Connections */}
        <SettingsSection
          title="Connections"
          description={`What agents may do on each connection, and optionally the one folder they are kept inside. ${usable} of ${sorted.length} available to agents. Connections marked as production are always read-only.`}
        >
          <div className={settingsCard}>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-bold text-text-primary">New and unlisted connections</div>
                <div className="text-[11px] text-text-muted">Changes are only ever allowed one connection at a time.</div>
              </div>
              <div className="w-40 shrink-0">
                <Select
                  aria-label="Access for connections without their own choice"
                  size="sm"
                  value={defaultAccess}
                  onChange={changeDefault}
                  options={[
                    { value: 'read', label: 'Read only' },
                    { value: 'none', label: 'No access' },
                  ]}
                />
              </div>
            </div>
          </div>
          {sorted.length === 0 ? (
            <p className="text-[11px] text-text-muted px-1">No saved connections yet.</p>
          ) : (
            <div className={`${settingsCard} !space-y-0 divide-y divide-border !p-0`}>
              {sorted.map((p) => {
                const production = isProduction(p);
                const own = access[p.id];
                // Production stays read-only whatever was chosen before it was marked.
                const choice: Choice = production && (own === 'ask' || own === 'write') ? 'read' : (own ?? 'default');
                return (
                  <div key={p.id} className="px-4 py-2.5 space-y-2">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                        <span className="truncate">{p.name}</span>
                        {production && (
                          <span className="shrink-0 inline-flex items-center gap-0.5 px-1 rounded text-[10px] font-bold text-accent-red bg-accent-red/10">
                            <ShieldAlert size={9} /> PROD
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-text-muted truncate">
                        {(p.protocol || '').toUpperCase()} · {p.host}
                      </div>
                    </div>
                    <div className="w-40 shrink-0">
                      <Select<Choice>
                        aria-label={`Agent access to ${p.name}`}
                        size="sm"
                        value={choice}
                        onChange={(v) => changeAccess(p.id, v)}
                        options={[
                          { value: 'default', label: `Default (${defaultAccess === 'read' ? 'read only' : 'no access'})` },
                          { value: 'none', label: 'No access' },
                          { value: 'read', label: 'Read only' },
                          {
                            value: 'ask',
                            label: 'Ask me',
                            description: production ? 'Not for production connections' : 'Read; you allow each change in FilePilot',
                            disabled: production,
                          },
                          {
                            value: 'write',
                            label: 'Read & write',
                            description: production ? 'Not for production connections' : 'Upload, edit, rename and delete',
                            disabled: production,
                          },
                        ]}
                      />
                    </div>
                  </div>
                  {effective(p.id, production) !== 'none' && (
                    <label className="flex items-center gap-2 pl-0.5 text-[11px] text-text-muted">
                      <FolderOpen size={11} className="shrink-0" />
                      <span className="shrink-0">Only inside</span>
                      <input
                        key={roots[p.id] ?? ''}
                        defaultValue={roots[p.id] ?? ''}
                        placeholder="the whole connection"
                        aria-label={`Folder agents are limited to on ${p.name}`}
                        spellCheck={false}
                        onBlur={(e) => changeRoot(p.id, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                        className="flex-1 min-w-0 h-6 px-2 rounded-md bg-surface-1 border border-border focus:border-brand-500/60 outline-none font-mono text-[11px] text-text-primary placeholder:text-text-muted placeholder:font-sans"
                      />
                    </label>
                  )}
                  </div>
                );
              })}
            </div>
          )}
        </SettingsSection>

        {/* Workflows */}
        <SettingsSection
          title="Workflows"
          description="Agents can run your workflows in FilePilot while it is open. Runs work as when you start them, test runs included. Workflows allowed to change production servers always ask."
        >
          <div className={settingsCard}>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-bold text-text-primary">New and unlisted workflows</div>
                <div className="text-[11px] text-text-muted">Running without asking is only ever chosen one workflow at a time.</div>
              </div>
              <div className="w-40 shrink-0">
                <Select
                  aria-label="Agent access for workflows without their own choice"
                  size="sm"
                  value={workflowDefault}
                  onChange={changeWorkflowDefault}
                  options={[
                    { value: 'ask', label: 'Ask me', description: 'You allow each run in FilePilot' },
                    { value: 'none', label: 'Hidden' },
                  ]}
                />
              </div>
            </div>
          </div>
          {sortedWorkflows.length === 0 ? (
            <p className="text-[11px] text-text-muted px-1">No workflows yet.</p>
          ) : (
            <div className={`${settingsCard} !space-y-0 divide-y divide-border !p-0`}>
              {sortedWorkflows.map((wf) => {
                const production = !!wf.allowProduction;
                const own = workflowAccess[wf.id];
                // Production stays "ask" whatever was chosen before it was allowed.
                const choice: RunAccess | 'default' = production && own === 'run' ? 'ask' : (own ?? 'default');
                return (
                  <div key={wf.id} className="flex items-center gap-3 px-4 py-2.5">
                    <WorkflowIcon size={13} className="text-text-muted shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                        <span className="truncate">{wf.name}</span>
                        {production && (
                          <span
                            className="shrink-0 inline-flex items-center gap-0.5 px-1 rounded text-[10px] font-bold text-accent-red bg-accent-red/10"
                            title="May change servers marked as production"
                          >
                            <ShieldAlert size={9} /> PROD
                          </span>
                        )}
                      </div>
                      {wf.description && <div className="text-[11px] text-text-muted truncate">{wf.description}</div>}
                    </div>
                    <div className="w-40 shrink-0">
                      <Select<RunAccess | 'default'>
                        aria-label={`Agent access to the workflow ${wf.name}`}
                        size="sm"
                        value={choice}
                        onChange={(v) => changeWorkflowAccess(wf.id, v)}
                        options={[
                          { value: 'default', label: `Default (${workflowDefault === 'ask' ? 'ask me' : 'hidden'})` },
                          { value: 'none', label: 'Hidden' },
                          { value: 'ask', label: 'Ask me', description: 'You allow each run in FilePilot' },
                          {
                            value: 'run',
                            label: 'Run without asking',
                            description: production ? 'Not for workflows that change production servers' : 'Agents start it when they need to',
                            disabled: production,
                          },
                        ]}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SettingsSection>

        {/* Local folders */}
        <SettingsSection
          title="Local folders"
          description="Agents can only download into and upload from these folders on this computer, and their sub-folders."
        >
          <div className={`${settingsCard} !space-y-0 !p-0 divide-y divide-border`}>
            {folders.length === 0 && (
              <p className="px-4 py-3 text-[11px] text-text-muted">None yet: agents can read files on servers but not copy them to or from this computer.</p>
            )}
            {folders.map((f) => (
              <div key={f} className="flex items-center gap-2 px-4 py-2">
                <FolderOpen size={13} className="text-text-muted shrink-0" />
                <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-text-primary" title={f}>
                  {f}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${f}`}
                  title="Remove"
                  onClick={() => changeFolders(folders.filter((x) => x !== f))}
                  className="p-1 rounded text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            <div className="px-4 py-2.5">
              <button
                type="button"
                onClick={addFolder}
                className="h-7 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer flex items-center gap-1.5"
              >
                <FolderPlus size={12} /> Add folder…
              </button>
            </div>
          </div>
        </SettingsSection>

        {/* Activity */}
        <SettingsSection title="Activity" description="What agents did with FilePilot, newest first. Changes can be undone for a week.">
          <div className={`${settingsCard} !space-y-0 !p-0`}>
            <div className="flex items-center justify-end gap-1 px-3 py-2 border-b border-border">
              <button
                type="button"
                onClick={loadActivity}
                className="h-7 px-2 rounded-lg text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer flex items-center gap-1"
              >
                <RefreshCw size={11} /> Refresh
              </button>
              <button
                type="button"
                disabled={activity.length === 0}
                onClick={async () => {
                  await invoke('mcp_clear_activity').catch((e) => toast(String(e), 'error'));
                  loadActivity();
                }}
                className="h-7 px-2 rounded-lg text-[11px] font-semibold text-text-secondary hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer flex items-center gap-1 disabled:opacity-40"
              >
                <Trash2 size={11} /> Clear
              </button>
            </div>
            {activity.length === 0 ? (
              <p className="px-4 py-6 text-center text-[11px] text-text-muted">Nothing yet.</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto divide-y divide-border">
                {activity.map((a, i) => (
                  <li key={`${a.time}-${i}`} className="flex items-start gap-2.5 px-4 py-2 text-[11px]">
                    {a.ok ? (
                      <CheckCircle2 size={12} className={`shrink-0 mt-0.5 ${WRITE_TOOLS.has(a.tool) ? 'text-amber-500' : 'text-accent-green'}`} />
                    ) : (
                      <XCircle size={12} className="shrink-0 mt-0.5 text-accent-red" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-text-primary">
                        <span className="font-semibold">{toolLabel(a.tool, a.ok)}</span>
                        {a.target && <span className="font-mono text-text-secondary"> {a.target}</span>}
                        {a.connection && <span className="text-text-muted"> on {a.connection}</span>}
                      </div>
                      {a.detail && <div className={`truncate ${a.ok ? 'text-text-muted' : 'text-accent-red'}`} title={a.detail}>{a.detail}</div>}
                    </div>
                    {a.undone ? (
                      <span className="shrink-0 self-center text-[10px] font-semibold text-text-muted">Undone</span>
                    ) : (
                      a.undo &&
                      a.id && (
                        <button
                          type="button"
                          disabled={undoing === a.id}
                          onClick={() => undo(a)}
                          title={undoText(a.undo)}
                          className="shrink-0 self-center h-6 px-2 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-secondary hover:text-text-primary cursor-pointer flex items-center gap-1 disabled:opacity-50"
                        >
                          {undoing === a.id ? <Loader2 size={10} className="animate-spin" /> : <Undo2 size={10} />} Undo
                        </button>
                      )
                    )}
                    <div className="shrink-0 text-right text-text-muted" title={new Date(a.time).toLocaleString()}>
                      <div>{timeAgo(a.time)}</div>
                      <div className="text-[10px] max-w-[120px] truncate">{a.client}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SettingsSection>
      </div>
    </div>
  );
}
