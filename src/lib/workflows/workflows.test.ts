import { beforeEach, describe, expect, it, vi } from 'vitest';

// A small file system for this computer ('local') and open connections.
interface Node {
  dir: boolean;
  size: number;
  modified: string;
}
const fs = new Map<string, Node>();
const ops: string[] = [];
const key = (conn: string, path: string) => `${conn}|${path.replace(/[/\\]+$/, '') || '/'}`;
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
function put(conn: string, path: string, node: Partial<Node> = {}) {
  fs.set(key(conn, path), { dir: false, size: 10, modified: days(0), ...node });
}
function list(conn: string, folder: string) {
  const prefix = key(conn, folder);
  if (!fs.has(prefix)) throw new Error(`No such folder: ${folder}`);
  const entries = [];
  for (const [k, n] of fs) {
    if (!k.startsWith(prefix + (prefix.endsWith('/') ? '' : '/')) && !k.startsWith(prefix + '\\')) continue;
    const rest = k.slice(prefix.length + (prefix.endsWith('/') ? 0 : 1));
    if (!rest || /[/\\]/.test(rest)) continue;
    const path = k.slice(conn.length + 1);
    entries.push({ name: rest, path, entry_type: n.dir ? 'directory' : 'file', size: n.size, modified: n.modified });
  }
  return { entries };
}

vi.mock('../tauri-api', () => ({
  listLocalDirectory: vi.fn(async (p: string) => list('local', p)),
  listDirectory: vi.fn(async (c: string, p: string) => list(c, p)),
  deleteEntry: vi.fn(async (c: string, p: string) => {
    ops.push(`delete ${c} ${p}`);
    fs.delete(key(c, p));
  }),
  migrateFolders: vi.fn(async (src: string | null, sp: string, dest: string | null, dp: string) => {
    ops.push(`copy ${src ?? 'local'} ${sp} -> ${dest ?? 'local'} ${dp}`);
    return 't1';
  }),
  createDirectory: vi.fn(async (c: string, p: string) => {
    ops.push(`mkdir ${c} ${p}`);
    put(c, p, { dir: true });
  }),
  renameEntry: vi.fn(async (c: string, a: string, b: string) => {
    ops.push(`rename ${c} ${a} -> ${b}`);
  }),
  writeFileContent: vi.fn(async (c: string, p: string) => {
    ops.push(`write ${c} ${p}`);
  }),
  previewMigration: vi.fn(async () => ({ files: 5, bytes: 50, to_copy: 2, bytes_to_copy: 20, unchanged: 3, links_skipped: 0 })),
  generateShareLink: vi.fn(async (c: string, p: string, secs: number) => {
    ops.push(`link ${c} ${p} ${secs}`);
    return `https://files.example.com${p}?expires=${secs}`;
  }),
}));
vi.mock('../../stores/transferStore', () => ({ waitForTransfer: vi.fn(async () => ({ status: 'completed' })), useTransferStore: { getState: () => ({ reports: {} }) } }));
vi.mock('../notifications', () => ({ notifyDesktop: vi.fn(async () => {}) }));

import { useConnectionStore } from '../../stores/connectionStore';
import { fillTokens, formatDate } from './tokens';
import { parseCron, lastDueBetween } from './cron';
import { runWorkflow } from './engine';
import { newStep } from './catalog';
import { migrateToWorkflows } from './migrate';
import { dueWorkflows, missedWorkflows } from '../../stores/workflowStore';
import type { Step, Workflow } from './types';

const profile = (id: string, name: string, production = false) =>
  ({ id, name, host: `${id}.example.com`, protocol: 'sftp', options: production ? { ui_production: 'true' } : {}, tags: [] }) as never;

let seq = 0;
function step(kind: string, params: Record<string, unknown> = {}, extra: Partial<Step> = {}): Step {
  const s = newStep(kind, `s${++seq}`);
  return { ...s, params: { ...s.params, ...params }, ...extra };
}
function workflow(steps: Step[], extra: Partial<Workflow> = {}): Workflow {
  return {
    id: 'wf1',
    name: 'Test',
    enabled: true,
    trigger: { type: 'manual' },
    mode: 'blocks',
    steps,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...extra,
  };
}

