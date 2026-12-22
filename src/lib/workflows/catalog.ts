/**
 * Every workflow step, defined once: its fields, how it reads as a sentence,
 * and how it runs (and test-runs). The editor, the block library, the guide's
 * step reference and "Show as code" all come from here.
 */
import { runMacroInSandbox, describeRun, type createApi, type AutomationContext, type RunChange } from '../macroSandbox';
import { wildcardToRegExp } from '../automationRules';
import { allVars, itemVars } from './tokens';
import type { Location, Step, StepResult, StepStatus, Workflow, WorkflowRun } from './types';

export type StepGroup = 'Files' | 'Find' | 'Logic' | 'Server' | 'Messages' | 'Advanced' | 'Plugins';

export const STEP_GROUPS: { id: StepGroup; label: string; description: string }[] = [
  { id: 'Files', label: 'Files', description: 'Copy, sync, move, rename, delete, pack' },
  { id: 'Find', label: 'Find and repeat', description: 'Do something with each file that matches' },
  { id: 'Logic', label: 'Logic', description: 'Conditions, waiting, stopping' },
  { id: 'Server', label: 'Server and web', description: 'Commands over SSH, web addresses' },
  { id: 'Messages', label: 'Tell me', description: 'Notifications and chat messages' },
  { id: 'Advanced', label: 'Advanced', description: 'Your own JavaScript' },
  { id: 'Plugins', label: 'From plugins', description: 'Steps your installed plugins add' },
];

// ── Fields ────────────────────────────────────────────────────────────────

interface FieldBase {
  key: string;
  label: string;
  help?: string;
  /** Shown only when this returns true for the current values. */
  showIf?: (params: Record<string, unknown>) => boolean;
}

export type FieldSpec =
  | (FieldBase & { type: 'location'; pick: 'file' | 'folder' | 'any'; default?: Location })
  | (FieldBase & { type: 'text'; placeholder?: string; tokens?: boolean; required?: boolean; default?: string })
  | (FieldBase & { type: 'textarea'; placeholder?: string; tokens?: boolean; mono?: boolean; required?: boolean; default?: string })
  | (FieldBase & { type: 'number'; min?: number; max?: number; unit?: string; default?: number; optional?: boolean })
  | (FieldBase & { type: 'select'; options: { value: string; label: string }[]; default?: string })
  | (FieldBase & { type: 'toggle'; default?: boolean })
  | (FieldBase & { type: 'connection'; sshOnly?: boolean; default?: string })
  | (FieldBase & { type: 'secret'; default?: string })
  | (FieldBase & { type: 'workflow'; default?: string })
  | (FieldBase & { type: 'code'; default?: string });

// ── Running ───────────────────────────────────────────────────────────────

export type ScriptApi = ReturnType<typeof createApi>;

/** Ends the whole run: a Stop step, or a failure set to stop the workflow. */
export class StopRun extends Error {
  constructor(public status: 'success' | 'failed' | 'stopped', message: string) {
    super(message);
  }
}

export interface StepsOutcome {
  results: StepResult[];
  /** Worst status of the steps that ran. */
  status: StepStatus;
  message?: string;
}

export interface StepContext {
  fp: ScriptApi;
  testRun: boolean;
  /** Run by hand: a person is there to answer questions. */
  interactive: boolean;
  /** {token} values: the trigger's fields, item, input. */
  vars: Record<string, unknown>;
  fill(text: unknown): string;
  /** What `fp` calls take for a place: 'local', an open connection id or a saved connection id. */
  where(loc: Location | string | undefined): string;
  log(line: string): void;
  event: AutomationContext | null;
  signal: AbortSignal;
  workflow: Workflow;
  /** Status of the step before this one at the same level. */
  previous: StepStatus | null;
  runSteps(steps: Step[] | undefined, extraVars?: Record<string, unknown>): Promise<StepsOutcome>;
  runWorkflow(id: string): Promise<WorkflowRun>;
  /** Files a "For each … only new ones" step has already done. */
  seen: { has(stepId: string, key: string): boolean; add(stepId: string, keys: string[]): void };
  stepId: string;
  /** The step being run (its steps inside, for "For each" and "If"). */
  step: Step;
  /** Ask a yes/no question (only when interactive). */
  ask(question: string): Promise<boolean>;
  /** What earlier steps of this run changed on servers (copied, synced, written, deleted, renamed). */
  changed: RunChange[];
}

export interface StepOutcome {
  status?: StepStatus;
  message?: string;
  items?: StepResult['items'];
  children?: StepResult[];
  sync?: StepResult['sync'];
}

/** How names read in sentences. */
export interface Names {
  connection(id: string): string;
  workflow(id: string): string;
}

export interface StepDef {
  kind: string;
  group: StepGroup;
  title: string;
  description: string;
  /** lucide icon name, for the editor. */
  icon: string;
  fields: FieldSpec[];
  /** Has steps inside it ("For each", "If"). */
  container?: 'loop' | 'if';
  /** Changes files or servers: checked against production servers, test runs report it. */
  changes?: boolean;
  /** Values it gives later steps, as {key} (plugin steps: manifest "outputs"). */
  outputs?: { key: string; label: string }[];
  summary(p: Record<string, unknown>, names: Names): string;
  run(p: Record<string, unknown>, ctx: StepContext): Promise<StepOutcome | void>;
}

