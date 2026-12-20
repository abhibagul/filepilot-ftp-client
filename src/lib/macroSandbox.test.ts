import { beforeEach, describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';

// The app side of the sandbox, with the Tauri calls replaced.
const calls: string[] = [];
vi.mock('./tauri-api', () => ({
  listLocalDirectory: vi.fn(async (path: string) => ({
    entries: [{ name: 'old.tmp', path: `${path}/old.tmp`, entry_type: 'file', size: 3 }],
  })),
  listDirectory: vi.fn(async (_id: string, path: string) => ({
    entries: [{ name: 'site', path: `${path}/site`.replace('//', '/'), entry_type: 'directory', size: 0 }],
  })),
  deleteEntry: vi.fn(async (id: string, path: string) => {
    calls.push(`delete ${id} ${path}`);
  }),
  migrateFolders: vi.fn(async () => {
    calls.push('migrate');
    return 'transfer-1';
  }),
  createDirectory: vi.fn(async (id: string, path: string) => {
    calls.push(`mkdir ${id} ${path}`);
  }),
  connect: vi.fn(),
}));
// A folder copy's report: where its files went.
const reports: Record<string, { copied_paths?: string[] }> = {};
vi.mock('../stores/transferStore', () => ({
  waitForTransfer: vi.fn(async () => ({ status: 'completed' })),
  useTransferStore: { getState: () => ({ reports }) },
}));

import { useConnectionStore } from '../stores/connectionStore';
import { createApi, describeRun, resolveConnection, runMacroInSandbox } from './macroSandbox';

const profile = (id: string, name: string) => ({ id, name, host: `${id}.example.com`, protocol: 'sftp' }) as never;

beforeEach(() => {
  calls.length = 0;
  useConnectionStore.setState({
    profiles: [profile('p1', 'Shop server'), profile('p2', 'Blog')],
    sessions: {
      'conn-1': { info: { connection_id: 'conn-1', host: 'p1.example.com', protocol: 'sftp', connected: true }, profileId: 'p1' },
    } as never,
  });
});

describe('connections in scripts', () => {
  it('means this computer for null and "local"', async () => {
    expect(await resolveConnection(null)).toBe('local');
    expect(await resolveConnection('local')).toBe('local');
  });

  it('accepts an open connection id, or a saved name in any case', async () => {
    expect(await resolveConnection('conn-1')).toBe('conn-1');
    expect(await resolveConnection('shop SERVER')).toBe('conn-1');
    expect(await resolveConnection('p1')).toBe('conn-1');
  });

  it('names the saved connections when a name is wrong', async () => {
    await expect(resolveConnection('replace-with-active-conn-id')).rejects.toThrow(
      "No saved connection named 'replace-with-active-conn-id'. Your saved connections: 'Shop server', 'Blog'."
    );
  });
});

describe('test runs', () => {
  it('report what would change and change nothing', async () => {
    const log: string[] = [];
    const fp = createApi((l) => log.push(l), true);
    await fp.copy(null, 'C:/Reports', 'Shop server', '/backups');
    await fp.delete(null, 'C:/temp/old.tmp');
    await fp.mkdir('Shop server', '/backups/2026');
    expect(calls).toEqual([]);
    expect(log).toEqual([
      '[test run] Would copy C:/Reports → Shop server:/backups',
      '[test run] Would delete C:/temp/old.tmp',
      '[test run] Would create the folder Shop server:/backups/2026',
    ]);
  });

  it('still fail on what would fail for real', async () => {
    const fp = createApi(() => {}, true);
    await expect(fp.delete(null, 'C:/temp/missing.txt')).rejects.toThrow('Not found');
  });

  it('do the work in a real run', async () => {
    const fp = createApi(() => {}, false);
    await fp.delete(null, 'C:/temp/old.tmp');
    await fp.copy(null, 'C:/Reports', 'Shop server', '/backups');
    expect(calls).toEqual(['delete local C:/temp/old.tmp', 'migrate']);
  });

  it('note what they changed on servers, for later steps', async () => {
    const changed: unknown[] = [];
    const fp = createApi(() => {}, false, (c) => changed.push(c));
    reports['transfer-1'] = { copied_paths: ['/backups/Reports/a.pdf', '/backups/Reports/b.pdf'] };
    const dest = await resolveConnection('Shop server');
    await fp.copy(null, 'C:/Reports', 'Shop server', '/backups/Reports');
    await fp.delete('Shop server', '/old/site');
    expect(changed).toEqual([
      { connectionId: dest, path: '/backups/Reports/a.pdf', change: 'upload' },
      { connectionId: dest, path: '/backups/Reports/b.pdf', change: 'upload' },
      { connectionId: dest, path: '/old/site', change: 'delete', isDir: true },
    ]);
    // Nothing for this computer.
    changed.length = 0;
    await fp.copy('Shop server', '/a', null, 'C:/a');
    expect(changed).toEqual([]);
  });
});

// ── Whole runs, with the worker's script in a bare context ─────────────────

const blobs = new Map<string, Blob>();
let blobSeq = 0;
URL.createObjectURL = (b: Blob) => {
  const url = `blob:test-${++blobSeq}`;
  blobs.set(url, b);
  return url;
};
URL.revokeObjectURL = () => {};

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private ctx: Record<string, any> = {};
  private ready: Promise<void>;
  constructor(url: string) {
    this.ready = blobs.get(url)!.text().then((code) => {
      const ctx: Record<string, any> = { Proxy, Promise, Map, Error, String, JSON, setTimeout, Date };
      ctx.self = ctx;
      ctx.postMessage = (m: unknown) => setTimeout(() => this.onmessage?.({ data: m }));
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      this.ctx = ctx;
    });
  }
  postMessage(m: unknown) {
    void this.ready.then(() => this.ctx.onmessage({ data: m }));
  }
  terminate() {}
}
(globalThis as any).Worker = FakeWorker;

describe('run results', () => {
  it('count a failed call even when the script catches it', async () => {
    const log: string[] = [];
    const code = `
      try {
        await fp.copy(null, 'C:/Users/Public/Documents', 'replace-with-active-conn-id', '/backups/documents');
        fp.log('Backup finished');
      } catch (err) {
        fp.log('Backup failed: ' + err.message);
      }`;
    const result = await runMacroInSandbox(code, { onLog: (l) => log.push(l) });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0].call).toBe('copy');
    expect(log[0]).toMatch(/^Backup failed: No saved connection named/);
    expect(describeRun(result)).toMatch(/^Finished with 1 problem: fp\.copy: No saved connection/);
  });

  it('finish cleanly when every call worked', async () => {
    const result = await runMacroInSandbox(`const files = await fp.list(null, 'C:/temp'); fp.log(files.length);`, {
      onLog: () => {},
    });
    expect(result.problems).toEqual([]);
    expect(describeRun(result)).toBe('Finished');
  });

  it('report an uncaught error as failed', async () => {
    await expect(runMacroInSandbox(`await fp.delete(null, 'C:/temp/nope');`, { onLog: () => {} })).rejects.toThrow(
      'Not found'
    );
    expect(describeRun(undefined, new Error('Not found: C:/temp/nope'))).toBe('Failed: Not found: C:/temp/nope');
  });
});
