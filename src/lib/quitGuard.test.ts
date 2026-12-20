// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { markUnsaved, quitWarning } from './quitGuard';
import { useTransferStore } from '../stores/transferStore';

const t = (id: string, status: string) => [id, { id, status }] as const;

beforeEach(() => {
  useTransferStore.setState({ transfers: new Map() });
  markUnsaved('e1', false);
});

describe('quitting', () => {
  it('is quiet when nothing would be lost', () => {
    useTransferStore.setState({ transfers: new Map([t('a', 'completed'), t('b', 'failed')]) as never });
    expect(quitWarning()).toBeNull();
  });

  it('names unfinished transfers and unsaved edits', () => {
    useTransferStore.setState({ transfers: new Map([t('a', 'inprogress'), t('b', 'queued'), t('c', 'completed')]) as never });
    expect(quitWarning()).toBe('2 transfers are not finished and will stop.');
    markUnsaved('e1', true);
    expect(quitWarning()).toBe('2 transfers are not finished and will stop, and changes in the editor have not been saved.');
    useTransferStore.setState({ transfers: new Map() });
    expect(quitWarning()).toBe('Changes in the editor have not been saved.');
  });
});
