/**
 * What plugins add, wired into the app: their workflow steps, their
 * commands (right-click menu, palette) and file previews. Every file or SSH
 * call a plugin makes while one of these runs is checked against what that
 * run was given (pluginContributions.ts: grants).
 */
import { invoke } from '@tauri-apps/api/core';
import * as api from './tauri-api';
import { resolveConnection } from './macroSandbox';
import { registerStep, unregisterSteps, placeText, StopRun, type FieldSpec, type StepGroup, type StepDef } from './workflows/catalog';
import { commandGrants, readGrant, writeGrant, declaredPermissions, type Grant, type Grants, type Permission, type PluginCommand, type PluginStep, type PluginStepField, type Side } from './pluginContributions';
import type { PluginRuntime } from './pluginHost';
import type { Location } from './workflows/types';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction, webUrlFor } from './connectionMeta';
import { describeChanges } from './changedFiles';
import { askPerson, cleanOutcome, endRun, reportProgress, runStopped, startRun, type PluginOutcome } from './pluginUi';
import { connectionDetails, launchArgs, launchConnection, platformName, programConsent } from './pluginPrograms';
import { cleanDiff, confirmGitChange, folderInfo, useTextDiffStore, within, type FolderContext } from './pluginFolders';
import { useFileSystemStore } from '../stores/fileSystemStore';

export interface PluginInfo {
  id: string;
  name: string;
  permissions?: string[];
  protocol?: { scheme: string; name?: string };
  contributes?: { commands?: PluginCommand[] };
}

/** Running plugins and their manifests (set by the plugin store). */
let lookup: (id: string) => { runtime: PluginRuntime; manifest: PluginInfo } | undefined = () => undefined;
let logTo: (pluginId: string, level: string, message: string) => void = () => {};

export function connectBridge(
  find: typeof lookup,
  log: typeof logTo
) {
  lookup = find;
  logTo = log;
}

// ── One run of a step or command ──────────────────────────────────────────

interface Invocation {
  pluginId: string;
  grants: Grants;
  /** A person started it: FilePilot may ask (SSH consent). */
  interactive: boolean;
  /** May change production servers (workflows: their setting; commands: asked first). */
  allowProduction: boolean;
  log: (line: string) => void;
  /** A command run: its progress card (and Stop) have this id. */
  runId?: string;
  /** A workflow step: stopped with the run. */
  signal?: AbortSignal;
  /** When progress was last written to the log (steps). */
  lastProgressLog?: number;
  /** The person cancelled a question the command asked. */
  askCancelled?: boolean;
  /** A command run on a server: that connection (its website may be asked for; programs get its password or key). */
  connectionId?: string;
  /** A bar, panel or tab shown for a folder (a Git repository): that folder. */
  folder?: FolderContext;
}

/** The pane beside the one a command runs in: its connection (null: this computer) and folder. */
export interface OtherPane {
  connectionId: string | null;
  path: string;
}

const stopped = (inv: Invocation) => (inv.runId ? runStopped(inv.runId) : !!inv.signal?.aborted);

const invocations = new Map<string, Invocation>();
let invocationSeq = 0;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const has = (pluginId: string, p: Permission) => declaredPermissions(lookup(pluginId)?.manifest ?? {}).includes(p);

function profileOf(connectionId: string) {
  const s = useConnectionStore.getState();
  const profileId = s.sessions[connectionId]?.profileId;
  return s.profiles.find((p) => p.id === profileId);
}

