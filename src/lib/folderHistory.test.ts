// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { canGo, goBack, goForward, recordVisit, resetFolderHistory } from './folderHistory';
import { useFileSystemStore } from '../stores/fileSystemStore';

/** A pane that "lists" any folder: it moves there and reports the visit, as the store does. */
function fakePane(conn = 'local') {
  const visit = async (path: string) => {
    const from = useFileSystemStore.getState().localPath;
    useFileSystemStore.setState({ localPath: path });
    recordVisit('t1', 'local', conn, from, path);
  };
  useFileSystemStore.setState({
    tabs: [{ id: 't1', type: 'file-browser', connectionId: null } as never],
    activeTabId: 't1',
    localPath: '/start',
    navigateLocal: visit as never,
  });
  return visit;
}

beforeEach(() => resetFolderHistory());

describe('back and forward', () => {
  it('steps back and forward through the folders visited', async () => {
    const open = fakePane();
    await open('/start'); // first listing: nothing to go back to
    expect(canGo('t1', 'local')).toEqual({ back: false, forward: false });
    await open('/a');
    await open('/a/b');
    expect(canGo('t1', 'local')).toEqual({ back: true, forward: false });

    await goBack('local');
    expect(useFileSystemStore.getState().localPath).toBe('/a');
    await goBack('local');
    expect(useFileSystemStore.getState().localPath).toBe('/start');
    expect(canGo('t1', 'local')).toEqual({ back: false, forward: true });
    expect(await goBack('local')).toBe(false);

    await goForward('local');
    await goForward('local');
    expect(useFileSystemStore.getState().localPath).toBe('/a/b');
  });

  it('a new folder after going back drops the forward list; a refresh is no visit', async () => {
    const open = fakePane();
    await open('/start');
    await open('/a');
    await open('/a'); // refresh
    await goBack('local');
    expect(useFileSystemStore.getState().localPath).toBe('/start');
    await open('/c');
    expect(canGo('t1', 'local')).toEqual({ back: true, forward: false });
    await goBack('local');
    expect(useFileSystemStore.getState().localPath).toBe('/start');
  });

  it('starts again when the pane shows another server', async () => {
    const open = fakePane('server-1');
    await open('/start');
    await open('/var/www');
    expect(canGo('t1', 'local').back).toBe(true);
    // The pane now shows another server: its paths are not the old server's.
    recordVisit('t1', 'local', 'server-2', '/var/www', '/home/me');
    expect(canGo('t1', 'local')).toEqual({ back: false, forward: false });
  });
});

import { goUp, parentOf } from './folderHistory';

describe('one folder up', () => {
  it('goes to the folder above, and not above the top', async () => {
    const navigateLocal = vi.fn(async (p: string) => useFileSystemStore.setState({ localPath: p }));
    useFileSystemStore.setState({
      tabs: [{ id: 't1', type: 'file-browser', connectionId: null } as never],
      activeTabId: 't1',
      leftConnectionId: null,
      localPath: '/home/me/site',
      navigateLocal: navigateLocal as never,
    });
    expect(parentOf('local')).toBe('/home/me');
    expect(await goUp('local')).toBe(true);
    expect(navigateLocal).toHaveBeenCalledWith('/home/me');
    useFileSystemStore.setState({ localPath: '/' });
    expect(parentOf('local')).toBeNull();
    expect(await goUp('local')).toBe(false);
  });
});
