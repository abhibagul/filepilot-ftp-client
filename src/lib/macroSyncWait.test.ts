import { describe, expect, it, vi } from 'vitest';

// The sync engine answers at once: its "finished" event arrives before
// run_sync_once returns (a sync with nothing to copy).
type Handler = (e: { payload: unknown }) => void;
const handlers: Handler[] = [];
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_name: string, h: Handler) => {
    handlers.push(h);
    return () => handlers.splice(handlers.indexOf(h), 1);
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd !== 'run_sync_once') return null;
    for (const h of [...handlers]) h({ payload: { job_id: 'other', status: 'failed', message: 'not ours' } });
    for (const h of [...handlers]) h({ payload: { job_id: 'job-1', status: 'completed', message: 'nothing to copy' } });
    return { job_id: 'job-1', transfer_id: 't-1' };
  }),
}));

import { createApi } from './macroSandbox';

describe('a workflow sync step', () => {
  it('finishes when the sync ends before it was told the job id, and stops listening', async () => {
    const api = createApi(() => {});
    const result = await Promise.race([
      api.sync('local', 'C:/a', 'local', 'C:/b'),
      new Promise((r) => setTimeout(() => r('hung'), 500)),
    ]);
    expect(result).toMatchObject({ status: 'completed', message: 'nothing to copy', jobId: 'job-1' });
    expect(handlers).toHaveLength(0);
  });
});