// ── Helpers ───────────────────────────────────────────────────────────────

const str = (v: unknown, fallback = '') => (v === undefined || v === null ? fallback : String(v));
const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const loc = (v: unknown): Location => {
  const l = (v ?? {}) as Partial<Location>;
  return { connection: str(l.connection, 'local'), path: str(l.path) };
};

export function placeText(v: unknown, names: Names): string {
  const l = loc(v);
  const path = l.path || '…';
  switch (l.connection) {
    case 'local':
      return path;
    case 'item':
      return path;
    case 'trigger':
      return `${path} on the trigger's server`;
    case 'active':
      return `${path} on the server in front`;
    default:
      return `${names.connection(l.connection)} : ${path}`;
  }
}

/** The last part of a path. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
}

/** folder + name, with the folder's kind of slash. */
export function joinPath(folder: string, name: string): string {
  const windows = folder.includes('\\') || /^[a-zA-Z]:/.test(folder);
  const sep = windows ? '\\' : '/';
  return folder.replace(/[/\\]+$/, '') + sep + name;
}

const PATTERN_HELP = 'Leave empty for everything. Several patterns with commas, e.g. *.jpg, *.png';
const WHAT_OPTIONS = [
  { value: 'files', label: 'Files' },
  { value: 'folders', label: 'Folders' },
  { value: 'both', label: 'Files and folders' },
];

const findOptions = (p: Record<string, unknown>) => ({
  pattern: str(p.pattern) || undefined,
  what: (str(p.what) || 'files') as 'files' | 'folders' | 'both',
  recursive: !!p.recursive,
  olderThanDays: num(p.olderThanDays),
  newerThanDays: num(p.newerThanDays),
});

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    // The listener goes when the wait ends: a loop of waits would pile them up.
    const onAbort = () => {
      clearTimeout(t);
      reject(new StopRun('stopped', 'Stopped'));
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** "If a value is …": numbers compare as numbers, text without case. */
export function compare(left: string, op: string, right: string): boolean {
  const l = left.trim();
  const r = right.trim();
  const ln = Number(l);
  const rn = Number(r);
  const numbers = l !== '' && r !== '' && Number.isFinite(ln) && Number.isFinite(rn);
  switch (op) {
    case 'not-equals':
      return numbers ? ln !== rn : l.toLowerCase() !== r.toLowerCase();
    case 'contains':
      return l.toLowerCase().includes(r.toLowerCase());
    case 'matches':
      return r
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .some((pattern) => wildcardToRegExp(pattern).test(l));
    case 'greater':
      return numbers ? ln > rn : l.localeCompare(r) > 0;
    case 'less':
      return numbers ? ln < rn : l.localeCompare(r) < 0;
    default:
      return numbers ? ln === rn : l.toLowerCase() === r.toLowerCase();
  }
}

function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return headers;
}

// ── The steps ─────────────────────────────────────────────────────────────

