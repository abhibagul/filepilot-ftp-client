/**
 * What plugins add to FilePilot (manifest "contributes") and what they may
 * touch while doing it (permissions and grants). No app state here, so it
 * can be tested on its own.
 */

// ── Permissions ───────────────────────────────────────────────────────────

export const PERMISSIONS = ['network', 'files:read', 'files:write', 'ssh', 'uploads', 'programs', 'proxy', 'git', 'database', 'sockets'] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** In plain words, as shown before installing. */
export const PERMISSION_TEXT: Record<Permission, { title: string; detail: string }> = {
  network: { title: 'Connect to the internet', detail: 'It can send and receive data on the internet (for example to an API).' },
  'files:read': { title: 'Read the files you run it on', detail: 'Only the files you select or a workflow step gives it, never others.' },
  'files:write': { title: 'Save files next to them', detail: 'It can create or replace files in the folders of those files.' },
  ssh: { title: 'Run commands on the server you run it on', detail: 'Over SSH, on that server only. FilePilot asks you once per server.' },
  uploads: { title: 'Know which files you upload, delete or rename', detail: 'After such changes on servers it learns the files’ paths, their server and web addresses (never their contents), e.g. to clear a cache.' },
  programs: {
    title: 'Open programs on this computer',
    detail:
      'Only programs you allow, each the first time it opens one. It learns the address and user name of the connection you run it on; FilePilot hands passwords and keys to the program itself, in files deleted soon after.',
  },
  git: {
    title: 'Read the Git history of folders you open',
    detail:
      'It runs git in Git folders you open or give it, on this computer and on SSH servers: history and changes freely; anything that changes a repository (pull, commit, checkout, push) only after you confirm the exact command.',
  },
  database: {
    title: 'Open databases',
    detail:
      'MySQL, MariaDB, PostgreSQL, SQLite and MongoDB databases you open in it: it reads and changes their data. It reaches a database through a saved SSH connection only after you allow that connection, and can then read the sites’ database settings there (wp-config.php, .env) to offer their databases. It opens SQLite files only when you choose them, and sees the database passwords you type into it; exports, backups and imports go to and from files you pick.',
  },
  sockets: {
    title: 'Connect to services on the network',
    detail:
      'It opens connections to services (any protocol: Redis, MQTT, your own app’s) and speaks to them itself. Internet addresses freely; one on this computer or your local network only after you allow that address, and a service only a server reaches only through a saved SSH connection you allow. It never gets your saved connections’ passwords.',
  },
  proxy: {
    title: 'Send your connections through a proxy',
    detail:
      'Connections you choose (or all) reach servers through a proxy it provides, such as Tor, so servers see its address instead of yours. It learns your saved connections’ names, never their addresses or passwords. FilePilot marks the connections that use it.',
  },
};

export function declaredPermissions(manifest: { permissions?: unknown }): Permission[] {
  return Array.isArray(manifest.permissions)
    ? manifest.permissions.filter((p): p is Permission => (PERMISSIONS as readonly string[]).includes(p as string))
    : [];
}

// ── Contributions ─────────────────────────────────────────────────────────

export type PluginFieldType = 'text' | 'textarea' | 'number' | 'select' | 'toggle' | 'secret' | 'location' | 'connection';

export interface PluginStepField {
  key: string;
  label: string;
  type: PluginFieldType;
  help?: string;
  placeholder?: string;
  default?: unknown;
  options?: { value: string; label: string }[];
  /** For location: what to pick. */
  pick?: 'file' | 'folder' | 'any';
  /** For connection: only SFTP/SSH servers. */
  sshOnly?: boolean;
  required?: boolean;
}

export interface PluginStep {
  id: string;
  title: string;
  description?: string;
  /** One of the step groups (Files, Find, Logic, Server, Messages, Advanced); default Plugins. */
  group?: string;
  icon?: string;
  /** How it reads, with {field} for values, e.g. "Clear the cache of {zone}". */
  summary?: string;
  fields?: PluginStepField[];
  /** Whether it changes something (default true): a test run then only says it would. */
  changes?: boolean;
  /** Values it gives later steps as {key}, e.g. [{ "key": "gitCommit", "label": "The commit after pulling" }]. */
  outputs?: { key: string; label: string }[];
}

