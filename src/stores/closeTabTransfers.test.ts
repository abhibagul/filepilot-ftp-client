// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ resolved_path: '/', entries: [] })) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { useFileSystemStore } from './fileSystemStore';
import { useConnectionStore } from './connectionStore';
import { useTransferStore } from './transferStore';
import type { TransferProgress } from '../types/transfer';

const tab = (id: string, connectionId: string | null) =>
  ({ id, title: id, type: 'file-browser', connectionId, leftConnectionId: null, localPath: 'C:/', remotePath: '/' }) as never;
const transfer = (status: TransferProgress['status']): TransferProgress =>
  ({ id: 'x1', source_path: 'a', dest_path: 'b', is_upload: true, transferred_bytes: 0, speed_bps: 0, status, connection_id: 'c1' }) as TransferProgress;
const settle = () => new Promise((r) => setTimeout(r, 0));

let disconnect: ReturnType<typeof vi.fn>;
beforeEach(() => {
  disconnect = vi.fn(async () => {});
  useConnectionStore.setState({ sessions: { c1: { info: { connection_id: 'c1' } } } as never, disconnect: disconnect as never });
  useTransferStore.setState({ transfers: new Map() });
  useFileSystemStore.setState({ tabs: [tab('a', 'c1'), tab('b', null)], activeTabId: 'a' });
});

describe('closing the last tab of a server', () => {
  it('disconnects it at once when nothing is transferring', async () => {
    useFileSystemStore.getState().closeTab('a');
    await settle();
    expect(disconnect).toHaveBeenCalledWith('c1');
  });

  it('waits for its queued and running transfers to end first', async () => {
    useTransferStore.setState({ transfers: new Map([['x1', transfer('queued')]]) });
    useFileSystemStore.getState().closeTab('a');
    await settle();
    expect(disconnect).not.toHaveBeenCalled();
    useTransferStore.setState({ transfers: new Map([['x1', transfer('inprogress')]]) });
    await settle();
    expect(disconnect).not.toHaveBeenCalled();
    useTransferStore.setState({ transfers: new Map([['x1', transfer('completed')]]) });
    await settle();
    expect(disconnect).toHaveBeenCalledWith('c1');
  });

  it('stays connected if a tab shows the server again meanwhile', async () => {
    useTransferStore.setState({ transfers: new Map([['x1', transfer('inprogress')]]) });
    useFileSystemStore.getState().closeTab('a');
    await settle();
    useFileSystemStore.setState({ tabs: [tab('b', null), tab('c', 'c1')] });
    useTransferStore.setState({ transfers: new Map() });
    await settle();
    expect(disconnect).not.toHaveBeenCalled();
  });
});