const STEPS: StepDef[] = [
  // Files
  {
    kind: 'copy',
    group: 'Files',
    title: 'Copy',
    description: 'Copy a file or folder into a folder, also between servers. Files already there (same size, not older) are skipped.',
    icon: 'Copy',
    changes: true,
    fields: [
      { type: 'location', key: 'from', label: 'Copy', pick: 'any' },
      { type: 'location', key: 'to', label: 'Into the folder', pick: 'folder' },
    ],
    summary: (p, n) => `Copy ${placeText(p.from, n)} into ${placeText(p.to, n)}`,
    async run(p, ctx) {
      const from = loc(p.from);
      const to = loc(p.to);
      const fromPath = ctx.fill(from.path);
      const dest = joinPath(ctx.fill(to.path), baseName(fromPath));
      await ctx.fp.copy(ctx.where(from), fromPath, ctx.where(to), dest);
      return { message: `${ctx.testRun ? 'Would copy' : 'Copied'} ${baseName(fromPath)}` };
    },
  },
  {
    kind: 'sync',
    group: 'Files',
    title: 'Sync folders',
    description:
      'Bring a folder up to date with another: copies only new and changed files, with the same engine as scheduled jobs. Nothing is deleted.',
    icon: 'RefreshCcw',
    changes: true,
    fields: [
      { type: 'location', key: 'from', label: 'Copy what is new in', pick: 'folder' },
      { type: 'location', key: 'to', label: 'To the folder', pick: 'folder' },
      { type: 'text', key: 'exclude', label: 'Leave out', placeholder: 'node_modules, *.tmp, .git', help: 'Names or patterns, separated by commas' },
    ],
    summary: (p, n) => `Sync ${placeText(p.from, n)} → ${placeText(p.to, n)}, only new and changed files`,
    async run(p, ctx) {
      const from = loc(p.from);
      const to = loc(p.to);
      const exclude = str(p.exclude)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const r = (await ctx.fp.sync(ctx.where(from), ctx.fill(from.path), ctx.where(to), ctx.fill(to.path), {
        exclude,
        name: ctx.workflow.name,
      })) as { message: string; jobId?: string; sourceProfile?: string | null; destProfile?: string | null };
      return {
        message: r.message,
        sync: r.jobId ? { jobId: r.jobId, sourceProfile: r.sourceProfile ?? null, destProfile: r.destProfile ?? null } : undefined,
      };
    },
  },
  {
    kind: 'move',
    group: 'Files',
    title: 'Move',
    description: 'Move a file or folder into a folder (copy it, then delete the original).',
    icon: 'FolderInput',
    changes: true,
    fields: [
      { type: 'location', key: 'from', label: 'Move', pick: 'any' },
      { type: 'location', key: 'to', label: 'Into the folder', pick: 'folder' },
    ],
    summary: (p, n) => `Move ${placeText(p.from, n)} into ${placeText(p.to, n)}`,
    async run(p, ctx) {
      const from = loc(p.from);
      const to = loc(p.to);
      const fromPath = ctx.fill(from.path);
      await ctx.fp.move(ctx.where(from), fromPath, ctx.where(to), joinPath(ctx.fill(to.path), baseName(fromPath)));
      return { message: `${ctx.testRun ? 'Would move' : 'Moved'} ${baseName(fromPath)}` };
    },
  },
  {
    kind: 'rename',
    group: 'Files',
    title: 'Rename',
    description: 'Give a file or folder a new name, e.g. with the date: {date} {item.name}.',
    icon: 'PencilLine',
    changes: true,
    fields: [
      { type: 'location', key: 'target', label: 'Rename', pick: 'any' },
      { type: 'text', key: 'newName', label: 'New name', placeholder: '{date:yyyy-MM-dd} {item.name}', tokens: true, required: true },
    ],
    summary: (p, n) => `Rename ${placeText(p.target, n)} to “${str(p.newName, '…')}”`,
    async run(p, ctx) {
      const target = loc(p.target);
      const newName = ctx.fill(p.newName).trim();
      if (!newName) throw new Error('The new name is empty');
      await ctx.fp.rename(ctx.where(target), ctx.fill(target.path), newName);
      return { message: `→ ${newName}` };
    },
  },
  {
    kind: 'delete',
    group: 'Files',
    title: 'Delete',
    description: 'Delete a file, or a folder with everything in it.',
    icon: 'Trash2',
    changes: true,
    fields: [{ type: 'location', key: 'target', label: 'Delete', pick: 'any' }],
    summary: (p, n) => `Delete ${placeText(p.target, n)}`,
    async run(p, ctx) {
      const target = loc(p.target);
      const path = ctx.fill(target.path);
      await ctx.fp.delete(ctx.where(target), path);
      return { message: `${ctx.testRun ? 'Would delete' : 'Deleted'} ${baseName(path)}` };
    },
  },
  {
    kind: 'mkdir',
    group: 'Files',
    title: 'New folder',
    description: 'Create a folder (and the folders above it that are missing), e.g. backups/{date}.',
    icon: 'FolderPlus',
    changes: true,
    fields: [{ type: 'location', key: 'folder', label: 'Create', pick: 'folder' }],
    summary: (p, n) => `Create the folder ${placeText(p.folder, n)}`,
    async run(p, ctx) {
      const folder = loc(p.folder);
      await ctx.fp.mkdir(ctx.where(folder), ctx.fill(folder.path));
    },
  },
  {
    kind: 'share-link',
    group: 'Files',
    title: 'Share link',
    description:
      'Make a download link for a file on cloud storage (S3 and similar) that works for some hours without logging in. Later steps use it as {link}, e.g. in a message.',
    icon: 'Link',
    fields: [
      { type: 'location', key: 'file', label: 'Link to', pick: 'file' },
      { type: 'number', key: 'hours', label: 'Works for', unit: 'hours', min: 1, max: 168, default: 24 },
    ],
    summary: (p, n) => `Make a ${num(p.hours) ?? 24}-hour link to ${placeText(p.file, n)}`,
    async run(p, ctx) {
      const file = loc(p.file);
      const link = await ctx.fp.shareLink(ctx.where(file), ctx.fill(file.path), num(p.hours) ?? 24);
      ctx.vars.link = link;
      return { message: link };
    },
  },
  {
    kind: 'download-url',
    group: 'Files',
    title: 'Download a web address',
    description: 'Save a file from the web (https://…) into a folder.',
    icon: 'Globe',
    changes: true,
    fields: [
      { type: 'text', key: 'url', label: 'Web address', placeholder: 'https://wordpress.org/latest.zip', tokens: true, required: true },
      { type: 'location', key: 'to', label: 'Into the folder', pick: 'folder' },
    ],
    summary: (p, n) => `Download ${str(p.url, '…')} into ${placeText(p.to, n)}`,
    async run(p, ctx) {
      const to = loc(p.to);
      await ctx.fp.downloadUrl(ctx.fill(p.url), ctx.where(to), ctx.fill(to.path));
    },
  },
  {
    kind: 'write-text',
    group: 'Files',
    title: 'Write a text file',
    description: 'Create or replace a text file, e.g. a "last backup" note or a maintenance flag.',
    icon: 'FileText',
    changes: true,
    fields: [
      { type: 'location', key: 'file', label: 'File', pick: 'file' },
      { type: 'textarea', key: 'text', label: 'Text', tokens: true },
    ],
    summary: (p, n) => `Write ${placeText(p.file, n)}`,
    async run(p, ctx) {
      const file = loc(p.file);
      await ctx.fp.writeText(ctx.where(file), ctx.fill(file.path), ctx.fill(p.text));
    },
  },
  {
    kind: 'zip',
    group: 'Files',
    title: 'Pack into an archive',
    description: 'Pack a file or folder into a .zip or .tar.gz next to it. On a server this needs an SFTP connection.',
    icon: 'FileArchive',
    changes: true,
    fields: [
      { type: 'location', key: 'target', label: 'Pack', pick: 'any' },
      { type: 'text', key: 'archiveName', label: 'Archive name', placeholder: 'backup-{date}.zip', tokens: true, default: 'backup-{date}.zip' },
    ],
    summary: (p, n) => `Pack ${placeText(p.target, n)} into ${str(p.archiveName, '…')}`,
    async run(p, ctx) {
      const target = loc(p.target);
      const archive = await ctx.fp.zip(ctx.where(target), ctx.fill(target.path), ctx.fill(p.archiveName));
      ctx.vars.archive = archive;
      return { message: baseName(archive) };
    },
  },
  {
    kind: 'unzip',
    group: 'Files',
    title: 'Unpack an archive',
    description: 'Unpack a .zip or .tar.gz into a folder on the same computer or server.',
    icon: 'PackageOpen',
    changes: true,
    fields: [
      { type: 'location', key: 'archive', label: 'Archive', pick: 'file' },
      { type: 'text', key: 'folder', label: 'Into the folder', placeholder: '/var/www/html', tokens: true, required: true },
    ],
    summary: (p, n) => `Unpack ${placeText(p.archive, n)} into ${str(p.folder, '…')}`,
    async run(p, ctx) {
      const archive = loc(p.archive);
      await ctx.fp.unzip(ctx.where(archive), ctx.fill(archive.path), ctx.fill(p.folder));
    },
  },
  {
    kind: 'encrypt',
    group: 'Files',
    title: 'Encrypt',
    description: 'Encrypt a file on this computer with a password (AES-256), e.g. before uploading it.',
    icon: 'Lock',
    changes: true,
    fields: [
      { type: 'text', key: 'file', label: 'File on this computer', placeholder: 'C:\\Documents\\contract.pdf', tokens: true, required: true },
      { type: 'text', key: 'output', label: 'Encrypted file', placeholder: '{item.path}.enc', tokens: true, default: '' },
      { type: 'secret', key: 'password', label: 'Password' },
    ],
    summary: (p) => `Encrypt ${str(p.file, '…')}`,
    async run(p, ctx) {
      const file = ctx.fill(p.file);
      const out = ctx.fill(p.output) || `${file}.enc`;
      if (!str(p.password)) throw new Error('Give a password');
      await ctx.fp.encrypt(file, out, str(p.password));
      ctx.vars.encrypted = out;
      return { message: baseName(out) };
    },
  },
  {
    kind: 'decrypt',
    group: 'Files',
    title: 'Decrypt',
    description: 'Decrypt a file that FilePilot encrypted.',
    icon: 'LockOpen',
    changes: true,
    fields: [
      { type: 'text', key: 'file', label: 'Encrypted file on this computer', tokens: true, required: true },
      { type: 'text', key: 'output', label: 'File to create', tokens: true, required: true },
      { type: 'secret', key: 'password', label: 'Password' },
    ],
    summary: (p) => `Decrypt ${str(p.file, '…')}`,
    async run(p, ctx) {
      await ctx.fp.decrypt(ctx.fill(p.file), ctx.fill(p.output), str(p.password));
    },
  },
  {
    kind: 'chmod',
    group: 'Files',
    title: 'Set permissions',
    description: 'Set the Unix permissions of a file or folder on a server, e.g. 644 or 755.',
    icon: 'ShieldCheck',
    changes: true,
    fields: [
      { type: 'location', key: 'target', label: 'File or folder', pick: 'any' },
      { type: 'text', key: 'mode', label: 'Permissions', placeholder: '644', required: true, default: '644' },
    ],
    summary: (p, n) => `Set ${str(p.mode, '…')} on ${placeText(p.target, n)}`,
    async run(p, ctx) {
      const target = loc(p.target);
      const mode = str(p.mode).trim();
      if (!/^[0-7]{3,4}$/.test(mode)) throw new Error(`“${mode}” is not a permission like 644 or 755`);
      await ctx.fp.chmod(ctx.where(target), ctx.fill(target.path), mode);
    },
  },

  // Find
  {
    kind: 'for-each',
    group: 'Find',
    title: 'For each file',
    description:
      'Find the files in a folder that match, and do the steps inside for each one. In those steps, "the file" is {item.path} and its name {item.name}.',
    icon: 'Repeat',
    container: 'loop',
    fields: [
      { type: 'location', key: 'in', label: 'In the folder', pick: 'folder' },
      { type: 'text', key: 'pattern', label: 'Names like', placeholder: '*.csv', help: PATTERN_HELP },
      { type: 'select', key: 'what', label: 'Look at', options: WHAT_OPTIONS, default: 'files' },
      { type: 'toggle', key: 'recursive', label: 'Also in subfolders', default: false },
      { type: 'number', key: 'olderThanDays', label: 'Only if older than', unit: 'days', min: 0, optional: true },
      { type: 'number', key: 'newerThanDays', label: 'Only if changed in the last', unit: 'days', min: 0, optional: true },
      {
        type: 'toggle',
        key: 'onlyNew',
        label: 'Only files not done before',
        help: 'Remembers the files it did (by name, size and date), so each new or changed file is done once',
        default: false,
      },
    ],
    summary: (p, n) => {
      const parts = [`For each ${str(p.what) === 'folders' ? 'folder' : 'file'}${str(p.pattern) ? ` like ${str(p.pattern)}` : ''} in ${placeText(p.in, n)}`];
      if (num(p.olderThanDays) !== undefined) parts.push(`older than ${num(p.olderThanDays)} days`);
      if (num(p.newerThanDays) !== undefined) parts.push(`changed in the last ${num(p.newerThanDays)} days`);
      if (p.recursive) parts.push('also in subfolders');
      if (p.onlyNew) parts.push('only new ones');
      return parts.join(', ');
    },
    async run(p, ctx) {
      const folder = loc(p.in);
      const where = ctx.where(folder);
      let entries = await ctx.fp.find(where, ctx.fill(folder.path), findOptions(p));
      const key = (e: { path: string; size: number; modified: string | null }) => `${e.path}|${e.size}|${e.modified ?? ''}`;
      if (p.onlyNew) entries = entries.filter((e) => !ctx.seen.has(ctx.stepId, key(e)));
      if (entries.length === 0) return { message: 'Nothing matched' };
      ctx.log(`Found ${entries.length} item(s)`);
      const items: NonNullable<StepResult['items']> = [];
      const done: string[] = [];
      for (const e of entries) {
        if (ctx.signal.aborted) throw new StopRun('stopped', 'Stopped');
        const r = await ctx.runSteps(ctx.step.children, { item: { ...itemVars(e), connection: where } });
        if (items.length < 200) items.push({ label: e.name, status: r.status, message: r.message });
        if (r.status === 'ok') done.push(key(e));
      }
      if (p.onlyNew && !ctx.testRun) ctx.seen.add(ctx.stepId, done);
      const failed = items.filter((i) => i.status === 'failed' || i.status === 'problems').length;
      return {
        status: failed ? 'problems' : 'ok',
        message: `${entries.length} item(s)${failed ? `, ${failed} with problems` : ''}`,
        items,
      };
    },
  },
  {
    kind: 'keep-newest',
    group: 'Find',
    title: 'Keep only the newest',
    description: 'Keep the newest items of a folder and delete the rest, e.g. the last 7 backups.',
    icon: 'History',
    changes: true,
    fields: [
      { type: 'location', key: 'in', label: 'In the folder', pick: 'folder' },
      { type: 'number', key: 'count', label: 'Keep', unit: 'newest', min: 0, default: 7 },
      { type: 'text', key: 'pattern', label: 'Only items like', placeholder: '*.zip', help: PATTERN_HELP },
      { type: 'select', key: 'what', label: 'Look at', options: WHAT_OPTIONS, default: 'both' },
    ],
    summary: (p, n) => `Keep the newest ${num(p.count) ?? '…'}${str(p.pattern) ? ` ${str(p.pattern)}` : ''} in ${placeText(p.in, n)}, delete the rest`,
    async run(p, ctx) {
      const folder = loc(p.in);
      const deleted = await ctx.fp.keepNewest(ctx.where(folder), ctx.fill(folder.path), num(p.count) ?? 0, {
        pattern: str(p.pattern) || undefined,
        what: (str(p.what) || 'both') as 'files' | 'folders' | 'both',
      });
      return { message: deleted.length ? `${ctx.testRun ? 'Would delete' : 'Deleted'} ${deleted.length}` : 'Nothing to delete' };
    },
  },

  // Logic
  {
    kind: 'if',
    group: 'Logic',
    title: 'If',
    description: 'Do the steps inside only when something is true; otherwise do the "Otherwise" steps.',
    icon: 'GitBranch',
    container: 'if',
    fields: [
      {
        type: 'select',
        key: 'condition',
        label: 'When',
        default: 'exists',
        options: [
          { value: 'exists', label: 'A file or folder exists' },
          { value: 'missing', label: 'A file or folder does not exist' },
          { value: 'previous-failed', label: 'The step before had a problem' },
          { value: 'previous-ok', label: 'The step before worked' },
          { value: 'compare', label: 'A value…' },
        ],
      },
      { type: 'location', key: 'target', label: 'File or folder', pick: 'any', showIf: (p) => p.condition === 'exists' || p.condition === 'missing' },
      { type: 'text', key: 'left', label: 'Value', placeholder: '{item.ext}', tokens: true, showIf: (p) => p.condition === 'compare' },
      {
        type: 'select',
        key: 'op',
        label: 'Is',
        default: 'equals',
        showIf: (p) => p.condition === 'compare',
        options: [
          { value: 'equals', label: 'equal to' },
          { value: 'not-equals', label: 'not equal to' },
          { value: 'contains', label: 'containing' },
          { value: 'matches', label: 'like (*, ?)' },
          { value: 'greater', label: 'more than' },
          { value: 'less', label: 'less than' },
        ],
      },
      { type: 'text', key: 'right', label: 'This', tokens: true, showIf: (p) => p.condition === 'compare' },
    ],
    summary: (p, n) => {
      switch (str(p.condition)) {
        case 'missing':
          return `If ${placeText(p.target, n)} does not exist`;
        case 'previous-failed':
          return 'If the step before had a problem';
        case 'previous-ok':
          return 'If the step before worked';
        case 'compare':
          return `If ${str(p.left, '…')} is ${str(p.op, 'equals').replace('-', ' ')} ${str(p.right, '…')}`;
        default:
          return `If ${placeText(p.target, n)} exists`;
      }
    },
    async run(p, ctx) {
      let yes: boolean;
      switch (str(p.condition, 'exists')) {
        case 'exists':
        case 'missing': {
          const target = loc(p.target);
          const found = await ctx.fp.exists(ctx.where(target), ctx.fill(target.path));
          yes = str(p.condition, 'exists') === 'exists' ? found : !found;
          break;
        }
        case 'previous-failed':
          yes = ctx.previous === 'failed' || ctx.previous === 'problems';
          break;
        case 'previous-ok':
          yes = ctx.previous === 'ok';
          break;
        default:
          yes = compare(ctx.fill(p.left), str(p.op, 'equals'), ctx.fill(p.right));
      }
      const branch = yes ? ctx.step.children : ctx.step.elseChildren;
      if (!branch || branch.length === 0) return { message: yes ? 'Yes (nothing to do)' : 'No (nothing to do)' };
      const r = await ctx.runSteps(branch);
      return { status: r.status === 'skipped' ? 'ok' : r.status, message: `${yes ? 'Yes' : 'No'}${r.message ? `: ${r.message}` : ''}`, children: r.results };
    },
  },
  {
    kind: 'wait',
    group: 'Logic',
    title: 'Wait',
    description: 'Pause before the next step, e.g. while a server restarts.',
    icon: 'Timer',
    fields: [{ type: 'number', key: 'seconds', label: 'Wait', unit: 'seconds', min: 1, max: 86400, default: 30 }],
    summary: (p) => `Wait ${num(p.seconds) ?? '…'} seconds`,
    async run(p, ctx) {
      const s = num(p.seconds) ?? 0;
      if (ctx.testRun) return { message: `Would wait ${s} s` };
      await sleep(s * 1000, ctx.signal);
    },
  },
  {
    kind: 'stop',
    group: 'Logic',
    title: 'Stop',
    description: 'End the workflow here, as finished or as failed, with a message.',
    icon: 'OctagonX',
    fields: [
      {
        type: 'select',
        key: 'as',
        label: 'End it as',
        default: 'success',
        options: [
          { value: 'success', label: 'Finished' },
          { value: 'failed', label: 'Failed' },
        ],
      },
      { type: 'text', key: 'message', label: 'Message', tokens: true },
    ],
    summary: (p) => `Stop${str(p.as) === 'failed' ? ' as failed' : ''}${str(p.message) ? `: ${str(p.message)}` : ''}`,
    async run(p, ctx) {
      throw new StopRun(str(p.as) === 'failed' ? 'failed' : 'success', ctx.fill(p.message) || 'Stopped by a Stop step');
    },
  },
  {
    kind: 'ask',
    group: 'Logic',
    title: 'Ask me',
    description: 'Ask a yes/no question and stop when the answer is no. Only for workflows you run by hand.',
    icon: 'MessageCircleQuestion',
    fields: [{ type: 'text', key: 'question', label: 'Question', placeholder: 'Upload the site to production?', tokens: true, required: true }],
    summary: (p) => `Ask “${str(p.question, '…')}”`,
    async run(p, ctx) {
      if (!ctx.interactive) throw new Error('“Ask me” only works when the workflow is run by hand');
      const yes = await ctx.ask(ctx.fill(p.question));
      if (!yes) throw new StopRun('stopped', 'You chose not to go on');
      return { message: 'Yes' };
    },
  },
  {
    kind: 'run-workflow',
    group: 'Logic',
    title: 'Run another workflow',
    description: 'Run a workflow you already have, then go on.',
    icon: 'Workflow',
    fields: [{ type: 'workflow', key: 'workflowId', label: 'Workflow' }],
    summary: (p, n) => `Run “${p.workflowId ? n.workflow(str(p.workflowId)) : '…'}”`,
    async run(p, ctx) {
      if (!p.workflowId) throw new Error('Choose a workflow');
      const run = await ctx.runWorkflow(str(p.workflowId));
      const status: StepStatus = run.status === 'success' ? 'ok' : run.status === 'problems' ? 'problems' : run.status === 'stopped' ? 'stopped' : 'failed';
      if (status === 'failed') throw new Error(run.message);
      return { status, message: run.message };
    },
  },

  // Server
  {
    kind: 'ssh',
    group: 'Server',
    title: 'Run commands over SSH',
    description: 'Run shell commands on a server (SFTP/SSH connections), e.g. clear a cache or restart a service. Each line is a command.',
    icon: 'SquareTerminal',
    changes: true,
    fields: [
      { type: 'connection', key: 'server', label: 'On the server', sshOnly: true },
      { type: 'textarea', key: 'commands', label: 'Commands', placeholder: 'cd /var/www/html\nphp artisan cache:clear', mono: true, tokens: true, required: true },
    ],
    summary: (p, n) => {
      const first = str(p.commands).split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
      return `On ${p.server ? n.connection(str(p.server)) : '…'}, run ${first ? `“${first.trim()}”` : 'commands'}`;
    },
    async run(p, ctx) {
      const commands = ctx
        .fill(p.commands)
        .split(/\r?\n/)
        .filter((l) => l.trim() && !l.trim().startsWith('#'))
        .join('\n');
      if (!commands) throw new Error('No commands to run');
      const out = await ctx.fp.ssh(ctx.where(str(p.server)), commands);
      const text = String(out ?? '').trim();
      if (text) ctx.log(text.length > 4000 ? `${text.slice(0, 4000)}…` : text);
      ctx.vars.output = text;
      const last = text.split(/\r?\n/).pop();
      return { message: last ? last.slice(0, 200) : undefined };
    },
  },
  {
    kind: 'http',
    group: 'Server',
    title: 'Call a web address',
    description: 'Call an API or web page, e.g. to clear a CDN cache or ping a health check. Fails when the answer is not OK (2xx).',
    icon: 'Webhook',
    changes: true,
    fields: [
      {
        type: 'select',
        key: 'method',
        label: 'Method',
        default: 'GET',
        options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m })),
      },
      { type: 'text', key: 'url', label: 'Address', placeholder: 'https://api.example.com/purge', tokens: true, required: true },
      { type: 'textarea', key: 'headers', label: 'Headers', placeholder: 'Authorization: Bearer …\nContent-Type: application/json', mono: true, tokens: true },
      { type: 'textarea', key: 'body', label: 'Body', mono: true, tokens: true, showIf: (p) => !['GET', undefined, ''].includes(p.method as string) },
    ],
    summary: (p) => `${str(p.method, 'GET')} ${str(p.url, '…')}`,
    async run(p, ctx) {
      const r = await ctx.fp.http(ctx.fill(p.url), {
        method: str(p.method, 'GET'),
        headers: parseHeaders(ctx.fill(p.headers)),
        body: ctx.fill(p.body) || undefined,
      });
      ctx.vars.response = r.body;
      return { message: r.status ? `Answered ${r.status}` : undefined };
    },
  },

  // Messages
  {
    kind: 'desktop-notify',
    group: 'Messages',
    title: 'Desktop notification',
    description: 'Show a notification from the system, also when FilePilot is in the background.',
    icon: 'BellRing',
    fields: [
      { type: 'text', key: 'title', label: 'Title', tokens: true, default: '{workflow}' },
      { type: 'text', key: 'message', label: 'Message', tokens: true, required: true },
    ],
    summary: (p) => `Notify “${str(p.message, '…')}”`,
    async run(p, ctx) {
      await ctx.fp.desktopNotify(ctx.fill(p.title) || ctx.workflow.name, ctx.fill(p.message));
    },
  },
  {
    kind: 'toast',
    group: 'Messages',
    title: 'Message in FilePilot',
    description: 'Show a message in the FilePilot window.',
    icon: 'MessageSquare',
    fields: [
      { type: 'text', key: 'message', label: 'Message', tokens: true, required: true },
      {
        type: 'select',
        key: 'type',
        label: 'Look',
        default: 'info',
        options: [
          { value: 'info', label: 'Information' },
          { value: 'success', label: 'Success' },
          { value: 'warning', label: 'Warning' },
          { value: 'error', label: 'Error' },
        ],
      },
    ],
    summary: (p) => `Show “${str(p.message, '…')}”`,
    async run(p, ctx) {
      const message = ctx.fill(p.message);
      if (ctx.testRun) {
        ctx.log(`[test run] Would show “${message}”`);
        return;
      }
      ctx.fp.toast(message, (str(p.type) || 'info') as 'info');
    },
  },
  {
    kind: 'webhook',
    group: 'Messages',
    title: 'Post to Slack, Teams or Discord',
    description: 'Post a message to a chat channel through its webhook address (or to any webhook).',
    icon: 'Send',
    fields: [
      { type: 'text', key: 'url', label: 'Webhook address', placeholder: 'https://hooks.slack.com/services/…', required: true },
      { type: 'textarea', key: 'message', label: 'Message', tokens: true, required: true, default: '{workflow}: finished' },
    ],
    summary: (p) => `Post “${str(p.message, '…').split('\n')[0]}”`,
    async run(p, ctx) {
      await ctx.fp.notify(ctx.fill(p.url), ctx.fill(p.message));
    },
  },
  {
    kind: 'log',
    group: 'Messages',
    title: 'Write to the run log',
    description: 'Add a line to this run\'s log, e.g. to check a value.',
    icon: 'ScrollText',
    fields: [{ type: 'text', key: 'message', label: 'Text', tokens: true, required: true }],
    summary: (p) => `Log “${str(p.message, '…')}”`,
    async run(p, ctx) {
      ctx.log(ctx.fill(p.message));
    },
  },

  // Advanced
  {
    kind: 'script',
    group: 'Advanced',
    title: 'Run JavaScript',
    description:
      'Your own code with fp (see the guide). fp.event holds the trigger\'s values and fp.event.item the file of a "For each".',
    icon: 'Braces',
    changes: true,
    fields: [{ type: 'code', key: 'code', label: 'Code', default: "fp.log('Hello from FilePilot');" }],
    summary: (p) => {
      const first = str(p.code)
        .split(/\r?\n/)
        .find((l) => l.trim() && !l.trim().startsWith('//'));
      return `Run code${first ? `: ${first.trim().slice(0, 60)}` : ''}`;
    },
    async run(p, ctx) {
      const result = await runMacroInSandbox(str(p.code), {
        event: { ...(ctx.event ?? { type: 'manual' }), ...allVars(ctx.vars), type: ctx.event?.type ?? 'manual' },
        testRun: ctx.testRun,
        onLog: (line) => ctx.log(line),
      });
      return result.problems.length ? { status: 'problems', message: describeRun(result) } : undefined;
    },
  },
];