/** Calls a plugin makes from a step or command (FilePilotAPI ctx.*). */
export async function handleContextCall(pluginId: string, args: unknown[]): Promise<unknown> {
  const [invocationId, method, rest] = args as [string, string, unknown[]];
  const inv = invocations.get(String(invocationId));
  if (!inv || inv.pluginId !== pluginId) throw new Error('This run has ended');
  const a = Array.isArray(rest) ? rest : [];
  const name = lookup(pluginId)?.manifest.name ?? pluginId;
  const path = String(a[0] ?? '');
  // { pane: 'other' }: a path in the folder open in the other pane (commands with "otherPane").
  const side: Side = a[1] && typeof a[1] === 'object' && (a[1] as { pane?: unknown }).pane === 'other' ? 'other' : 'this';
  // After Stop, only logging and progress still answer.
  if (method !== 'log' && method !== 'progress' && stopped(inv)) throw new Error('Stopped');
  switch (method) {
    case 'ask': {
      if (!inv.runId || !inv.interactive) throw new Error(`${name} can only ask questions in a command you started (workflow steps have fields instead)`);
      const answer = await askPerson(pluginId, name, a[0]);
      if (answer === null) inv.askCancelled = true;
      return answer;
    }
    case 'askWebsite':
      if (!inv.runId || !inv.interactive) throw new Error(`${name} can only ask for a website in a command you started`);
      return askConnectionWebsite(inv, name, a[0]);
    case 'progress': {
      if (inv.runId) return reportProgress(inv.runId, a[0], a[1], a[2]);
      // A workflow step: a line in the run's log now and then.
      const now = Date.now();
      const text = String(a[2] ?? '').slice(0, 200);
      if (text && (!inv.lastProgressLog || now - inv.lastProgressLog > 2000)) {
        inv.lastProgressLog = now;
        const total = Number(a[1]) || 0;
        inv.log(total ? `${text} (${Number(a[0]) || 0} of ${total})` : text);
      }
      return !stopped(inv);
    }
    case 'log':
      inv.log(String(a[0] ?? '').slice(0, 2000));
      logTo(pluginId, 'info', String(a[0] ?? ''));
      return null;
    case 'readFile':
    case 'readText': {
      if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
      const grant = readGrant(inv.grants, path, side);
      if (!grant) throw new Error(`${name} may only read the files it was given, not ${path}`);
      const bytes = fromBase64(await api.readFileBinary(grant.connectionId, path));
      return method === 'readText' ? new TextDecoder().decode(bytes) : bytes;
    }
    case 'list': {
      if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
      const grant = readGrant(inv.grants, path, side);
      if (!grant || grant.kind === 'file') throw new Error(`${name} may only list the folders it was given, not ${path}`);
      const listing = grant.connectionId === 'local' ? await api.listLocalDirectory(path) : await api.listDirectory(grant.connectionId, path);
      return listing.entries
        .filter((e) => e.entry_type === 'file' || e.entry_type === 'directory')
        .map((e) => ({ name: e.name, path: e.path, isDir: e.entry_type === 'directory', size: e.size ?? 0 }));
    }
    case 'writeFile': {
      if (!has(pluginId, 'files:write')) throw new Error(`${name} has no permission to save files (it needs "files:write")`);
      const writeSide: Side = a[2] && typeof a[2] === 'object' && (a[2] as { pane?: unknown }).pane === 'other' ? 'other' : 'this';
      const grant = writeGrant(inv.grants, path, writeSide);
      if (!grant) throw new Error(`${name} may only save files next to the files it was given, not ${path}`);
      const prod = grant.connectionId !== 'local' ? profileOf(grant.connectionId) : undefined;
      if (prod && isProduction(prod) && !inv.allowProduction) throw new Error(`${prod.name} is a production server: ${name} may not change it here`);
      const data = a[1] instanceof Uint8Array ? a[1] : new TextEncoder().encode(String(a[1] ?? ''));
      await invoke('write_file_binary', { connectionId: grant.connectionId, path, contentBase64: toBase64(data) });
      inv.log(`Saved ${path}`);
      return null;
    }
    // A file or folder the person picks: the plugin may use it in this run, like a file it was run on.
    case 'pickFile':
    case 'pickFolder': {
      if (!inv.interactive) throw new Error(`${name} can only ask for a file while someone uses it (a panel or a command), not in a workflow step`);
      if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
      const o = (a[0] && typeof a[0] === 'object' ? a[0] : {}) as { title?: unknown; extensions?: unknown };
      const extensions = Array.isArray(o.extensions) ? o.extensions.map((x) => String(x).replace(/^\./, '')).filter(Boolean).slice(0, 20) : undefined;
      const picked = await invoke<string | null>('plugin_pick_path', { kind: method === 'pickFolder' ? 'folder' : 'file', title: o.title ? String(o.title).slice(0, 120) : null, name: null, extensions });
      if (!picked) return null;
      inv.grants.places.push({ connectionId: 'local', path: picked, kind: method === 'pickFolder' ? 'folder' : 'file' });
      return { path: picked, name: picked.split(/[\\/]/).pop() || picked };
    }
    case 'saveFile': {
      if (!inv.interactive) throw new Error(`${name} can only ask where to save while someone uses it (a panel or a command)`);
      if (!has(pluginId, 'files:write')) throw new Error(`${name} has no permission to save files (it needs "files:write")`);
      const o = (a[2] && typeof a[2] === 'object' ? a[2] : {}) as { title?: unknown; extensions?: unknown };
      const extensions = Array.isArray(o.extensions) ? o.extensions.map((x) => String(x).replace(/^\./, '')).filter(Boolean).slice(0, 20) : undefined;
      const to = await invoke<string | null>('plugin_pick_path', { kind: 'save', title: o.title ? String(o.title).slice(0, 120) : null, name: String(a[0] ?? '').slice(0, 200) || null, extensions });
      if (!to) return null;
      const data = a[1] instanceof Uint8Array ? a[1] : new TextEncoder().encode(String(a[1] ?? ''));
      await invoke('write_file_binary', { connectionId: 'local', path: to, contentBase64: toBase64(data) });
      inv.log(`Saved ${to}`);
      return { path: to, name: to.split(/[\\/]/).pop() || to };
    }
    case 'localCopy': {
      if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
      const grant = readGrant(inv.grants, path, side);
      if (!grant) throw new Error(`${name} may only use the files it was given, not ${path}`);
      return grant.connectionId === 'local' ? path : api.localCopy(grant.connectionId, path);
    }
    case 'findProgram': {
      if (!has(pluginId, 'programs')) throw new Error(`${name} has no permission to open programs (it needs "programs")`);
      const candidates = (Array.isArray(a[0]) ? a[0] : [a[0]]).map((c) => String(c ?? '')).filter(Boolean);
      const found = await api.findProgram(candidates);
      return found ? { path: found.path, name: found.name } : null;
    }
    case 'launch': {
      if (!has(pluginId, 'programs')) throw new Error(`${name} has no permission to open programs (it needs "programs")`);
      const program = await api.programInfo(path);
      if (!program) throw new Error(`${path || 'That program'} is not on this computer`);
      const connection = inv.connectionId ?? inv.grants.sshServer;
      const { args, shown } = launchArgs(a[1], connection);
      const o = (a[2] && typeof a[2] === 'object' ? a[2] : {}) as { wait?: unknown; timeout?: unknown; cwd?: unknown; keepFiles?: unknown };
      let cwd: string | undefined;
      if (typeof o.cwd === 'string' && o.cwd) {
        const grant = readGrant(inv.grants, o.cwd, 'this') ?? readGrant(inv.grants, o.cwd, 'other');
        if (!grant || grant.connectionId !== 'local' || grant.kind !== 'folder') throw new Error(`${name} may only start programs in a folder on this computer it was given`);
        cwd = o.cwd;
      }
      await programConsent(pluginId, name, program, shown, inv.interactive);
      inv.log(`Opening ${program.name}`);
      // Only when it hands over a password or key: the backend finds them from this.
      const secret = args.some((x) => x.kind === 'password' || x.kind === 'key' || (x.kind === 'tempFile' && x.keyFormat));
      const out = await api.launchProgram(program.path, args, {
        connection: secret ? launchConnection(connection) : null,
        cwd,
        wait: o.wait === true,
        timeoutSecs: Number(o.timeout) || undefined,
        keepFilesSecs: Number(o.keepFiles) || undefined,
      });
      return out ? { code: out.code, stdout: out.stdout, stderr: out.stderr } : null;
    }
    case 'git': {
      if (!has(pluginId, 'git')) throw new Error(`${name} has no permission to run git (it needs "git")`);
      const args = (Array.isArray(a[0]) ? a[0] : []).map((x) => String(x));
      const o = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as { cwd?: unknown; pane?: unknown };
      // In the folder given: the run's folder (a Git repository), else a folder or a file's folder it was given.
      const wanted = typeof o.cwd === 'string' && o.cwd ? o.cwd : inv.folder?.root;
      const place = (() => {
        if (!wanted) {
          const first = inv.grants.places.find((g) => (g.side ?? 'this') === 'this');
          if (!first) return null;
          const dir = first.kind === 'folder' ? first.path : first.path.replace(/[\\/][^\\/]*$/, '') || '/';
          return { connectionId: first.connectionId, cwd: dir };
        }
        const side = o.pane === 'other' ? 'other' : 'this';
        const grant = inv.grants.places.find(
          (g) => (g.side ?? 'this') === side && (g.kind === 'folder' ? within(g.path, wanted) : within(g.path.replace(/[\\/][^\\/]*$/, '') || '/', wanted) || within(wanted, g.path)),
        );
        return grant ? { connectionId: grant.connectionId, cwd: wanted } : null;
      })();
      if (!place) throw new Error(`${name} may only run git in folders it was given`);
      const kind = await api.gitCommandKind(args);
      const remote = place.connectionId !== 'local' ? place.connectionId : null;
      if (kind === 'change') {
        // In a workflow, the step you added is the consent (the run's log lists the command);
        // elsewhere the person confirms each command.
        if (inv.signal) inv.log(`Changes the repository: git ${args.join(' ')}`);
        else if (!inv.interactive) throw new Error(`${name} may only change a repository when you are there to confirm it`);
        else await confirmGitChange(name, args, place.cwd, remote);
      }
      if (!remote) {
        inv.log(`git ${args.join(' ')}`);
        return api.runGit(place.cwd, args);
      }
      await sshConsent(pluginId, name, remote, inv.interactive);
      const credentials = useConnectionStore.getState().sshCredentials(remote);
      if (!credentials) throw new Error('Git runs on servers over SSH: this is not an SFTP connection');
      inv.log(`git ${args.join(' ')} (on the server)`);
      return api.runGitRemote(credentials, place.cwd, args);
    }
    case 'showDiff': {
      if (!inv.interactive) throw new Error(`${name} can only show a comparison while you are there`);
      useTextDiffStore.getState().show(cleanDiff(a[0], name));
      return null;
    }
    case 'openTab': {
      const panelId = String(a[0] ?? '');
      const manifest = lookup(pluginId)?.manifest as (PluginInfo & { panels?: { id: string; title: string }[] }) | undefined;
      const panel = manifest?.panels?.find((p) => p.id === panelId);
      if (!panel) throw new Error(`${name} has no panel “${panelId}” (manifest "panels")`);
      const o = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as { title?: unknown; state?: unknown; folder?: unknown; server?: unknown };
      // For a folder it was given: its own, or a folder above what it was given (a repository's top).
      let folder = inv.folder;
      if (typeof o.folder === 'string' && o.folder) {
        const grant = inv.grants.places.find((g) => (g.side ?? 'this') === 'this' && (within(o.folder as string, g.path) || within(g.path, o.folder as string)));
        if (!grant) throw new Error(`${name} may only open a tab for a folder it was given`);
        folder = { root: o.folder, path: o.folder, connectionId: grant.connectionId === 'local' ? null : grant.connectionId, pane: grant.connectionId === 'local' ? 'local' : 'remote' };
      }
      const state = o.state === undefined ? null : JSON.parse(JSON.stringify(o.state));
      if (JSON.stringify(state ?? null).length > 64 * 1024) throw new Error('openTab: the state is limited to 64 KB');
      // { server: true }: the tab stays with the server this runs for (e.g. a container's log).
      const server = o.server === true && !folder ? inv.grants.sshServer : undefined;
      if (o.server === true && !server) throw new Error(`${name} has no server here to open a tab for`);
      useFileSystemStore.getState().addPluginPanelTab(pluginId, panelId, String(o.title ?? panel.title).slice(0, 80), folder ? { folder, state } : server ? { folder: null, state, server } : { folder: null, state });
      return null;
    }
    case 'openConnection': {
      // The plugin's connection type in a file tab, through the server this runs for (a container's files).
      if (!has(pluginId, 'ssh')) throw new Error(`${name} has no permission to work on servers (it needs "ssh")`);
      if (!inv.interactive) throw new Error(`${name} can only open a connection while you are there`);
      const scheme = lookup(pluginId)?.manifest.protocol?.scheme;
      if (!scheme) throw new Error(`${name} has no connection type (manifest "protocol")`);
      const server = inv.grants.sshServer;
      if (!server) throw new Error(`${name} has no server here to open a connection through`);
      const profile = profileOf(server);
      if (profile && isProduction(profile) && !inv.allowProduction) throw new Error(`${profile.name} is a production server: ${name} may not open connections through it here`);
      await sshConsent(pluginId, name, server, true);
      const { openPluginConnection } = await import('./pluginConnections');
      await openPluginConnection(pluginId, name, scheme, server, a[0]);
      return null;
    }
    case 'openDatabase': {
      if (!has(pluginId, 'database')) throw new Error(`${name} has no permission to open databases (it needs "database")`);
      const spec = (a[0] && typeof a[0] === 'object' ? a[0] : {}) as Record<string, unknown>;
      const { openDatabase } = await import('./pluginDatabase');
      // A SQLite file this run was given (a command on the file).
      let given: { connection: string | null; path: string } | undefined;
      if (String(spec.engine).toLowerCase() === 'sqlite' && typeof spec.file === 'string') {
        const grant = readGrant(inv.grants, spec.file, 'this');
        if (grant && grant.kind === 'file') {
          const profileId = grant.connectionId === 'local' ? null : (useConnectionStore.getState().sessions[grant.connectionId]?.profileId ?? null);
          if (grant.connectionId === 'local' || profileId) {
            given = { connection: profileId, path: spec.file };
            spec.connection = profileId;
          }
        }
      }
      return openDatabase(pluginId, name, spec, given);
    }
    case 'dumpDatabase':
    case 'exportRows': {
      if (!has(pluginId, 'database')) throw new Error(`${name} has no permission to open databases (it needs "database")`);
      if (!has(pluginId, 'files:write')) throw new Error(`${name} has no permission to save files (it needs "files:write")`);
      const handle = String(a[0] ?? '');
      const o = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as Record<string, unknown>;
      const to = String(o.to ?? '');
      // Only a file on this computer, in a folder this run was given.
      const grant = writeGrant(inv.grants, to, 'this');
      if (!grant || grant.connectionId !== 'local') throw new Error(`${name} may only save into a folder on this computer it was given, not ${to}`);
      if (!/\.(sql|sql\.gz|gz|csv|json)$/i.test(to)) throw new Error('Save as .sql, .sql.gz, .csv or .json');
      const { writeDatabaseFile } = await import('./pluginDatabase');
      const r = await writeDatabaseFile(pluginId, method === 'dumpDatabase' ? 'dump' : 'export', handle, to, o);
      inv.log(`Saved ${to}`);
      return r;
    }
    case 'importDatabase':
    case 'copyDatabase': {
      // Workflow steps only: the workflow is the consent, so nothing is asked.
      if (!has(pluginId, 'database')) throw new Error(`${name} has no permission to open databases (it needs "database")`);
      if (!inv.signal) throw new Error(`${name}: ${method} works in workflow steps; elsewhere use FilePilotAPI.db.${method === 'importDatabase' ? 'import' : 'copy'}, which asks first`);
      const handle = String(a[0] ?? '');
      let arg: string;
      let o: Record<string, unknown>;
      if (method === 'importDatabase') {
        if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
        o = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as Record<string, unknown>;
        arg = String(o.from ?? '');
        // Only a file on this computer this run was given (e.g. a backup an earlier step made).
        const grant = readGrant(inv.grants, arg, 'this');
        if (!grant || grant.connectionId !== 'local') throw new Error(`${name} may only run a file on this computer it was given, not ${arg}`);
        if (!/\.(sql|sql\.gz|gz)$/i.test(arg)) throw new Error('Give a .sql or .sql.gz file');
      } else {
        arg = String(a[1] ?? '');
        o = (a[2] && typeof a[2] === 'object' ? a[2] : {}) as Record<string, unknown>;
      }
      const { stepDatabaseChange } = await import('./pluginDatabase');
      const r = await stepDatabaseChange(pluginId, method === 'importDatabase' ? 'import' : 'copy', handle, arg, o, inv.allowProduction);
      inv.log(method === 'importDatabase' ? `Ran ${arg}` : 'Copied the database');
      return r;
    }
    case 'openMongo': {
      if (!has(pluginId, 'database')) throw new Error(`${name} has no permission to open databases (it needs "database")`);
      const { openMongo } = await import('./pluginMongo');
      return openMongo(pluginId, name, a[0]);
    }
    case 'mongoStep': {
      if (!has(pluginId, 'database')) throw new Error(`${name} has no permission to open databases (it needs "database")`);
      const kind = String(a[0]) as 'backup' | 'export' | 'restore' | 'import' | 'copy';
      if (!['backup', 'export', 'restore', 'import', 'copy'].includes(kind)) throw new Error('Unknown MongoDB step');
      const handle = String(a[1] ?? '');
      const o = (a[2] && typeof a[2] === 'object' ? a[2] : {}) as Record<string, unknown>;
      if (kind === 'backup' || kind === 'export') {
        if (!has(pluginId, 'files:write')) throw new Error(`${name} has no permission to save files (it needs "files:write")`);
        const to = String(o.to ?? '');
        // Only a file on this computer, in a folder this run was given.
        const grant = writeGrant(inv.grants, to, 'this');
        if (!grant || grant.connectionId !== 'local') throw new Error(`${name} may only save into a folder on this computer it was given, not ${to}`);
        if (!/\.(mongo\.gz|gz|json|jsonl|csv)$/i.test(to)) throw new Error('Save as .mongo.gz, .json, .jsonl or .csv');
      } else {
        // Workflow steps only: the workflow is the consent, so nothing is asked.
        if (!inv.signal) throw new Error(`${name}: mongo${kind[0].toUpperCase()}${kind.slice(1)} works in workflow steps; elsewhere use FilePilotAPI.mongo, which asks first`);
        if (kind !== 'copy') {
          if (!has(pluginId, 'files:read')) throw new Error(`${name} has no permission to read files (it needs "files:read")`);
          const fromFile = String(o.from ?? '');
          const grant = readGrant(inv.grants, fromFile, 'this');
          if (!grant || grant.connectionId !== 'local') throw new Error(`${name} may only read a file on this computer it was given, not ${fromFile}`);
        }
      }
      const { stepMongo } = await import('./pluginMongo');
      const r = await stepMongo(pluginId, kind, handle, o, inv.allowProduction);
      inv.log(kind === 'backup' || kind === 'export' ? `Saved ${String(o.to ?? '')}` : kind === 'copy' ? 'Copied into the other database' : `Put ${String(o.from ?? '')} in`);
      return r;
    }
    case 'openFolder': {
      // A folder of the server this runs for, shown in the file pane (e.g. a container's data).
      if (!has(pluginId, 'ssh')) throw new Error(`${name} has no permission to work on servers (it needs "ssh")`);
      if (!inv.interactive) throw new Error(`${name} can only open a folder while you are there`);
      const server = inv.grants.sshServer;
      if (!server) throw new Error(`${name} has no server here to open a folder on`);
      const folderPath = String(a[0] ?? '');
      if (!folderPath.startsWith('/') || folderPath.includes('\0')) throw new Error('openFolder: give a full path on the server, e.g. /var/www');
      const fs = useFileSystemStore.getState();
      const front = fs.tabs.find((t) => t.id === fs.activeTabId);
      if (front?.connectionId !== server || (front.type ?? 'file-browser') !== 'file-browser') {
        const tab = fs.tabs.find((t) => t.connectionId === server && (t.type ?? 'file-browser') === 'file-browser');
        if (tab) fs.setActiveTabId(tab.id);
        else fs.addTab(undefined, server);
      }
      await useFileSystemStore.getState().navigateRemote(server, folderPath);
      return null;
    }
    case 'terminal': {
      if (!has(pluginId, 'ssh')) throw new Error(`${name} has no permission to run SSH commands (it needs "ssh")`);
      if (!inv.interactive) throw new Error(`${name} can only open a terminal while you are there`);
      const server = inv.grants.sshServer;
      if (!server) throw new Error(`${name} was given no server to open a terminal on`);
      await sshConsent(pluginId, name, server, true);
      const credentials = useConnectionStore.getState().sshCredentials(server);
      if (!credentials) throw new Error('That server is not an SFTP (SSH) connection');
      const command = String(a[0] ?? '');
      if (!command.trim() || command.includes('\n') || command.includes('\r')) throw new Error('terminal(): give one command line');
      const o = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as { title?: unknown };
      inv.log(`Terminal: $ ${command}`);
      const { runInTerminal } = await import('./terminalHere');
      runInTerminal({ title: String(o.title ?? name).slice(0, 60), command, credentials });
      return null;
    }
    case 'ssh': {
      if (!has(pluginId, 'ssh')) throw new Error(`${name} has no permission to run SSH commands (it needs "ssh")`);
      const server = inv.grants.sshServer;
      if (!server) throw new Error(`${name} was given no server to run commands on`);
      const profile = profileOf(server);
      if (profile && isProduction(profile) && !inv.allowProduction) throw new Error(`${profile.name} is a production server: ${name} may not run commands on it here`);
      await sshConsent(pluginId, name, server, inv.interactive);
      const credentials = useConnectionStore.getState().sshCredentials(server);
      if (!credentials) throw new Error('That server is not an SFTP (SSH) connection');
      const command = String(a[0] ?? '');
      inv.log(`$ ${command}`);
      return api.executeSshCommand(credentials, command);
    }
    default:
      throw new Error(`Unknown call ctx.${method}`);
  }
}

