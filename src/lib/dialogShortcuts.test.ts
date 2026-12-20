// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { installHistoryKeys, recordVisit, resetFolderHistory } from './folderHistory';
import { dialogOpen } from './shortcuts';
import { useFileSystemStore } from '../stores/fileSystemStore';

const openDialog = () => {
  const d = document.createElement('div');
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-modal', 'true');
  document.body.appendChild(d);
  return d;
};

afterEach(() => {
  document.body.innerHTML = '';
  resetFolderHistory();
});

describe('shortcuts with a dialog open', () => {
  it('knows when a dialog is open', () => {
    expect(dialogOpen()).toBe(false);
    const d = openDialog();
    expect(dialogOpen()).toBe(true);
    d.remove();
    expect(dialogOpen()).toBe(false);
  });

  it('Alt+Left does not move the pane behind a dialog', async () => {
    const navigateLocal = vi.fn(async () => {});
    useFileSystemStore.setState({
      tabs: [{ id: 't1', type: 'file-browser', connectionId: null } as never],
      activeTabId: 't1',
      localPath: '/b',
      activePane: 'local',
      navigateLocal: navigateLocal as never,
    });
    recordVisit('t1', 'local', 'local', '', '/a');
    recordVisit('t1', 'local', 'local', '/a', '/b');
    const uninstall = installHistoryKeys();
    const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true }));

    openDialog();
    press();
    await Promise.resolve();
    expect(navigateLocal).not.toHaveBeenCalled();

    document.body.innerHTML = '';
    press();
    await Promise.resolve();
    expect(navigateLocal).toHaveBeenCalledWith('/a');
    uninstall();
  });
});
