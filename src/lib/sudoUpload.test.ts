// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const uploadFile = vi.fn(async (_c: string, _l: string, _r: string) => 'tmp-transfer');
vi.mock('./tauri-api', async (orig) => ({
  ...(await orig<object>()),
  uploadFile: (c: string, l: string, r: string) => uploadFile(c, l, r),
}));

import { askSudo, isPermissionFailure, sudoRename, useSudoStore, watchRefusedUploads } from './sudoUpload';
import { useTransferStore } from '../stores/transferStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useSafetyStore, SAFETY_DEFAULTS } from './safety';
import type { TransferProgress } from '../types/transfer';

const failed = (id: string, dest: string, error = 'Permission denied: /var/www/a.txt'): TransferProgress =>
  ({ id, source_path: `C:\\up\\${id}.txt`, dest_path: dest, is_upload: true, transferred_bytes: 0, speed_bps: 0, status: 'failed', error, connection_id: 'c1' }) as TransferProgress;
const sudoCalls = () => invoke.mock.calls.filter((c) => c[0] === 'sudo_run').map((c) => (c[1] as { op: unknown; password: unknown }));

describe('doing as superuser what a server refused', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sudo_temp_dir' ? '/tmp/.filepilot-abc' : undefined));
    uploadFile.mockClear();
    useTransferStore.setState({ history: [], transfers: new Map() });
    useSafetyStore.setState({ ...SAFETY_DEFAULTS });
    useSudoStore.setState({ queue: [], ask: 'confirm', busy: false, error: null, always: new Set() });
    useConnectionStore.setState({
      profiles: [{ id: 'p1', name: 'Shop', protocol: 'sftp', host: 'shop', options: {}, tags: [] }] as never,
      sessions: { c1: { profileId: 'p1', info: { host: 'shop' }, request: { protocol: 'sftp', host: 'shop', username: 'deploy', options: {} } } } as never,
    });
    stop = watchRefusedUploads();
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  const tempUploadsSucceed = () =>
    uploadFile.mockImplementation(async (_c, l, r) => {
      const id = `tmp-${r}`;
      setTimeout(() => useTransferStore.setState((s) => ({ history: [{ id, source_path: l, dest_path: r, is_upload: true, status: 'completed', transferred_bytes: 1, speed_bps: 0 } as TransferProgress, ...s.history] })), 0);
      return id;
    });
  const answer = async (opts: { password?: string } = {}) => {
    const run = useSudoStore.getState().run(opts);
    await vi.runAllTimersAsync();
    await run;
  };

  it('knows a permission refusal from other failures', () => {
    expect(isPermissionFailure(failed('a', '/var/www/a.txt'))).toBe(true);
    expect(isPermissionFailure(failed('a', '/var/www/a.txt', 'Connection reset'))).toBe(false);
  });

  it('asks once for uploads refused together', async () => {
    useTransferStore.setState({ history: [failed('a', '/var/www/a.txt'), failed('b', '/var/www/b.txt'), failed('c', '/var/www/c.txt', 'Disk full')] });
    await vi.advanceTimersByTimeAsync(500);
    expect(useSudoStore.getState().queue).toHaveLength(1);
    expect(useSudoStore.getState().queue[0]).toMatchObject({ verb: 'finish these 2 uploads', paths: ['/var/www/a.txt', '/var/www/b.txt'] });
  });

  it('uploads to a private temporary folder, then moves it into place with the saved password', async () => {
    tempUploadsSucceed();
    useSudoStore.getState().offer([{ connectionId: 'c1', localPath: 'C:\\up\\a.txt', destPath: '/var/www/a.txt' }]);
    await answer();
    expect(uploadFile).toHaveBeenCalledWith('c1', 'C:\\up\\a.txt', '/tmp/.filepilot-abc/a.txt');
    expect(sudoCalls()).toEqual([expect.objectContaining({ op: { op: 'move_into_place', temp: '/tmp/.filepilot-abc/a.txt', dest: '/var/www/a.txt' }, password: null })]);
    expect(useSudoStore.getState().queue).toEqual([]);
  });

  it('asks for a password when none is saved, and again when it is wrong; a retry only moves', async () => {
    tempUploadsSucceed();
    let moves = 0;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sudo_temp_dir') return '/tmp/.filepilot-abc';
      if (cmd === 'sudo_run') {
        moves++;
        if (moves === 1) throw 'SUDO_PASSWORD_NEEDED';
        if (moves === 2) throw 'SUDO_WRONG_PASSWORD';
      }
      return undefined;
    });
    useSudoStore.getState().offer([{ connectionId: 'c1', localPath: 'C:\\up\\a.txt', destPath: '/var/www/a.txt' }]);
    await answer();
    expect(useSudoStore.getState().ask).toBe('password');
    await answer({ password: 'nope' });
    expect(useSudoStore.getState().ask).toBe('wrong-password');
    await answer({ password: 'right' });
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(sudoCalls().at(-1)).toMatchObject({ password: 'right' });
    expect(useSudoStore.getState().queue).toEqual([]);
  });

  it('says why when sudo is not allowed', async () => {
    invoke.mockRejectedValue('SUDO_NOT_ALLOWED: this user may not use sudo on this server');
    void sudoRename('c1', [{ from: '/var/www/a.txt', to: '/var/www/b.txt' }]);
    await answer();
    expect(useSudoStore.getState().error).toBe('this user may not use sudo on this server');
  });

  it('renames as superuser, and says no when dismissed', async () => {
    const done = sudoRename('c1', [{ from: '/var/www/a.txt', to: '/var/www/b.txt' }]);
    expect(useSudoStore.getState().queue[0].verb).toBe('rename “a.txt” to “b.txt”');
    await answer();
    await expect(done).resolves.toBe(true);
    expect(sudoCalls()[0]).toMatchObject({ connectionId: 'c1', op: { op: 'rename', from: '/var/www/a.txt', to: '/var/www/b.txt' } });
    const declined = askSudo('c1', 'make the folder “x”', ['/var/www/x'], [{ op: 'mkdir', path: '/var/www/x' }]);
    useSudoStore.getState().dismiss();
    await expect(declined).resolves.toBe(false);
  });

  it('does not ask when switched off', async () => {
    useSafetyStore.setState({ sudo: false });
    await expect(sudoRename('c1', [{ from: '/a', to: '/b' }])).resolves.toBe(false);
    expect(useSudoStore.getState().queue).toEqual([]);
  });
});