/** A connection's website, as plugins see it: its address and the server folder it is served from. */
export interface PluginWebsite {
  url: string;
  root: string;
}

function websiteOf(connectionId: string): PluginWebsite | null {
  const profile = profileOf(connectionId);
  const url = profile?.options?.ui_web_url?.trim();
  return url && /^https?:\/\//i.test(url) ? { url, root: profile?.options?.ui_web_root?.trim() || '/' } : null;
}

/**
 * FilePilot's own question: the website of the command's connection, saved
 * in that connection's settings (Open in Browser uses it too). A plugin may
 * suggest values, never save them by itself.
 */
async function askConnectionWebsite(inv: Invocation, pluginName: string, raw: unknown): Promise<PluginWebsite | null> {
  const profile = inv.connectionId ? profileOf(inv.connectionId) : undefined;
  if (!profile) throw new Error('Only a saved connection has a website (files on this computer have none)');
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const current = websiteOf(inv.connectionId!);
  const suggestedUrl = typeof s.url === 'string' && /^https?:\/\/\S+$/i.test(s.url) ? s.url : '';
  const suggestedRoot = typeof s.root === 'string' && s.root.startsWith('/') ? s.root : '';
  const answer = await askPerson(inv.pluginId, pluginName, {
    title: `Website of ${profile.name}`,
    message: `${pluginName} needs to know which website this connection serves. FilePilot saves it in the connection's settings, where Open in Browser uses it too.`,
    submit: 'Save',
    fields: [
      { key: 'url', label: 'Website address', placeholder: 'https://example.com', default: current?.url || suggestedUrl, required: true },
      { key: 'root', label: 'Server folder it is served from', placeholder: '/public_html', default: current?.root || suggestedRoot || '/', required: true, help: 'The folder with the site’s index.html or index.php.' },
    ],
  });
  if (!answer) {
    inv.askCancelled = true;
    return null;
  }
  const url = String(answer.url || '').trim().replace(/\/+$/, '');
  const root = '/' + String(answer.root || '/').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!/^https?:\/\/[^/\s]+/i.test(url)) throw new Error('The website address starts with https://');
  await useConnectionStore.getState().updateProfile({ ...profile, options: { ...(profile.options ?? {}), ui_web_url: url, ui_web_root: root } });
  inv.log(`Website of ${profile.name} set to ${url} (folder ${root})`);
  return { url, root };
}

