/**
 * Ready-made workflows for common jobs. Each asks only for its blanks (which
 * server, which folder…) and builds the trigger and steps from the answers.
 */
import { newStep } from './catalog';
import { newStepId } from './tree';
import type { Location, Step, Trigger, Workflow } from './types';
import { shellWord } from '../terminalHere';

export type RecipeCategory = 'Backups' | 'Websites' | 'Files' | 'Alerts';

export type Question =
  | { key: string; type: 'server'; label: string; help?: string; sshOnly?: boolean; optional?: boolean }
  | { key: string; type: 'path'; label: string; help?: string; placeholder: string; default?: string; server?: string }
  | { key: string; type: 'local-folder'; label: string; help?: string; placeholder: string; default?: string }
  | { key: string; type: 'text'; label: string; help?: string; placeholder?: string; default?: string; optional?: boolean; multiline?: boolean }
  | { key: string; type: 'webhook'; label: string; help?: string; optional?: boolean }
  | { key: string; type: 'number'; label: string; help?: string; default: number; unit?: string }
  | { key: string; type: 'time'; label: string; default: string }
  | { key: string; type: 'secret'; label: string; help?: string };

export type Answers = Record<string, string>;

export interface Recipe {
  id: string;
  category: RecipeCategory;
  title: string;
  /** One line: what it does for you. */
  summary: string;
  /** lucide icon name (see components/workflows/fields.tsx). */
  icon: string;
  questions: Question[];
  build(a: Answers): { trigger: Trigger; steps: Step[]; description: string; allowProduction?: boolean };
}

// ── Building blocks ───────────────────────────────────────────────────────

function step(kind: string, params: Record<string, unknown>, extra: Partial<Step> = {}): Step {
  const s = newStep(kind, newStepId());
  return { ...s, params: { ...s.params, ...params }, ...extra };
}

const at = (connection: string, path: string): Location => ({ connection: connection || 'local', path });
const local = (path: string): Location => at('local', path);
const item: Location = { connection: 'item', path: '{item.path}' };

/** "02:30" → cron for every day at that time. */
function daily(time: string): Trigger {
  const [h, m] = (time || '02:00').split(':').map((n) => Number(n) || 0);
  return { type: 'schedule', cron: `${m} ${h} * * *`, runMissed: true };
}
const every = (minutes: number): Trigger => ({ type: 'schedule', cron: `*/${minutes} * * * *`, runMissed: false });

/** A chat message step, if a webhook was given. */
const chat = (a: Answers, message: string): Step[] => (a.webhook?.trim() ? [step('webhook', { url: a.webhook.trim(), message }, { onError: 'continue' })] : []);

/** Join a folder and a name with the folder's kind of slash. */
const join = (folder: string, name: string) => {
  const sep = folder.includes('\\') || /^[a-zA-Z]:/.test(folder) ? '\\' : '/';
  return folder.replace(/[/\\]+$/, '') + sep + name;
};

const isWindows = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');
const localDefault = (win: string, unix: string) => (isWindows ? win : unix);

// ── The recipes ───────────────────────────────────────────────────────────