const BY_KIND = new Map(STEPS.map((s) => [s.kind, s]));

/** Steps from plugins (stage 5) are added here. */
export function registerStep(def: StepDef) {
  BY_KIND.set(def.kind, def);
}

/** Drop steps (e.g. those of plugins being reloaded). */
export function unregisterSteps(match: (kind: string) => boolean) {
  for (const kind of Array.from(BY_KIND.keys())) if (match(kind)) BY_KIND.delete(kind);
}

export function stepDef(kind: string): StepDef | undefined {
  return BY_KIND.get(kind);
}

export function allSteps(): StepDef[] {
  return Array.from(BY_KIND.values());
}

/** A new step of a kind, with its fields' defaults. */
export function newStep(kind: string, id: string): Step {
  const def = stepDef(kind);
  const params: Record<string, unknown> = {};
  for (const f of def?.fields ?? []) {
    if (f.type === 'location') params[f.key] = f.default ?? { connection: 'local', path: '' };
    else if ('default' in f && f.default !== undefined) params[f.key] = f.default;
  }
  return {
    id,
    kind,
    params,
    enabled: true,
    onError: 'stop',
    ...(def?.container ? { children: [] } : {}),
    ...(def?.container === 'if' ? { elseChildren: [] } : {}),
  };
}

/** Places a step changes, for the production check. */
export function changedPlaces(step: Step): (Location | string)[] {
  const def = stepDef(step.kind);
  if (!def?.changes) return [];
  const places: (Location | string)[] = [];
  for (const f of def.fields) {
    const v = step.params[f.key];
    if (f.type === 'location' && v) places.push(v as Location);
    if (f.type === 'connection' && v) places.push(String(v));
  }
  // Copies and syncs only change their destination.
  if (['copy', 'sync'].includes(step.kind)) return places.slice(1);
  return places;
}

/**
 * Every connection a workflow works on, in order: "local", saved connection
 * ids, or "trigger", "item" and "active" (decided when it runs). Null for a
 * workflow written in code, which may use any.
 */
export function workflowConnections(wf: Workflow): string[] | null {
  if (wf.mode === 'code') return null;
  const out = new Set<string>();
  if (wf.trigger.type === 'folder') out.add(wf.trigger.folder.connection || 'local');
  const walk = (steps: Step[] | undefined) => {
    for (const step of steps ?? []) {
      if (!step.enabled) continue;
      // "Run JavaScript" may use any connection, like a code workflow.
      if (step.kind === 'script') return void out.add('*');
      for (const f of stepDef(step.kind)?.fields ?? []) {
        const v = step.params[f.key];
        if (f.type === 'location' && v) out.add((v as Location).connection || 'local');
        if (f.type === 'connection' && v) out.add(String(v));
      }
      walk(step.children);
      walk(step.elseChildren);
    }
  };
  walk(wf.steps);
  return out.has('*') ? null : [...out];
}