/** A plugin runs SSH commands on a server only after you allowed it once. */
export async function sshConsent(pluginId: string, name: string, server: string, interactive: boolean) {
  const profile = profileOf(server);
  // Not under plugin:<id>: (a plugin can save its own settings there).
  const key = `plugin-consent:${pluginId}:ssh-ok:${profile?.id ?? useConnectionStore.getState().sessions[server]?.info.host ?? server}`;
  if ((await api.getSetting(key).catch(() => null)) === 'true') return;
  const where = profile?.name ?? 'this server';
  if (!interactive) throw new Error(`${name} has not been allowed to run commands on ${where} yet: run it once by hand to allow it`);
  const ok = await useModalStore
    .getState()
    .confirm('Allow SSH commands?', `“${name}” wants to run commands on ${where} over SSH. Allow it for this plugin from now on?`, { confirmLabel: 'Allow' });
  if (!ok) throw new Error(`You did not allow ${name} to run commands on ${where}`);
  await api.saveSetting(key, 'true');
}

/**
 * A bar, panel or tab of a plugin shown for a folder: what it may use while
 * it is drawn or a button of it runs (read in the folder, git there).
 */
export function runInFolder<T>(
  pluginId: string,
  folder: FolderContext | null,
  run: (invocation: string, info: ReturnType<typeof folderInfo> | null, connection: PanelConnection | null) => Promise<T>,
  server?: string | null,
  /** More it may read: files dropped on the panel, or picked there. */
  extra: Grant[] = [],
): Promise<T> {
  const conn = folder?.connectionId ?? 'local';
  // A panel that follows a server (no folder): SSH commands there, no files.
  const sshServer = folder?.connectionId ?? server ?? undefined;
  const inv: Invocation = {
    pluginId,
    grants: { places: [...(folder ? [{ connectionId: conn, path: folder.root, kind: 'folder' as const }] : []), ...extra.map((g) => ({ connectionId: g.connectionId, path: g.path, kind: g.kind }))], sshServer },
    interactive: true,
    allowProduction: false,
    log: (line) => logTo(pluginId, 'info', line),
    connectionId: sshServer,
    folder: folder ?? undefined,
  };
  return withInvocation(inv, (id) => run(id, folder ? folderInfo(folder) : null, sshServer ? panelConnection(sshServer) : null));
}