beforeEach(() => {
  fs.clear();
  ops.length = 0;
  useConnectionStore.setState({
    profiles: [profile('p1', 'Shop server'), profile('p2', 'Live', true)],
    sessions: {
      c1: { info: { connection_id: 'c1', host: 'p1.example.com', protocol: 'sftp', connected: true }, profileId: 'p1' },
      c2: { info: { connection_id: 'c2', host: 'p2.example.com', protocol: 'sftp', connected: true }, profileId: 'p2' },
      c3: {
        info: { connection_id: 'c3', host: 'bucket', protocol: 's3', connected: true, capabilities: { can_presign: true } },
        profileId: 'p3',
      },
    } as never,
  });
  put('local', 'C:/logs', { dir: true });
  put('local', 'C:/logs/new.log', { modified: days(1) });
  put('local', 'C:/logs/old.log', { modified: days(40) });
  put('local', 'C:/logs/older.log', { modified: days(90) });
  put('local', 'C:/logs/notes.txt', { modified: days(50) });
  put('c1', '/backups', { dir: true });
  for (let i = 1; i <= 5; i++) put('c1', `/backups/site-${i}.zip`, { modified: days(10 - i) });
});

describe('tokens', () => {
  const now = new Date(2026, 11, 16, 14, 30, 5);
  it('fill dates, values and item fields', () => {
    expect(fillTokens('backup-{date}.zip', {}, now)).toBe('backup-2026-12-16.zip');
    expect(fillTokens('{date:yyyy/MM} {time}', {}, now)).toBe('2026/12 14-30-05');
    expect(fillTokens('{item.base}.{item.ext} on {server}', { server: 'Shop', item: { base: 'a', ext: 'csv' } }, now)).toBe('a.csv on Shop');
    expect(fillTokens('{item.modified:yyyy-MM-dd}', { item: { modified: '2026-01-02T10:00:00' } }, now)).toBe('2026-01-02');
  });
  it('keep unknown tokens, so a typo shows', () => {
    expect(fillTokens('{fiel} x', { file: 'a' }, now)).toBe('{fiel} x');
  });
  it('format dates', () => {
    expect(formatDate(now, 'dddd dd MMMM yy')).toBe('Wednesday 16 December 26');
  });
});

describe('schedules', () => {
  it('match standard cron', () => {
    const daily = parseCron('0 2 * * *');
    expect(daily.matches(new Date(2026, 11, 16, 2, 0))).toBe(true);
    expect(daily.matches(new Date(2026, 11, 16, 2, 1))).toBe(false);
    const weekdays = parseCron('30 9 * * MON-FRI');
    expect(weekdays.matches(new Date(2026, 11, 16, 9, 30))).toBe(true); // Wednesday
    expect(weekdays.matches(new Date(2026, 11, 19, 9, 30))).toBe(false); // Saturday
    expect(parseCron('*/15 * * * *').matches(new Date(2026, 0, 1, 3, 45))).toBe(true);
    expect(parseCron('0 0 * * 7').matches(new Date(2026, 11, 20, 0, 0))).toBe(true); // Sunday as 7
  });
  it('match day of month or day of week when both are given', () => {
    const c = parseCron('0 8 1 * MON');
    expect(c.matches(new Date(2026, 11, 1, 8, 0))).toBe(true); // the 1st (a Tuesday)
    expect(c.matches(new Date(2026, 11, 14, 8, 0))).toBe(true); // a Monday
    expect(c.matches(new Date(2026, 11, 15, 8, 0))).toBe(false);
  });
  it('refuse broken schedules', () => {
    expect(() => parseCron('0 25 * * *')).toThrow();
    expect(() => parseCron('every day')).toThrow();
  });
  it('find a run missed while closed', () => {
    const c = parseCron('0 2 * * *');
    expect(lastDueBetween(c, new Date(2026, 11, 14, 12, 0), new Date(2026, 11, 16, 9, 0))).toEqual(new Date(2026, 11, 16, 2, 0));
    expect(lastDueBetween(c, new Date(2026, 11, 16, 3, 0), new Date(2026, 11, 16, 9, 0))).toBeNull();
  });
  it('pick due and missed workflows', () => {
    const wf = workflow([], { trigger: { type: 'schedule', cron: '0 2 * * *', runMissed: true } });
    const minute = new Date(2026, 11, 16, 2, 0);
    expect(dueWorkflows([wf], minute, {})).toHaveLength(1);
    expect(dueWorkflows([wf], minute, { wf1: minute.toISOString() })).toHaveLength(0);
    expect(dueWorkflows([{ ...wf, enabled: false }], minute, {})).toHaveLength(0);
    const missed = missedWorkflows([wf], new Date(2026, 11, 16, 9, 0), { wf1: new Date(2026, 11, 15, 2, 0).toISOString() });
    expect(missed.map((m) => m.missed)).toEqual([new Date(2026, 11, 16, 2, 0)]);
  });
});

