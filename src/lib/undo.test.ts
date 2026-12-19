// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { installUndoKey, recordBinned, recordRenames, useUndoStore } from './undo';
import { useSafetyStore, SAFETY_DEFAULTS } from './safety';
import { useToastStore } from '../stores/toastStore';

const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);
const ctrlZ = (target: EventTarget = document.body) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));

describe('undoing file changes', () => {
  beforeEach(() => {
    invoke.mockReset();
    // Nothing is where the old names were.
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_file_metadata') throw new Error('not found');
      if (cmd === 'bin_restore') return [{ id: 'b1', restored_to: '/www/a.txt' }];
      return undefined;
    });
    useSafetyStore.setState({ ...SAFETY_DEFAULTS });
    useUndoStore.setState({ stack: [] });
    useToastStore.setState({ toasts: [] });
  });

  it('puts old names back, newest change first', async () => {
    recordRenames('c1', [{ from: '/www/a.txt', to: '/www/b.txt' }]);
    recordRenames('c1', [
      { from: '/www/1.jpg', to: '/www/photo-1.jpg' },
      { from: '/www/2.jpg', to: '/www/photo-2.jpg' },
    ]);
    expect(await useUndoStore.getState().undo()).toBe(true);
    expect(calls('rename_entry')).toEqual([
      { connectionId: 'c1', oldPath: '/www/photo-2.jpg', newPath: '/www/2.jpg' },
      { connectionId: 'c1', oldPath: '/www/photo-1.jpg', newPath: '/www/1.jpg' },
    ]);
    expect(useToastStore.getState().toasts[0].message).toBe('Undone: rename of 2 items');
    expect(useUndoStore.getState().stack).toHaveLength(1);
  });

  it('never overwrites a file that took the old name meanwhile', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'get_file_metadata' ? { name: 'a.txt' } : undefined));
    recordRenames('c1', [{ from: '/www/a.txt', to: '/www/b.txt' }]);
    expect(await useUndoStore.getState().undo()).toBe(false);
    expect(calls('rename_entry')).toEqual([]);
    expect(useToastStore.getState().toasts[0].message).toContain('exists again');
  });

  it('puts deleted files back from the bin', async () => {
    recordBinned('c1', [{ id: 'b1', name: 'a.txt', original_path: '/www/a.txt', deleted_at: 1, is_dir: false }]);
    await useUndoStore.getState().undo();
    expect(calls('bin_restore')).toEqual([{ connectionId: 'c1', ids: ['b1'] }]);
  });

  it('keeps nothing when switched off, and the last 20 otherwise', () => {
    useSafetyStore.setState({ undo: false });
    expect(recordRenames('c1', [{ from: '/a', to: '/b' }])).toBeNull();
    useSafetyStore.setState({ undo: true });
    for (let i = 0; i < 25; i++) recordRenames('c1', [{ from: `/a${i}`, to: `/b${i}` }]);
    expect(useUndoStore.getState().stack).toHaveLength(20);
  });

  it('Ctrl+Z undoes, but not while typing', async () => {
    const stop = installUndoKey();
    recordRenames('c1', [{ from: '/www/a.txt', to: '/www/b.txt' }]);
    const input = document.createElement('input');
    document.body.appendChild(input);
    ctrlZ(input);
    expect(useUndoStore.getState().stack).toHaveLength(1);
    ctrlZ();
    await vi.waitFor(() => expect(calls('rename_entry')).toHaveLength(1));
    input.remove();
    stop();
  });
});