/** The server a panel is shown for, as the plugin sees it (its name, never its address). */
export interface PanelConnection {
  id: string | null;
  name: string;
  production: boolean;
}

function panelConnection(connectionId: string): PanelConnection {
  const profile = profileOf(connectionId);
  const session = useConnectionStore.getState().sessions[connectionId];
  return { id: profile?.id ?? null, name: profile?.name ?? session?.info.host ?? connectionId, production: !!(profile && isProduction(profile)) };
}

async function withInvocation<T>(inv: Invocation, run: (id: string) => Promise<T>): Promise<T> {
  const id = `inv-${++invocationSeq}-${Date.now().toString(36)}`;
  invocations.set(id, inv);
  try {
    return await run(id);
  } finally {
    invocations.delete(id);
  }
}

// ── Workflow steps ────────────────────────────────────────────────────────

const GROUPS: StepGroup[] = ['Files', 'Find', 'Logic', 'Server', 'Messages', 'Advanced', 'Plugins'];

function toField(f: PluginStepField): FieldSpec {
  const base = { key: f.key, label: f.label, help: f.help };
  switch (f.type) {
    case 'location':
      return { ...base, type: 'location', pick: f.pick ?? 'any' };
    case 'textarea':
      return { ...base, type: 'textarea', placeholder: f.placeholder, tokens: true, default: f.default as string | undefined };
    case 'number':
      return { ...base, type: 'number', default: f.default as number | undefined, optional: !f.required };
    case 'select':
      return { ...base, type: 'select', options: f.options ?? [], default: f.default as string | undefined };
    case 'toggle':
      return { ...base, type: 'toggle', default: !!f.default };
    case 'secret':
      return { ...base, type: 'secret' };
    case 'connection':
      return { ...base, type: 'connection', sshOnly: f.sshOnly };
    default:
      return { ...base, type: 'text', placeholder: f.placeholder, tokens: true, required: f.required, default: f.default as string | undefined };
  }
}