describe('running workflows', () => {
  it('copy into a folder, with tokens', async () => {
    const run = await runWorkflow(
      workflow([step('copy', { from: { connection: 'local', path: 'C:/logs/new.log' }, to: { connection: 'p1', path: '/backups/{date:yyyy}' } })])
    );
    expect(run.status).toBe('success');
    expect(run.message).toBe('Finished');
    expect(ops).toEqual([`copy local C:/logs/new.log -> c1 /backups/${new Date().getFullYear()}/new.log`]);
    expect(run.steps[0].title).toBe('Copy C:/logs/new.log into Shop server : /backups/{date:yyyy}');
  });

  it('change nothing in a test run, and say so', async () => {
    const run = await runWorkflow(
      workflow([
        step('for-each', { in: { connection: 'local', path: 'C:/logs' }, pattern: '*.log', olderThanDays: 30 }, {
          children: [step('delete', { target: { connection: 'item', path: '{item.path}' } })],
        }),
      ]),
      { testRun: true }
    );
    expect(ops).toEqual([]);
    expect(run.message).toBe('Test run finished');
    expect(run.steps[0].message).toBe('2 item(s)');
    expect(run.log.filter((l) => l.includes('[test run] Would delete')).length).toBe(2);
  });

  it('do each matching file in a real run, newest first', async () => {
    const run = await runWorkflow(
      workflow([
        step('for-each', { in: { connection: 'local', path: 'C:/logs' }, pattern: '*.log', olderThanDays: 30 }, {
          children: [step('delete', { target: { connection: 'item', path: '{item.path}' } })],
        }),
      ])
    );
    expect(run.status).toBe('success');
    expect(ops).toEqual(['delete local C:/logs/old.log', 'delete local C:/logs/older.log']);
    expect(run.steps[0].items?.map((i) => i.label)).toEqual(['old.log', 'older.log']);
  });

  it('remember files already done with "only new ones"', async () => {
    const wf = workflow([
      step('for-each', { in: { connection: 'local', path: 'C:/logs' }, pattern: '*.log', onlyNew: true }, {
        id: 'loop',
        children: [step('log', { message: 'saw {item.name}' })],
      }),
    ]);
    const seenKeys = new Map<string, Set<string>>();
    const seen = {
      has: (id: string, k: string) => seenKeys.get(id)?.has(k) ?? false,
      add: (id: string, ks: string[]) => seenKeys.set(id, new Set([...(seenKeys.get(id) ?? []), ...ks])),
    };
    const first = await runWorkflow(wf, { seen });
    expect(first.steps[0].message).toBe('3 item(s)');
    put('local', 'C:/logs/newest.log');
    const second = await runWorkflow(wf, { seen });
    expect(second.steps[0].items?.map((i) => i.label)).toEqual(['newest.log']);
  });

  it('keep the newest backups and delete the rest', async () => {
    const run = await runWorkflow(workflow([step('keep-newest', { in: { connection: 'p1', path: '/backups' }, count: 3, pattern: '*.zip' })]));
    expect(ops).toEqual(['delete c1 /backups/site-2.zip', 'delete c1 /backups/site-1.zip']);
    expect(run.steps[0].message).toBe('Deleted 2');
  });

  it('take the "If" branch that is true', async () => {
    const run = await runWorkflow(
      workflow([
        step('if', { condition: 'exists', target: { connection: 'local', path: 'C:/logs/new.log' } }, {
          children: [step('log', { message: 'yes branch' })],
          elseChildren: [step('log', { message: 'no branch' })],
        }),
        step('if', { condition: 'compare', left: '{workflow}', op: 'equals', right: 'test' }, {
          children: [step('log', { message: 'named test' })],
        }),
      ])
    );
    expect(run.log.some((l) => l.includes('yes branch'))).toBe(true);
    expect(run.log.some((l) => l.includes('no branch'))).toBe(false);
    expect(run.log.some((l) => l.includes('named test'))).toBe(true);
  });

  it('stop at a failure, or go on when the step says so', async () => {
    const missing = { target: { connection: 'local', path: 'C:/logs/missing.txt' } };
    const stopped = await runWorkflow(workflow([step('delete', missing), step('log', { message: 'after' })]));
    expect(stopped.status).toBe('failed');
    expect(stopped.message).toMatch(/^Failed: Delete C:\/logs\/missing.txt: Not found/);
    expect(stopped.steps).toHaveLength(1);

    const goOn = await runWorkflow(
      workflow([step('delete', missing, { onError: 'continue' }), step('if', { condition: 'previous-failed' }, { children: [step('log', { message: 'cleanup' })] })])
    );
    expect(goOn.status).toBe('problems');
    expect(goOn.message).toBe('Finished with 1 problem');
    expect(goOn.log.some((l) => l.includes('cleanup'))).toBe(true);
  });

  it('end early at a Stop step', async () => {
    const run = await runWorkflow(workflow([step('stop', { as: 'success', message: 'Nothing to do on {weekday}' }), step('log', { message: 'never' })]));
    expect(run.status).toBe('success');
    expect(run.message).toMatch(/^Finished: Nothing to do on \w+day$/);
    expect(run.log.some((l) => l.includes('never'))).toBe(false);
  });

  it('refuse to change a production server unless allowed', async () => {
    const wf = workflow([step('mkdir', { folder: { connection: 'p2', path: '/var/www/new' } })]);
    const refused = await runWorkflow(wf);
    expect(refused.status).toBe('failed');
    expect(refused.message).toMatch(/Live is marked as a production server/);
    expect(ops).toEqual([]);
    const allowed = await runWorkflow({ ...wf, allowProduction: true });
    expect(allowed.status).toBe('success');
    expect(ops).toEqual(['mkdir c2 /var/www/new']);
  });

  it('use the connection of the event that started it', async () => {
    const run = await runWorkflow(workflow([step('log', { message: '{file} on {server}' }), step('mkdir', { folder: { connection: 'trigger', path: '/archive/{date}' } })]), {
      event: { type: 'upload_completed', file: 'a.csv', server: 'Shop server', connectionId: 'c1' },
    });
    expect(run.status).toBe('success');
    expect(run.log.some((l) => l.includes('a.csv on Shop server'))).toBe(true);
    expect(ops[0]).toMatch(/^mkdir c1 \/archive\/\d{4}-\d\d-\d\d$/);
  });

  it('run another workflow, but not in a loop', async () => {
    const inner = workflow([step('log', { message: 'inner ran' })], { id: 'inner', name: 'Inner' });
    const outer = workflow([step('run-workflow', { workflowId: 'inner' })], { id: 'outer' });
    const run = await runWorkflow(outer, { getWorkflow: (id) => (id === 'inner' ? inner : id === 'outer' ? outer : undefined) });
    expect(run.status).toBe('success');
    expect(run.log.some((l) => l.includes('inner ran'))).toBe(true);
    const loop = workflow([step('run-workflow', { workflowId: 'loop' })], { id: 'loop' });
    const looped = await runWorkflow(loop, { getWorkflow: () => loop });
    expect(looped.status).toBe('failed');
    expect(looped.message).toMatch(/too deeply/);
  });

  it('skip steps that are turned off, and say what an unknown step is', async () => {
    const run = await runWorkflow(workflow([step('log', { message: 'x' }, { enabled: false }), step('plugin:gone/thing', {})]));
    expect(run.steps[0].status).toBe('skipped');
    expect(run.message).toMatch(/Unknown step “plugin:gone\/thing”/);
  });

  it('stop when asked to', async () => {
    const controller = new AbortController();
    controller.abort();
    const run = await runWorkflow(workflow([step('log', { message: 'x' })]), { signal: controller.signal });
    expect(run.status).toBe('stopped');
  });
});

