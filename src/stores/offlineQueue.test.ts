// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const started: string[] = [];
vi.mock('../lib/tauri-api', async (orig) => ({
  ...(await orig<typeof import('../lib/tauri-api')>()),
  uploadFile: vi.fn(async (conn: string, local: string) => {
    await new Promise((r) => setTimeout(r, 5));
    started.push(`${conn} ${local}`);
    return 't';
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { useTransferStore } from './transferStore';
import { useConnectionStore } from './connectionStore';
import { useToastStore } from './toastStore';

const session = (id: string, profileId: string) => ({ info: { connection_id: id }, profileId, request: {} });
const item = (id: string, conn: string, profile: string) => ({ id, is_upload: true, local_path: `C:/${id}`, remote_path: `/${id}`, connection_id: conn, profile_id: profile, file_name: id });

beforeEach(() => {
  started.length = 0;
  useToastStore.setState({ toasts: [] });
  useConnectionStore.setState({ sessions: {}, profiles: [{ id: 'p1', name: 'Shop' }] as never });
  useTransferStore.setState({ isOnline: false, offlineQueue: [] });
});

describe('transfers queued while offline', () => {
  it('start on a new connection to the same saved server', async () => {
    useConnectionStore.setState({ sessions: { c2: session('c2', 'p1') } as never });
    useTransferStore.setState({ isOnline: true, offlineQueue: [item('a', 'c1', 'p1')] });
    await useTransferStore.getState().processOfflineQueue();
    expect(started).toEqual(['c2 C:/a']);
    expect(useTransferStore.getState().offlineQueue).toEqual([]);
  });

  it('say what they wait for when the server is not connected, and start once it is', async () => {
    useTransferStore.setState({ isOnline: true, offlineQueue: [item('a', 'c1', 'p1')] });
    await useTransferStore.getState().processOfflineQueue();
    expect(started).toEqual([]);
    expect(useToastStore.getState().toasts.map((t) => t.message)).toContain('1 queued transfer waits until you connect to Shop.');
    useConnectionStore.setState({ sessions: { c3: session('c3', 'p1') } as never });
    await vi.waitFor(() => expect(started).toEqual(['c3 C:/a']));
  });

  it('are started once even when asked twice at the same time', async () => {
    useConnectionStore.setState({ sessions: { c1: session('c1', 'p1') } as never });
    useTransferStore.setState({ isOnline: true, offlineQueue: [item('a', 'c1', 'p1'), item('b', 'c1', 'p1')] });
    await Promise.all([useTransferStore.getState().processOfflineQueue(), useTransferStore.getState().processOfflineQueue()]);
    expect(started.sort()).toEqual(['c1 C:/a', 'c1 C:/b']);
  });
});