export const COMMAND_PLACES = ['file-menu', 'palette', 'toolbar'] as const;
export type CommandPlace = (typeof COMMAND_PLACES)[number];
const PLACE_TEXT: Record<CommandPlace, string> = {
  'file-menu': 'the right-click menu of files',
  palette: 'the command palette',
  toolbar: 'the toolbar',
};

/** Where a command is offered. */
export const commandPlaces = (cmd: PluginCommand): CommandPlace[] => (cmd.where?.length ? cmd.where : ['file-menu']);

export interface PluginCommand {
  id: string;
  title: string;
  /** Where it is offered (default: the right-click menu). */
  where?: CommandPlace[];
  /** Only for files like these, e.g. "*.jpg, *.png" (default: any file). */
  files?: string;
  /** Also for folders. */
  folders?: boolean;
  /** Only when this many are chosen, e.g. 1 (one folder to open) or 2 (two files to compare). */
  count?: number;
  /** Its icon among the plugin's other commands (a name of the icons plugins may use). */
  icon?: string;
  /**
   * It also works on the folder around what you choose (e.g. a site's folder
   * when you right-click its wp-config.php): read, and with "files:write"
   * change, files there too. Said when installing.
   */
  parentFolder?: boolean;
  /**
   * Only on these places: "local" (this computer) and connection types such
   * as "sftp", "ftp", "s3" (default: everywhere).
   */
  on?: string[];
  /** Also in the menu of the folder you are in (right-click empty space), run on that folder. */
  here?: boolean;
  /** It also sees the folder open in the other pane (e.g. to compare a file with the one of the same name there). */
  otherPane?: boolean;
  /** A keyboard shortcut that runs it on what is selected, e.g. "Ctrl+Alt+D" (Ctrl or Alt and a key, or F1–F12; FilePilot's own keys come first). */
  shortcut?: string;
}

/**
 * A bar above the file list in folders that hold `has` (e.g. ".git"), or
 * are inside one. FilePilot looks for it itself: the plugin learns only of
 * those folders.
 */
export interface PluginFolderView {
  id: string;
  title: string;
  /** The name a folder (or one above it) holds, e.g. ".git". */
  has: string;
  /** Only on these places: "local", "sftp" (default: both). */
  on?: string[];
}

export interface PluginPreview {
  id: string;
  title?: string;
  /** e.g. ["csv", "tsv"] */
  extensions: string[];
}

export interface Contributions {
  steps?: PluginStep[];
  commands?: PluginCommand[];
  previews?: PluginPreview[];
  folderViews?: PluginFolderView[];
}

export interface ContributingManifest {
  id: string;
  name: string;
  permissions?: string[];
  protocol?: { scheme: string; name?: string };
  panels?: { id: string; title: string; folderView?: string }[];
  contributes?: Contributions;
}

const ID = /^[a-zA-Z0-9][\w.-]{0,63}$/;

/** Names FilePilot's own tokens use: plugin steps cannot give values under them. */
const RESERVED_TOKENS = ['date', 'time', 'datetime', 'weekday', 'item', 'input', 'workflow', 'archive', 'link', 'output', 'response', 'encrypted', 'file', 'path', 'folder', 'size', 'server', 'connection'];

