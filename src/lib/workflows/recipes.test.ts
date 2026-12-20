import { beforeEach, describe, expect, it, vi } from 'vitest';

// A small file system: this computer ('local') and open connections.
const fs = new Map<string, { dir: boolean; size: number; modified: string }>();
const ops: string[] = [];
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
const key = (conn: string, path: string) => `${conn}|${norm(path)}`;
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const put = (conn: string, path: string, dir = false, age = 0) => fs.set(key(conn, path), { dir, size: 10, modified: days(age) });
function list(conn: string, folder: string) {
  const prefix = key(conn, folder);
  if (!fs.has(prefix)) throw new Error(`No such folder: ${folder}`);
  const entries = [];
  for (const [k, n] of fs) {
    if (!k.startsWith(prefix + '/')) continue;
    const rest = k.slice(prefix.length + 1);
    if (!rest || rest.includes('/')) continue;
    entries.push({ name: rest, path: k.slice(conn.length + 1), entry_type: n.dir ? 'directory' : 'file', size: n.size, modified: n.modified });
  }
  return { entries };
}
vi.mock('../tauri-api', () => ({
  listLocalDirectory: vi.fn(async (p: string) => list('local', p)),
  listDirectory: vi.fn(async (c: string, p: string) => list(c, p)),
  previewMigration: vi.fn(async () => ({ files: 3, bytes: 30, to_copy: 1, bytes_to_copy: 10, unchanged: 2, links_skipped: 0 })),
  deleteEntry: vi.fn(async (c: string, p: string) => void ops.push(`delete ${c} ${p}`)),
  migrateFolders: vi.fn(async () => {
    ops.push('copy');
    return 't';
  }),
  createDirectory: vi.fn(async (c: string, p: string) => void ops.push(`mkdir ${c} ${p}`)),
  renameEntry: vi.fn(async () => void ops.push('rename')),
  executeSshCommand: vi.fn(async () => {
    ops.push('ssh');
    return '';
  }),
}));
vi.mock('../../stores/transferStore', () => ({ waitForTransfer: vi.fn(async () => ({ status: 'completed' })), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('../notifications', () => ({ notifyDesktop: vi.fn(async () => {}) }));

import { useConnectionStore } from '../../stores/connectionStore';
import { RECIPES, defaultAnswers, missingAnswers, workflowFromRecipe, type Answers } from './recipes';
import { stepDef } from './catalog';
import { allStepsOf } from './tree';
import { runWorkflow } from './engine';

/** Answers a person would give, for every recipe. */
const ANSWERS: Record<string, Answers> = {
  'nightly-backup': { server: 'p1', remote: '/var/www/html', backups: 'D:/Backups/site', keep: '3', time: '02:00', webhook: 'https://hooks.slack.com/x' },
  'deploy-site': { project: 'C:/Projects/site/dist', server: 'p1', remote: '/var/www/html', after: 'php artisan cache:clear' },
  'wordpress-backup': { server: 'p1', wp: '/var/www/html', backups: 'D:/Backups/wp', keep: '14', time: '03:00' },
  'client-delivery': { outbox: 'C:/Outbox', server: 'p1', remote: '/deliveries', minutes: '5' },
  'partner-inbox': { server: 'p1', inbox: '/incoming', pattern: '*.csv', processed: '/processed', local: 'D:/Data/partner', minutes: '15' },
  'clean-logs': { server: 'p1', folder: '/var/log/app', pattern: '*.log', days: '30' },
  'photos-by-date': { folder: 'C:/Photos', pattern: '*.jpg', server: '' },
  'encrypt-upload': { folder: 'C:/Contracts', server: 'p1', remote: '/vault', password: 'secret' },
  'alert-failed': { webhook: 'https://hooks.slack.com/x' },
  mirror: { from: 'p1', fromPath: '/photos', to: 'p1', toPath: '/photos-backup', time: '01:00' },
};

beforeEach(() => {
  fs.clear();
  ops.length = 0;
  useConnectionStore.setState({
    profiles: [{ id: 'p1', name: 'Shop server', host: 'shop.example.com', protocol: 'sftp', options: { ui_production: 'true' }, tags: [] }] as never,
    sessions: { c1: { info: { connection_id: 'c1', host: 'shop.example.com', protocol: 'sftp', connected: true }, profileId: 'p1' } } as never,
    sshCredentials: () => ({ host: 'shop.example.com', port: 22, username: 'me' }) as never,
  });
  for (const [conn, path] of [
    ['local', 'C:/Projects/site/dist'],
    ['local', 'D:/Backups/site'],
    ['local', 'D:/Backups/wp'],
    ['local', 'C:/Outbox'],
    ['local', 'D:/Data/partner'],
    ['local', 'C:/Photos'],
    ['local', 'C:/Contracts'],
    ['c1', '/var/www/html'],
    ['c1', '/incoming'],
    ['c1', '/var/log/app'],
    ['c1', '/photos'],
  ])
    put(conn, path, true);
  for (let i = 1; i <= 5; i++) put('local', `D:/Backups/site/2026-12-0${i}`, true, 10 - i);
  put('local', 'C:/Outbox/offer.pdf');
  put('c1', '/incoming/orders.csv');
  put('c1', '/var/log/app/old.log', false, 90);
  put('c1', '/var/log/app/today.log');
  put('local', 'C:/Photos/IMG_0042.jpg', false, 3);
  put('local', 'C:/Photos/2026-12-01 beach.jpg', false, 15);
  put('local', 'C:/Contracts/nda.pdf');
});

describe('recipes', () => {
  it('cover every recipe in these tests', () => {
    expect(RECIPES.map((r) => r.id).sort()).toEqual(Object.keys(ANSWERS).sort());
  });

  for (const recipe of RECIPES) {
    describe(recipe.title, () => {
      const answers = () => ({ ...defaultAnswers(recipe), ...ANSWERS[recipe.id] });

      it('asks for what it needs', () => {
        expect(missingAnswers(recipe, answers())).toEqual([]);
        const required = recipe.questions.filter((q) => !('optional' in q && q.optional) && !('default' in q && q.default));
        if (required.length) expect(missingAnswers(recipe, {}).length).toBeGreaterThan(0);
      });

      it('makes a workflow of known steps', () => {
        const wf = workflowFromRecipe(recipe, answers());
        for (const s of allStepsOf(wf.steps)) expect(stepDef(s.kind), s.kind).toBeTruthy();
        expect(wf.steps.length).toBeGreaterThan(0);
      });

      it('test-runs without changing anything', async () => {
        const wf = { ...workflowFromRecipe(recipe, answers()), allowProduction: true };
        const run = await runWorkflow(wf, { testRun: true, interactive: true, ask: async () => true });
        expect(run.status, `${run.message}\n${run.log.join('\n')}`).toBe('success');
        expect(ops).toEqual([]);
      });
    });
  }

  it('keeps old backups when the new one fails', async () => {
    const recipe = RECIPES.find((r) => r.id === 'nightly-backup')!;
    const wf = { ...workflowFromRecipe(recipe, { ...defaultAnswers(recipe), ...ANSWERS['nightly-backup'], remote: '/missing' }), allowProduction: true };
    const { migrateFolders } = await import('../tauri-api');
    vi.mocked(migrateFolders).mockRejectedValueOnce(new Error('No such folder: /missing'));
    const run = await runWorkflow(wf, {});
    expect(run.status).toBe('failed');
    expect(run.message).toMatch(/older backups were kept/);
    expect(ops.filter((o) => o.startsWith('delete'))).toEqual([]);
  });

  it('leaves photo names that already start with a date', async () => {
    const recipe = RECIPES.find((r) => r.id === 'photos-by-date')!;
    const run = await runWorkflow(workflowFromRecipe(recipe, { ...defaultAnswers(recipe), ...ANSWERS['photos-by-date'] }), { testRun: true });
    const renames = run.log.filter((l) => l.includes('Would rename'));
    expect(renames).toHaveLength(1);
    expect(renames[0]).toMatch(/IMG_0042\.jpg → \d{4}-\d\d-\d\d IMG_0042\.jpg/);
  });
});