export const RECIPES: Recipe[] = [
  {
    id: 'nightly-backup',
    category: 'Backups',
    title: 'Nightly website backup',
    summary: 'Every night, download a website into a dated folder on this computer and keep the last few.',
    icon: 'History',
    questions: [
      { key: 'server', type: 'server', label: 'Which server' },
      { key: 'remote', type: 'path', label: 'Which folder on it', placeholder: '/var/www/html', default: '/var/www/html', server: 'server' },
      { key: 'backups', type: 'local-folder', label: 'Keep backups in', placeholder: localDefault('D:\\Backups\\website', '~/Backups/website'), default: localDefault('D:\\Backups\\website', '') },
      { key: 'keep', type: 'number', label: 'How many backups to keep', default: 7, unit: 'newest' },
      { key: 'time', type: 'time', label: 'At', default: '02:00' },
      { key: 'webhook', type: 'webhook', label: 'Tell a Slack, Teams or Discord channel (optional)', optional: true },
    ],
    build: (a) => ({
      description: `Downloads ${a.remote} every night into ${a.backups}\\<date> and keeps the newest ${a.keep}.`,
      trigger: daily(a.time),
      steps: [
        step('mkdir', { folder: local(join(a.backups, '{date}')) }),
        step('copy', { from: at(a.server, a.remote), to: local(join(a.backups, '{date}')) }, { onError: 'continue' }),
        // Old backups are only removed once the new one is complete.
        step('if', { condition: 'previous-failed' }, {
          children: [
            ...chat(a, '❌ {workflow} failed ({date}). Older backups were kept.'),
            step('stop', { as: 'failed', message: 'The download failed; older backups were kept' }),
          ],
          elseChildren: [
            step('keep-newest', { in: local(a.backups), count: Number(a.keep) || 7, what: 'folders' }),
            ...chat(a, '✅ {workflow} finished ({date})'),
          ],
        }),
      ],
    }),
  },
  {
    id: 'deploy-site',
    category: 'Websites',
    title: 'Deploy my site',
    summary: 'Upload what changed in your project folder to the server, then run a command there (clear a cache, restart).',
    icon: 'Send',
    questions: [
      { key: 'project', type: 'local-folder', label: 'Your project folder (what to upload)', placeholder: localDefault('C:\\Projects\\site\\dist', '~/projects/site/dist') },
      { key: 'server', type: 'server', label: 'To the server' },
      { key: 'remote', type: 'path', label: 'Into its folder', placeholder: '/var/www/html', default: '/var/www/html', server: 'server' },
      { key: 'exclude', type: 'text', label: 'Leave out', default: '.git, node_modules, .env, *.map', optional: true },
      { key: 'after', type: 'text', label: 'Then run on the server (optional)', placeholder: 'php artisan cache:clear', optional: true, multiline: true },
      { key: 'webhook', type: 'webhook', label: 'Tell a channel (optional)', optional: true },
    ],
    build: (a) => ({
      description: `Uploads new and changed files from ${a.project} to ${a.remote}${a.after ? ', then runs a command there' : ''}.`,
      trigger: { type: 'manual' },
      allowProduction: true,
      steps: [
        step('ask', { question: 'Upload {workflow} to the server now?' }),
        step('sync', { from: local(a.project), to: at(a.server, a.remote), exclude: a.exclude ?? '' }),
        ...(a.after?.trim() ? [step('ssh', { server: a.server, commands: `cd -- ${shellWord(a.remote)}\n${a.after.trim()}` })] : []),
        step('desktop-notify', { title: '{workflow}', message: 'Deployed ({time})' }),
        ...chat(a, '🚀 {workflow}: deployed'),
      ],
    }),
  },
  {
    id: 'wordpress-backup',
    category: 'Websites',
    title: 'WordPress backup',
    summary: 'Export the database with WP-CLI and download it with wp-content, into a dated folder.',
    icon: 'FileArchive',
    questions: [
      { key: 'server', type: 'server', label: 'The WordPress server (SFTP)', sshOnly: true },
      { key: 'wp', type: 'path', label: 'WordPress folder', placeholder: '/var/www/html', default: '/var/www/html', server: 'server' },
      { key: 'backups', type: 'local-folder', label: 'Keep backups in', placeholder: localDefault('D:\\Backups\\wordpress', '~/Backups/wordpress'), default: localDefault('D:\\Backups\\wordpress', '') },
      { key: 'keep', type: 'number', label: 'How many backups to keep', default: 14, unit: 'newest' },
      { key: 'time', type: 'time', label: 'Every day at', default: '03:00' },
    ],
    build: (a) => {
      const dump = '/tmp/filepilot-wp-{date}.sql';
      const folder = join(a.backups, '{date}');
      return {
        description: 'Needs WP-CLI (the wp command) on the server.',
        trigger: daily(a.time),
        steps: [
          step('ssh', { server: a.server, commands: `cd -- ${shellWord(a.wp)}\nwp db export ${dump} --quiet` }),
          step('mkdir', { folder: local(folder) }),
          step('copy', { from: at(a.server, dump), to: local(folder) }),
          step('copy', { from: at(a.server, `${a.wp.replace(/\/+$/, '')}/wp-content`), to: local(folder) }),
          step('ssh', { server: a.server, commands: `rm -f ${dump}` }, { onError: 'continue' }),
          step('keep-newest', { in: local(a.backups), count: Number(a.keep) || 14, what: 'folders' }),
        ],
      };
    },
  },
  {
    id: 'client-delivery',
    category: 'Files',
    title: 'Deliver to a client',
    summary: 'Files you drop into an "Outbox" folder are uploaded to a client’s server, each one once.',
    icon: 'FolderInput',
    questions: [
      { key: 'outbox', type: 'local-folder', label: 'Outbox folder on this computer', placeholder: localDefault('C:\\Users\\me\\Outbox', '~/Outbox') },
      { key: 'server', type: 'server', label: 'Client server' },
      { key: 'remote', type: 'path', label: 'Into its folder', placeholder: '/deliveries', default: '/deliveries', server: 'server' },
      { key: 'minutes', type: 'number', label: 'Look for new files every', default: 5, unit: 'minutes' },
      { key: 'webhook', type: 'webhook', label: 'Tell a channel when a file is delivered (optional)', optional: true },
    ],
    build: (a) => ({
      description: `Uploads each new or changed file in ${a.outbox} to ${a.remote}.`,
      trigger: every(Math.max(1, Number(a.minutes) || 5)),
      steps: [
        step('for-each', { in: local(a.outbox), what: 'files', onlyNew: true }, {
          children: [step('copy', { from: item, to: at(a.server, a.remote) }), ...chat(a, '📦 {item.name} delivered')],
        }),
      ],
    }),
  },
  {
    id: 'partner-inbox',
    category: 'Files',
    title: 'Collect files from a partner',
    summary: 'New files a partner puts on SFTP are downloaded, then moved to a "processed" folder there.',
    icon: 'PackageOpen',
    questions: [
      { key: 'server', type: 'server', label: 'Partner server' },
      { key: 'inbox', type: 'path', label: 'Their inbox folder', placeholder: '/incoming', default: '/incoming', server: 'server' },
      { key: 'pattern', type: 'text', label: 'Only files like', default: '*.csv', optional: true },
      { key: 'processed', type: 'path', label: 'Then move them to', placeholder: '/processed', default: '/processed', server: 'server' },
      { key: 'local', type: 'local-folder', label: 'Download them to', placeholder: localDefault('D:\\Data\\partner', '~/data/partner') },
      { key: 'minutes', type: 'number', label: 'Look every', default: 15, unit: 'minutes' },
    ],
    build: (a) => ({
      description: `Downloads ${a.pattern || 'all files'} from ${a.inbox} to ${a.local}, then moves them to ${a.processed}.`,
      trigger: every(Math.max(1, Number(a.minutes) || 15)),
      steps: [
        step('mkdir', { folder: at(a.server, a.processed) }, { onError: 'continue' }),
        step('for-each', { in: at(a.server, a.inbox), pattern: a.pattern ?? '', what: 'files' }, {
          children: [step('copy', { from: item, to: local(a.local) }), step('move', { from: item, to: at(a.server, a.processed) })],
        }),
      ],
    }),
  },
  {
    id: 'clean-logs',
    category: 'Files',
    title: 'Clean up old logs',
    summary: 'Every week, delete log files older than a month on a server.',
    icon: 'Trash2',
    questions: [
      { key: 'server', type: 'server', label: 'Which server' },
      { key: 'folder', type: 'path', label: 'Log folder', placeholder: '/var/log/myapp', server: 'server' },
      { key: 'pattern', type: 'text', label: 'Files like', default: '*.log, *.log.gz' },
      { key: 'days', type: 'number', label: 'Older than', default: 30, unit: 'days' },
    ],
    build: (a) => ({
      description: `Deletes ${a.pattern} in ${a.folder} older than ${a.days} days, every Sunday night.`,
      trigger: { type: 'schedule', cron: '30 3 * * 0', runMissed: true },
      steps: [
        step('for-each', { in: at(a.server, a.folder), pattern: a.pattern, what: 'files', olderThanDays: Number(a.days) || 30 }, {
          children: [step('delete', { target: item }, { onError: 'continue' })],
        }),
      ],
    }),
  },
  {
    id: 'photos-by-date',
    category: 'Files',
    title: 'Name photos by date',
    summary: 'Put the date in front of photo names (2026-12-16 IMG_0042.jpg), then upload them.',
    icon: 'PencilLine',
    questions: [
      { key: 'folder', type: 'local-folder', label: 'Photo folder', placeholder: localDefault('C:\\Users\\me\\Pictures\\Camera', '~/Pictures/Camera') },
      { key: 'pattern', type: 'text', label: 'Files like', default: '*.jpg, *.jpeg, *.png, *.heic' },
      { key: 'server', type: 'server', label: 'Then upload to (optional)', optional: true },
      { key: 'remote', type: 'path', label: 'Into its folder', placeholder: '/photos', default: '/photos', server: 'server' },
    ],
    build: (a) => ({
      description: 'Run it by hand, or from the right-click menu on a folder. Names that already start with a date are left alone.',
      trigger: { type: 'manual' },
      steps: [
        step('for-each', { in: local(a.folder), pattern: a.pattern, what: 'files' }, {
          children: [
            step('if', { condition: 'compare', left: '{item.name}', op: 'matches', right: '????-??-?? *' }, {
              children: [],
              elseChildren: [step('rename', { target: item, newName: '{item.modified:yyyy-MM-dd} {item.name}' })],
            }),
          ],
        }),
        ...(a.server ? [step('sync', { from: local(a.folder), to: at(a.server, a.remote) })] : []),
      ],
    }),
  },
  {
    id: 'encrypt-upload',
    category: 'Backups',
    title: 'Encrypt, then upload',
    summary: 'Sensitive files are encrypted with your password before they leave this computer.',
    icon: 'Lock',
    questions: [
      { key: 'folder', type: 'local-folder', label: 'Folder with the files', placeholder: localDefault('C:\\Users\\me\\Documents\\Contracts', '~/Documents/contracts') },
      { key: 'server', type: 'server', label: 'Upload to' },
      { key: 'remote', type: 'path', label: 'Into its folder', placeholder: '/vault', default: '/vault', server: 'server' },
      { key: 'password', type: 'secret', label: 'Password', help: 'Needed to open the files again (FilePilot → Decrypt). Saved with the workflow on this computer.' },
    ],
    build: (a) => ({
      description: 'Each new or changed file is encrypted (.enc), uploaded, and the local .enc copy removed.',
      trigger: { type: 'manual', inFileMenu: false },
      steps: [
        step('for-each', { in: local(a.folder), what: 'files', onlyNew: true }, {
          children: [
            step('if', { condition: 'compare', left: '{item.ext}', op: 'equals', right: 'enc' }, {
              children: [],
              elseChildren: [
                step('encrypt', { file: '{item.path}', output: '{item.path}.enc', password: a.password }),
                step('copy', { from: local('{item.path}.enc'), to: at(a.server, a.remote) }),
                step('delete', { target: local('{item.path}.enc') }),
              ],
            }),
          ],
        }),
      ],
    }),
  },
  {
    id: 'alert-failed',
    category: 'Alerts',
    title: 'Tell a channel when a transfer fails',
    summary: 'Post the file, server and error to Slack, Teams or Discord whenever a transfer fails.',
    icon: 'BellRing',
    questions: [
      { key: 'webhook', type: 'webhook', label: 'Channel webhook address' },
      { key: 'server', type: 'server', label: 'Only for this server (optional)', optional: true },
    ],
    build: (a) => ({
      description: 'Runs on its own whenever a transfer fails.',
      trigger: { type: 'event', event: 'transfer_failed', profileId: a.server || null },
      steps: [step('webhook', { url: a.webhook, message: '⚠️ {file} failed on {server}: {error}' })],
    }),
  },
  {
    id: 'mirror',
    category: 'Backups',
    title: 'Mirror a folder to another cloud',
    summary: 'Every night, copy what is new from one server or bucket to another (S3, B2, Drive…).',
    icon: 'RefreshCcw',
    questions: [
      { key: 'from', type: 'server', label: 'From' },
      { key: 'fromPath', type: 'path', label: 'Folder or bucket path', placeholder: 'photos/', server: 'from' },
      { key: 'to', type: 'server', label: 'To' },
      { key: 'toPath', type: 'path', label: 'Folder or bucket path', placeholder: 'photos-backup/', server: 'to' },
      { key: 'time', type: 'time', label: 'Every day at', default: '01:00' },
    ],
    build: (a) => ({
      description: 'Copies new and changed files only; nothing is deleted on either side.',
      trigger: daily(a.time),
      steps: [step('sync', { from: at(a.from, a.fromPath), to: at(a.to, a.toPath) })],
    }),
  },
];