/** Problems with what a manifest declares (the plugin is not loaded if any). */
export function checkContributions(m: ContributingManifest): string[] {
  const out: string[] = [];
  const c = m.contributes ?? {};
  const perms = declaredPermissions(m);
  for (const [kind, list] of [
    ['step', c.steps],
    ['command', c.commands],
    ['preview', c.previews],
  ] as const) {
    if (list !== undefined && !Array.isArray(list)) out.push(`contributes.${kind}s must be a list`);
    const seen = new Set<string>();
    for (const item of (Array.isArray(list) ? list : []) as { id?: string; title?: string }[]) {
      if (!item || typeof item.id !== 'string' || !ID.test(item.id)) out.push(`A ${kind} has no valid id (letters, digits, . _ -)`);
      else if (seen.has(item.id)) out.push(`Two ${kind}s are called “${item.id}”`);
      else seen.add(item.id);
      if (kind !== 'preview' && (!item?.title || typeof item.title !== 'string')) out.push(`The ${kind} “${item?.id}” has no title`);
    }
  }
  for (const cmd of Array.isArray(c.commands) ? c.commands : []) {
    if (cmd?.where !== undefined && (!Array.isArray(cmd.where) || cmd.where.some((w) => !(COMMAND_PLACES as readonly string[]).includes(w)))) {
      out.push(`The command “${cmd.id}” has an unknown place in "where" (use ${COMMAND_PLACES.map((p) => `"${p}"`).join(', ')})`);
    }
  }
  for (const cmd of Array.isArray(c.commands) ? c.commands : []) {
    if (cmd?.on !== undefined && (!Array.isArray(cmd.on) || cmd.on.some((o) => typeof o !== 'string' || !o))) {
      out.push(`The command “${cmd.id}” has a wrong "on" (a list such as ["sftp"] or ["local"])`);
    }
    if (cmd?.count !== undefined && (!Number.isInteger(cmd.count) || cmd.count < 1)) out.push(`The command “${cmd.id}” has a wrong "count" (a whole number, 1 or more)`);
  }
  for (const s of c.steps ?? []) {
    for (const o of Array.isArray(s.outputs) ? s.outputs : s.outputs === undefined ? [] : [null]) {
      if (!o || typeof o.key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(o.key) || !o.label) {
        out.push(`An output of the step “${s.id}” needs a key (letters and digits, e.g. "gitCommit") and a label`);
      } else if (RESERVED_TOKENS.includes(o.key)) {
        out.push(`The step “${s.id}” cannot give {${o.key}}: FilePilot uses that name`);
      }
    }
    for (const f of s.fields ?? []) {
      if (!f?.key || !f.label) out.push(`A field of the step “${s.id}” has no key or label`);
      if (!['text', 'textarea', 'number', 'select', 'toggle', 'secret', 'location', 'connection'].includes(f?.type)) out.push(`The field “${f?.key}” of “${s.id}” has an unknown type “${f?.type}”`);
    }
  }
  for (const p of c.previews ?? []) {
    if (!Array.isArray(p.extensions) || p.extensions.length === 0) out.push(`The preview “${p.id}” lists no file extensions`);
  }
  for (const v of Array.isArray(c.folderViews) ? c.folderViews : []) {
    if (!v || typeof v.id !== 'string' || !ID.test(v.id)) out.push('A folder view has no valid id (letters, digits, . _ -)');
    if (!v?.title) out.push(`The folder view “${v?.id}” has no title`);
    if (typeof v?.has !== 'string' || !/^[^/\\]{1,64}$/.test(v.has) || v.has === '..') out.push(`The folder view “${v?.id}” needs "has": a name such as ".git"`);
  }
  if (c.previews?.length && !perms.includes('files:read')) out.push('Previews read the file shown: add the "files:read" permission');
  return out;
}