export const pluginStepKind = (pluginId: string, stepId: string) => `plugin:${pluginId}/${stepId}`;

/** A workflow step from a plugin, run in the plugin. */
export function pluginStepDef(plugin: PluginInfo, step: PluginStep): StepDef {
  const fields = (step.fields ?? []).map(toField);
  const group = (GROUPS as string[]).includes(step.group ?? '') ? (step.group as StepGroup) : 'Plugins';
  return {
    kind: pluginStepKind(plugin.id, step.id),
    group,
    title: step.title,
    description: `${step.description ?? ''}${step.description ? ' ' : ''}(From the plugin ${plugin.name}.)`,
    icon: step.icon ?? 'Puzzle',
    fields,
    changes: step.changes !== false,
    outputs: (step.outputs ?? []).map((o) => ({ key: o.key, label: o.label })),
    summary: (p, names) =>
      step.summary
        ? step.summary.replace(/\{(\w+)\}/g, (_whole, key: string) => {
            const field = step.fields?.find((f) => f.key === key);
            const v = p[key];
            if (v === undefined || v === null || v === '') return '…';
            if (field?.type === 'location') return placeText(v, names);
            if (field?.type === 'connection') return names.connection(String(v));
            if (field?.type === 'secret') return '••••';
            return String(v);
          })
        : step.title,
    async run(p, ctx) {
      const found = lookup(plugin.id);
      if (!found) throw new Error(`The plugin ${plugin.name} is not running`);
      const grants: Grants = { places: [] };
      const values: Record<string, unknown> = {};
      for (const f of step.fields ?? []) {
        const v = p[f.key];
        if (f.type === 'location' && v) {
          const loc = v as Location;
          const path = ctx.fill(loc.path);
          const connectionId = await resolveConnection(ctx.where(loc));
          // "any": the plugin may read it, and save next to it or in it.
          if (f.pick !== 'folder') grants.places.push({ connectionId, path, kind: 'file' });
          if (f.pick !== 'file') grants.places.push({ connectionId, path, kind: 'folder' });
          values[f.key] = { path, server: connectionId === 'local' ? null : (profileOf(connectionId)?.name ?? connectionId) };
        } else if (f.type === 'connection' && v) {
          const connectionId = await resolveConnection(ctx.where(String(v)));
          if (connectionId !== 'local') grants.sshServer ??= connectionId;
          values[f.key] = connectionId === 'local' ? null : (profileOf(connectionId)?.name ?? connectionId);
        } else if ((f.type === 'text' || f.type === 'textarea' || !f.type) && typeof v === 'string') {
          values[f.key] = ctx.fill(v);
        } else {
          values[f.key] = v ?? null;
        }
      }
      if (ctx.testRun && step.changes !== false) {
        ctx.log(`[test run] Would run “${step.title}” (${plugin.name})`);
        return { message: 'Would run it (test run)' };
      }
      if (ctx.signal.aborted) throw new StopRun('stopped', 'Stopped');
      const r = await withInvocation(
        { pluginId: plugin.id, grants, interactive: ctx.interactive, allowProduction: !!ctx.workflow.allowProduction, log: ctx.log, signal: ctx.signal },
        (invocation) =>
          found.runtime.request('step_run', {
            id: step.id,
            params: values,
            invocation,
            testRun: ctx.testRun,
            // May it change databases and files of servers marked as production (the workflow's setting)?
            mayChangeProduction: !!ctx.workflow.allowProduction,
            // What earlier steps changed on servers: only for plugins that may know which files change.
            changed: has(plugin.id, 'uploads') ? describeChanges(ctx.changed ?? []) : [],
            platform: platformName(),
          })
      );
      const outcome = cleanOutcome(r);
      // Values for later steps: only those the manifest declares, as text.
      const given = r && typeof r === 'object' && (r as { values?: unknown }).values;
      if (given && typeof given === 'object') {
        for (const o of step.outputs ?? []) {
          const v = (given as Record<string, unknown>)[o.key];
          if (v !== undefined && v !== null) ctx.vars[o.key] = String(v).slice(0, 64 * 1024);
        }
      }
      // Figures and details go to the run's log, under the message.
      for (const s of outcome.stats ?? []) ctx.log(`${s.label}: ${s.value}`);
      for (const d of outcome.details ?? []) ctx.log(`${d.status === 'error' ? '✗ ' : d.status === 'warn' ? '! ' : ''}${d.text}`);
      const message = outcome.message ?? outcome.title;
      if (outcome.status === 'error') throw new Error(message || `${step.title} did not work`);
      return message ? { message } : undefined;
    },
  };
}