describe('moving old things to workflows', () => {
  const macro = { id: 'm1', name: 'Backup', code: "fp.log('hi')" };
  const rule = {
    id: 'r1',
    name: 'After upload',
    enabled: true,
    event: 'upload_completed' as const,
    filePattern: '*.csv',
    action: { type: 'run_script' as const, scriptId: 'm1' },
  };
  const hook = { id: 'r2', name: 'Tell Slack', enabled: false, event: 'transfer_failed' as const, action: { type: 'webhook' as const, url: 'https://hooks.slack.com/x', message: '{file} failed' } };
  const job = {
    id: 'j1',
    name: 'Nightly',
    source_profile: null,
    source_path: 'C:/site',
    dest_profile: 'p1',
    dest_path: '/var/www',
    direction: 'upload',
    schedule: '0 2 * * *',
    enabled: 1,
    created_at: '2026-01-01 00:00:00',
    options: JSON.stringify({ skip_unchanged: true, concurrency: 4, exclude: ['node_modules', '*.tmp'] }),
  };
  const sshDefault = { id: 'd1', label: 'Disk usage', command: 'df -h' };
  const sshMine = { id: 'x1', label: 'Restart PHP', command: 'sudo systemctl restart php8.2-fpm', category: 'Server' };

  it('convert macros, automations, jobs and SSH macros', () => {
    const { workflows, summary } = migrateToWorkflows({ macros: [macro], rules: [rule, hook], jobs: [job], sshMacros: [sshDefault, sshMine], sshDefaults: [sshDefault] }, []);
    expect(summary).toEqual({ macros: 1, automations: 2, jobs: 1, sshMacros: 1 });
    const byFrom = (kind: string, id: string) => workflows.find((w) => w.migratedFrom?.kind === kind && w.migratedFrom.id === id)!;

    const m = byFrom('macro', 'm1');
    expect(m).toMatchObject({ name: 'Backup', mode: 'code', code: "fp.log('hi')", trigger: { type: 'manual' } });

    const r = byFrom('automation', 'r1');
    expect(r.trigger).toMatchObject({ type: 'event', event: 'upload_completed', filePattern: '*.csv' });
    expect(r.steps[0]).toMatchObject({ kind: 'run-workflow', params: { workflowId: m.id } });

    const h = byFrom('automation', 'r2');
    expect(h.enabled).toBe(false);
    expect(h.steps[0]).toMatchObject({ kind: 'webhook', params: { url: 'https://hooks.slack.com/x', message: '{file} failed' } });

    const j = byFrom('job', 'j1');
    expect(j.trigger).toEqual({ type: 'schedule', cron: '0 2 * * *', runMissed: true });
    expect(j.steps[0]).toMatchObject({
      kind: 'sync',
      params: { from: { connection: 'local', path: 'C:/site' }, to: { connection: 'p1', path: '/var/www' }, exclude: 'node_modules, *.tmp' },
    });

    const s = byFrom('ssh-macro', 'x1');
    expect(s.trigger).toEqual({ type: 'manual', inTerminal: true });
    expect(s.steps[0]).toMatchObject({ kind: 'ssh', params: { server: 'active', commands: 'sudo systemctl restart php8.2-fpm' } });
  });

  it('move each thing once', () => {
    const first = migrateToWorkflows({ macros: [macro], rules: [rule], jobs: [job], sshMacros: [] }, []);
    const again = migrateToWorkflows({ macros: [macro], rules: [rule], jobs: [job], sshMacros: [] }, first.workflows);
    expect(again.workflows).toEqual([]);
  });

  it('runs a moved job as a sync in a test run', async () => {
    const { workflows } = migrateToWorkflows({ macros: [], rules: [], jobs: [job], sshMacros: [] }, []);
    const run = await runWorkflow(workflows[0], { testRun: true });
    expect(run.status).toBe('success');
    expect(run.log.some((l) => l.includes('Would sync C:/site → Shop server:/var/www: copy 2 of 5 file(s), 3 unchanged'))).toBe(true);
  });
});