/** What a plugin adds, in plain words (its permissions are listed apart). */
export function contributionAbilities(m: ContributingManifest): string[] {
  const out: string[] = [];
  const c = m.contributes ?? {};
  if (m.protocol) out.push(`Add ${m.protocol.name || m.protocol.scheme} connections (${m.protocol.scheme}://)`);
  for (const p of m.panels ?? []) out.push(`Add the “${p.title}” panel`);
  for (const s of c.steps ?? []) out.push(`Add the workflow step “${s.title}”`);
  for (const cmd of c.commands ?? []) {
    const places = commandPlaces(cmd).map((p) => PLACE_TEXT[p] ?? p);
    out.push(
      `Add “${cmd.title}” to ${places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places[places.length - 1]}` : places[0]}${
        cmd.parentFolder ? ' (it works on the folder around what you choose)' : ''
      }${cmd.otherPane ? ' (it also sees the folder open in the other pane)' : ''}`,
    );
  }
  for (const p of c.previews ?? []) out.push(`Show previews of ${p.extensions.map((e) => `.${e}`).join(', ')} files`);
  for (const v of c.folderViews ?? []) out.push(`Add “${v.title}” above the file list in folders with ${v.has}`);
  return out;
}

/** Is a command offered on this place ("local", or a connection type such as "sftp")? */
export function commandOn(cmd: Pick<PluginCommand, 'on'>, place: string | null | undefined): boolean {
  if (!cmd.on?.length || !place) return true;
  return cmd.on.some((o) => o.toLowerCase() === place.toLowerCase());
}

/** Does a command apply to these files (on this place, when it is given)? */
export function commandApplies(cmd: PluginCommand, files: { name: string; isDir: boolean }[], place?: string | null): boolean {
  if (files.length === 0) return false;
  if (!commandOn(cmd, place)) return false;
  if (typeof cmd.count === 'number' && cmd.count > 0 && files.length !== cmd.count) return false;
  const patterns = (cmd.files ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
  return files.every((f) => (f.isDir ? !!cmd.folders : patterns.length === 0 || patterns.some((re) => re.test(f.name))));
}

// ── Grants: what one run of a step or command may touch ───────────────────

/** A place a plugin was given: a file, or a folder (and what is in it). */
export interface Grant {
  /** 'local' or an open connection id. */
  connectionId: string;
  path: string;
  kind: 'file' | 'folder';
  /** The folder open in the other pane (commands with "otherPane"). */
  side?: 'other';
}

export type Side = 'this' | 'other';
const onSide = (g: Grant, side: Side) => (g.side ?? 'this') === side;

export interface Grants {
  places: Grant[];
  /** The server it may run SSH commands on (an open connection id). */
  sshServer?: string;
}

const norm = (p: string) => {
  const unified = p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  // Windows paths compare without case.
  return /^[a-zA-Z]:/.test(unified) ? unified.toLowerCase() : unified;
};

const parentOf = (p: string) => {
  const n = norm(p);
  const i = n.lastIndexOf('/');
  return i > 0 ? n.slice(0, i) : i === 0 ? '/' : n;
};

const within = (folder: string, path: string) => {
  const f = norm(folder);
  const p = norm(path);
  return p === f || p.startsWith(f.endsWith('/') ? f : `${f}/`);
};

/** No "..": a plugin can't climb out of what it was given. */
const safe = (path: string) => !path.split(/[/\\]/).includes('..');

/**
 * What a command run may touch: the files and folders it was given and, for
 * a command with "parentFolder", the folder each of them is in.
 */
export function commandGrants(cmd: Pick<PluginCommand, 'parentFolder'> | undefined, files: { path: string; isDir: boolean }[], connectionId: string): Grant[] {
  const places: Grant[] = files.map((f) => ({ connectionId, path: f.path, kind: f.isDir ? 'folder' : 'file' }));
  if (cmd?.parentFolder) {
    for (const f of files) {
      const parent = parentOf(f.path);
      // Never the top of a drive or server: that is everything.
      if (!parent || parent === '/' || /^[A-Za-z]:[\\/]?$/.test(parent) || parent === f.path) continue;
      if (!places.some((p) => p.kind === 'folder' && norm(p.path) === norm(parent))) places.push({ connectionId, path: parent, kind: 'folder' });
    }
  }
  return places;
}

/** The grant a read of `path` falls under, or null. */
export function readGrant(g: Grants, path: string, side: Side = 'this'): Grant | null {
  if (!safe(path)) return null;
  return g.places.find((p) => onSide(p, side) && (p.kind === 'file' ? norm(p.path) === norm(path) : within(p.path, path))) ?? null;
}

/** The grant a write of `path` falls under: in a given folder, or next to a given file. */
export function writeGrant(g: Grants, path: string, side: Side = 'this'): Grant | null {
  if (!safe(path)) return null;
  const folder = parentOf(path);
  return g.places.find((p) => onSide(p, side) && (p.kind === 'folder' ? within(p.path, path) : norm(parentOf(p.path)) === norm(folder))) ?? null;
}