/** Add a plugin's steps to the workflow catalogue (and drop old ones). */
export function registerPluginSteps(plugin: PluginInfo, steps: PluginStep[]) {
  for (const s of steps) registerStep(pluginStepDef(plugin, s));
}

export function unregisterPluginSteps() {
  unregisterSteps((kind) => kind.startsWith('plugin:'));
}

// ── Commands ──────────────────────────────────────────────────────────────

export interface CommandFile {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
}

/**
 * Run a plugin command on files of one pane. `connectionId` is the pane's
 * connection (null: this computer). Resolves with the plugin's message.
 */
export async function runPluginCommand(pluginId: string, commandId: string, files: CommandFile[], connectionId: string | null): Promise<string | undefined> {
  const outcome = await runPluginCommandOutcome(pluginId, commandId, files, connectionId);
  return outcome?.message ?? outcome?.title;
}

/** Run a command; resolves with what it reported (undefined: not run, e.g. the production question was declined). */
export async function runPluginCommandOutcome(
  pluginId: string,
  commandId: string,
  files: CommandFile[],
  connectionId: string | null,
  otherPane?: OtherPane | null,
): Promise<PluginOutcome | undefined> {
  const found = lookup(pluginId);
  if (!found) throw new Error('The plugin is not running');
  const conn = connectionId ?? 'local';
  const cmd = found.manifest.contributes?.commands?.find((c) => c.id === commandId);
  const grants: Grants = {
    places: commandGrants(cmd, files, conn),
    sshServer: conn === 'local' ? undefined : conn,
  };
  const other = cmd?.otherPane && otherPane?.path ? otherPane : null;
  if (other) grants.places.push({ connectionId: other.connectionId ?? 'local', path: other.path, kind: 'folder', side: 'other' });
  // Changing a production server: say so first, as for your own changes.
  const profile = conn !== 'local' ? profileOf(conn) : undefined;
  const mayChange = has(pluginId, 'files:write') || has(pluginId, 'ssh');
  let allowProduction = false;
  if (profile && isProduction(profile) && mayChange) {
    allowProduction = await useModalStore
      .getState()
      .confirm('Production server', `${profile.name} is marked as production. Let “${found.manifest.name}” change it?`, { danger: true, confirmLabel: 'Go on' });
    if (!allowProduction) return undefined;
  }
  const server = conn === 'local' ? null : (profile?.name ?? conn);
  const runId = `run-${++invocationSeq}-${Date.now().toString(36)}`;
  const title = (found.manifest as { contributes?: { commands?: { id: string; title: string }[] } }).contributes?.commands?.find((c) => c.id === commandId)?.title ?? commandId;
  startRun({ id: runId, pluginId, pluginName: found.manifest.name, title });
  const inv: Invocation = {
    pluginId,
    grants,
    interactive: true,
    allowProduction,
    log: (line) => logTo(pluginId, 'info', line),
    runId,
    connectionId: conn === 'local' ? undefined : conn,
  };
  // The connection, its website, and each file's web address (when it has one).
  const programs = has(pluginId, 'programs');
  const connection =
    conn === 'local'
      ? null
      : {
          id: profile?.id ?? null,
          name: server,
          website: websiteOf(conn),
          production: !!(profile && isProduction(profile)),
          // Address and user name, for a program to connect: plugins that open programs only.
          ...(programs ? { details: await connectionDetails(conn) } : {}),
        };
  const otherProfile = other?.connectionId ? profileOf(other.connectionId) : undefined;
  const otherInfo = other
    ? {
        path: other.path,
        server: other.connectionId ? (otherProfile?.name ?? other.connectionId) : null,
        connection: other.connectionId
          ? { id: otherProfile?.id ?? null, name: otherProfile?.name ?? other.connectionId, website: websiteOf(other.connectionId), production: !!(otherProfile && isProduction(otherProfile)) }
          : null,
      }
    : null;
  const withUrls = files.map((f) => ({ ...f, url: profile ? webUrlFor(profile, f.path) : null }));
  try {
    const r = await withInvocation(inv, (invocation) => found.runtime.request('command_run', { id: commandId, invocation, files: withUrls, server, connection, otherPane: otherInfo, platform: platformName() }));
    const outcome = cleanOutcome(r);
    // Cancelled at its question and nothing to report: nothing to say either.
    if (inv.askCancelled && !outcome.message && !outcome.title) return undefined;
    return outcome;
  } finally {
    endRun(runId);
  }
}

// ── Previews ──────────────────────────────────────────────────────────────

/** Largest file a plugin preview gets. */
export const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;

export async function renderPluginPreview(
  pluginId: string,
  previewId: string,
  file: { name: string; path: string; size?: number },
  connectionId: string | null
): Promise<string> {
  const found = lookup(pluginId);
  if (!found) throw new Error('The plugin is not running');
  if (!has(pluginId, 'files:read')) throw new Error('This preview has no permission to read files');
  if ((file.size ?? 0) > PREVIEW_MAX_BYTES) throw new Error(`Files over ${PREVIEW_MAX_BYTES / 1024 / 1024} MB are not previewed`);
  const bytes = fromBase64(await api.readFileBinary(connectionId ?? 'local', file.path));
  return found.runtime.request('preview_render', { id: previewId, name: file.name, path: file.path, size: bytes.length, bytes }, [bytes.buffer]);
}
