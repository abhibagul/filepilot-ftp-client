import { describe, expect, it } from 'vitest';
import { barFor, emptyBatch } from './taskbarProgress';
import type { TransferProgress, TransferStatus } from '../types/transfer';

const t = (id: string, transferred: number, total: number | undefined, status: TransferStatus = 'inprogress'): TransferProgress => ({
  id,
  source_path: `/a/${id}`,
  dest_path: `/b/${id}`,
  is_upload: true,
  total_bytes: total,
  transferred_bytes: transferred,
  speed_bps: 0,
  status,
});

describe('taskbar progress', () => {
  it('is cleared when nothing runs', () => {
    expect(barFor([], emptyBatch())).toEqual({ status: 'none', progress: 0 });
  });

  it('adds up everything running', () => {
    expect(barFor([t('a', 50, 100), t('b', 0, 100)], emptyBatch())).toEqual({ status: 'normal', progress: 25 });
  });

  it('keeps what already finished, so it never goes back', () => {
    // 200 bytes done earlier, 50 of 200 now: 250 of 400.
    expect(barFor([t('c', 50, 200)], { doneBytes: 200, failed: false })).toEqual({ status: 'normal', progress: 62 });
  });

  it('moves without a size, is yellow when all is paused, red after a failure', () => {
    expect(barFor([t('a', 10, undefined)], emptyBatch()).status).toBe('indeterminate');
    expect(barFor([t('a', 10, 100, 'paused')], emptyBatch())).toEqual({ status: 'paused', progress: 10 });
    expect(barFor([t('a', 10, 100, 'paused'), t('b', 0, 100)], emptyBatch()).status).toBe('normal');
    expect(barFor([t('a', 10, 100)], { doneBytes: 0, failed: true }).status).toBe('error');
    expect(barFor([], { doneBytes: 0, failed: true })).toEqual({ status: 'error', progress: 100 });
  });

  it('is never full or empty while running', () => {
    expect(barFor([t('a', 100, 100)], emptyBatch()).progress).toBe(99);
    expect(barFor([t('a', 0, 1_000_000)], emptyBatch()).progress).toBe(1);
  });
});
