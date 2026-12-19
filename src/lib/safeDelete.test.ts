// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { announceDelete, deleteQuestion, deleteSafely } from './safeDelete';
import { useSafetyStore, SAFETY_DEFAULTS } from './safety';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';

const confirm = vi.fn(async () => true);
const item = (path: string) => ({ id: `1-${path}`, name: path.split('/').pop()!, original_path: path, deleted_at: 1, is_dir: false });

describe('deleting safely', () => {
  beforeEach(() => {
    invoke.mockReset();
    confirm.mockClear();
    useModalStore.setState({ confirm } as never);
    useSafetyStore.setState({ ...SAFETY_DEFAULTS });
    useToastStore.setState({ toasts: [] });
  });

  it('says what will happen before it happens', () => {
    const one = [{ path: '/var/www/a.txt', isDir: false }];
    expect(deleteQuestion('c1', one)).toMatchObject({ confirmLabel: 'Move to the bin', danger: false });
    expect(deleteQuestion('c1', one).message).toContain('restore it for 30 days');
    expect(deleteQuestion('local', [{ path: 'C:\\a.txt', isDir: false }]).confirmLabel).toBe('Move to the Recycle Bin');
    // Inside the bin, or with the switch off: for good.
    expect(deleteQuestion('c1', [{ path: '/home/u/.filepilot-bin/1-x/a.txt', isDir: false }])).toMatchObject({ confirmLabel: 'Delete permanently', danger: true });
    useSafetyStore.setState({ bin: false });
    expect(deleteQuestion('c1', one)).toMatchObject({ confirmLabel: 'Delete permanently', danger: true });
  });

  it('moves to the server bin, and asks before erasing what could not be moved', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'bin_delete') return [{ path: '/www/a.txt', item: item('/www/a.txt') }, { path: '/www/b.txt', item: null, error: 'Permission denied' }];
      return undefined;
    });
    const r = await deleteSafely('c1', [
      { path: '/www/a.txt', isDir: false },
      { path: '/www/b.txt', isDir: false },
    ]);
    expect(invoke).toHaveBeenCalledWith('bin_delete', { connectionId: 'c1', targets: [{ path: '/www/a.txt' }, { path: '/www/b.txt' }], keepDays: 30 });
    expect(confirm).toHaveBeenCalledWith('Delete permanently?', expect.stringContaining('Permission denied'), expect.objectContaining({ danger: true }));
    expect(invoke).toHaveBeenCalledWith('delete_entry', { connectionId: 'c1', path: '/www/b.txt', isDirectory: false });
    expect(r).toMatchObject({ erased: 1, failures: [] });
    expect(r.binned).toHaveLength(1);
  });

  it('keeps what could not be moved when you say no', async () => {
    confirm.mockResolvedValueOnce(false);
    invoke.mockResolvedValueOnce([{ path: '/www/b.txt', item: null, error: 'Operation not supported' }]);
    const r = await deleteSafely('c1', [{ path: '/www/b.txt', isDir: false }]);
    expect(invoke).not.toHaveBeenCalledWith('delete_entry', expect.anything());
    expect(r.failures[0]).toContain('kept');
  });

  it('sends files on this computer to the Recycle Bin', async () => {
    const r = await deleteSafely('local', [{ path: 'C:\\work\\a.txt', isDir: false }]);
    expect(invoke).toHaveBeenCalledWith('move_to_recycle_bin', { paths: ['C:\\work\\a.txt'] });
    expect(r.recycled).toBe(1);
  });

  it('erases at once when switched off, and inside the bin', async () => {
    useSafetyStore.setState({ bin: false });
    await deleteSafely('c1', [{ path: '/www/a.txt', isDir: false }]);
    expect(invoke).toHaveBeenCalledWith('delete_entry', expect.objectContaining({ path: '/www/a.txt' }));
    useSafetyStore.setState({ bin: true });
    invoke.mockClear();
    await deleteSafely('c1', [{ path: '/home/u/.filepilot-bin/1-x', isDir: true }]);
    expect(invoke).toHaveBeenCalledWith('delete_entry', expect.objectContaining({ path: '/home/u/.filepilot-bin/1-x', isDirectory: true }));
    expect(invoke).not.toHaveBeenCalledWith('bin_delete', expect.anything());
  });

  it('offers Undo, which puts it back', async () => {
    const restored = vi.fn();
    invoke.mockResolvedValue([{ id: '1-/www/a.txt', restored_to: '/www/a.txt' }]);
    announceDelete('c1', { binned: [item('/www/a.txt')], recycled: 0, erased: 0, failures: [] }, restored, vi.fn());
    const toast = useToastStore.getState().toasts[0];
    expect(toast.message).toBe('Moved “a.txt” to the bin');
    expect(toast.actions?.map((a) => a.label)).toEqual(['Undo', 'Open bin']);
    toast.actions![0].onClick();
    await vi.waitFor(() => expect(restored).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('bin_restore', { connectionId: 'c1', ids: ['1-/www/a.txt'] });
  });
});
