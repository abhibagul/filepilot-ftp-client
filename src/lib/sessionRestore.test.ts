// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const getSetting = vi.fn(async () => 'false');
vi.mock('./tauri-api', async (orig) => ({ ...(await orig<typeof import('./tauri-api')>()), getSetting: () => getSetting() }));

import { dropRepeats, restoreSession } from './sessionRestore';

const server = { type: 'file-browser' as const, title: '86.38.243.53', profileId: 'p1', remotePath: '/home/u/www' };
const local = { type: 'file-browser' as const, title: 'Local Session', localPath: 'C:\\Users\\me' };

describe('restoring the last session', () => {
  it('keeps each tab once (a session that grew to 21 copies)', () => {
    const grown = { tabs: [server, server, server, local, server, local, local, local, server, local, local, local, local, local, local, local, server, local, local, local, server], active: 20 };
    const out = dropRepeats(grown);
    expect(out.tabs).toEqual([server, local]);
    expect(out.active).toBe(0);
  });

  it('keeps different tabs, and the one that was in front', () => {
    const other = { ...server, remotePath: '/home/u/logs' };
    const out = dropRepeats({ tabs: [server, local, other, server], active: 2 });
    expect(out.tabs).toEqual([server, local, other]);
    expect(out.active).toBe(2);
    // The title alone does not make it another tab.
    expect(dropRepeats({ tabs: [server, { ...server, title: 'Connecting...' }], active: 1 })).toEqual({ tabs: [server], active: 0 });
  });

  it('runs once, even when started twice at the same time', async () => {
    await Promise.all([restoreSession(), restoreSession()]);
    await restoreSession();
    expect(getSetting).toHaveBeenCalledTimes(1);
  });
});