describe('share link', () => {
  it('makes a link that later steps use as {link}', async () => {
    const run = await runWorkflow(
      workflow([
        step('share-link', { file: { connection: 'c3', path: '/out/report.pdf' }, hours: 48 }),
        step('log', { message: 'Download: {link}' }),
      ])
    );
    expect(run.status).toBe('success');
    expect(ops).toContain('link c3 /out/report.pdf 172800');
    expect(run.log.some((l) => l.includes('Download: https://files.example.com/out/report.pdf?expires=172800'))).toBe(true);
  });

  it('is refused for SFTP and this computer, with the reason', async () => {
    for (const connection of ['c1', 'local']) {
      const run = await runWorkflow(workflow([step('share-link', { file: { connection, path: '/a.pdf' } })]));
      expect(run.status).toBe('failed');
      expect(run.message).toMatch(/only cloud storage/);
    }
    expect(ops.filter((o) => o.startsWith('link'))).toEqual([]);
  });

  it('makes no link in a test run', async () => {
    const run = await runWorkflow(workflow([step('share-link', { file: { connection: 'c3', path: '/a.pdf' }, hours: 500 })]), { testRun: true });
    expect(run.status).toBe('success');
    expect(run.log.some((l) => l.includes('Would make a 168-hour download link'))).toBe(true);
    expect(ops).toEqual([]);
  });
});