export const RECIPE_CATEGORIES: RecipeCategory[] = ['Backups', 'Websites', 'Files', 'Alerts'];

/** Answers with the defaults filled in. */
export function defaultAnswers(r: Recipe): Answers {
  const a: Answers = {};
  for (const q of r.questions) {
    if ('default' in q && q.default !== undefined) a[q.key] = String(q.default);
  }
  return a;
}

/** Questions still to answer (empty and not optional). */
export function missingAnswers(r: Recipe, a: Answers): Question[] {
  return r.questions.filter((q) => {
    if ('optional' in q && q.optional) return false;
    // A path for an optional server that was left empty.
    if (q.type === 'path' && q.server && !a[q.server]) {
      const server = r.questions.find((x) => x.key === q.server);
      if (server && 'optional' in server && server.optional) return false;
    }
    return !String(a[q.key] ?? '').trim();
  });
}

/** The workflow a recipe makes (not saved). */
export function workflowFromRecipe(r: Recipe, a: Answers, name?: string): Workflow {
  const built = r.build(a);
  const now = new Date().toISOString();
  return {
    id: `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || r.title,
    description: built.description,
    enabled: true,
    trigger: built.trigger,
    mode: 'blocks',
    steps: built.steps,
    allowProduction: built.allowProduction,
    createdAt: now,
    updatedAt: now,
  };
}
