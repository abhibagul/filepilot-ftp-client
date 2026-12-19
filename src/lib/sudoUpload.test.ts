// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const executeSshCommand = vi.fn(async (_c: unknown, _cmd: string) => '');
const uploadFile = vi.fn(async (_c: string, _l: string, _r: string) => 'tmp-transfer');
vi.mock('./tauri-api', async (orig) => ({
  ...(await orig<object>()),
  executeSshCommand: (c: unknown, cmd: string) => executeSshCommand(c, cmd),
  uploadFile: (c: string, l: string, r: string) => uploadFile(c, l, r),
}));

import { isPermissionFailure, useSudoStore, watchRefusedUploads } from './sudoUpload';
import { useTransferStore } from '../stores/transferStore';
import { useConnectionStore } from '../stores/connectionStore';
import type { TransferProgress } from '../types/transfer';

const failed = (id: string, dest: string, error = 'Permission denied: /var/www/a.txt'): TransferProgress =>
  ({ id, source_path: `C:\\up\\${id}.txt`, dest_path: dest, is_upload: true, transferred_bytes: 0, speed_bps: 0, status: 'failed', error, connection_id: 'c1' }) as TransferProgress;

describe('finishing refused uploads with sudo', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    executeSshCommand.mockClear();
    uploadFile.mockClear();
    useTransferStore.setState({ history: [], transfers: new Map() });
    useSudoStore.setState({ pending: [], ask: 'confirm', busy: false, error: null, always: new Set() });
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

  /** The temporary upload finishes as soon as it starts. */
  const tempUploadsSucceed = () =>
    uploadFile.mockImplementation(async (_c, l, r) => {
      const id = `tmp-${r}`;
      setTimeout(() => useTransferStore.setState((s) => ({ history: [{ id, source_path: l, dest_path: r, is_upload: true, status: 'completed', transferred_bytes: 1, speed_bps: 0 } as TransferProgress, ...s.history] })), 0);
      return id;
    });

  it('knows a permission refusal from other failures', () => {
    expect(isPermissionFailure(failed('a', '/var/www/a.txt'))).toBe(true);
    expect(isPermissionFailure(failed('a', '/var/www/a.txt', 'Connection reset'))).toBe(false);
  });

  it('asks once for uploads refused together', async () => {
    useTransferStore.setState({ history: [failed('a', '/var/www/a.txt'), failed('b', '/var/www/b.txt'), failed('c', '/var/www/c.txt', 'Disk full')] });
    await vi.advanceTimersByTimeAsync(500);
    expect(useSudoStore.getState().pending.map((p) => p.destPath)).toEqual(['/var/www/a.txt', '/var/www/b.txt']);
  });

  it('uploads to a private temporary folder, then moves it into place with the saved password', async () => {
    tempUploadsSucceed();
    invoke.mockResolvedValue(undefined);
    useSudoStore.getState().offer([{ connectionId: 'c1', localPath: 'C:\\up\\a.txt', destPath: '/var/www/a.txt' }]);
    const run = useSudoStore.getState().run({});
    await vi.runAllTimersAsync();
    await run;
    expect(executeSshCommand.mock.calls[0][1]).toMatch(/^mkdir -m 700 -- '\/tmp\/\.filepilot-[0-9a-f-]+'$/);
    const temp = uploadFile.mock.calls[0][2];
    expect(temp).toMatch(/^\/tmp\/\.filepilot-[0-9a-f-]+\/a\.txt$/);
    expect(invoke).toHaveBeenCalledWith('sudo_move_into_place', expect.objectContaining({ tempPath: temp, destPath: '/var/www/a.txt', password: null }));
    expect(useSudoStore.getState().pending).toEqual([]);
  });

  it('asks for a password when none is saved, and again when it is wrong; a retry only moves', async () => {
    tempUploadsSucceed();
    invoke.mockRejectedValueOnce('SUDO_PASSWORD_NEEDED').mockRejectedValueOnce('SUDO_WRONG_PASSWORD').mockResolvedValueOnce(undefined);
    useSudoStore.getState().offer([{ connectionId: 'c1', localPath: 'C:\\up\\a.txt', destPath: '/var/www/a.txt' }]);
    let run = useSudoStore.getState().run({});
    await vi.runAllTimersAsync();
    await run;
    expect(useSudoStore.getState().ask).toBe('password');
    run = useSudoStore.getState().run({ password: 'nope' });
    await vi.runAllTimersAsync();
    await run;
    expect(useSudoStore.getState().ask).toBe('wrong-password');
    run = useSudoStore.getState().run({ password: 'right' });
    await vi.runAllTimersAsync();
    await run;
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith('sudo_move_into_place', expect.objectContaining({ password: 'right' }));
    expect(useSudoStore.getState().pending).toEqual([]);
  });

  it('says why when sudo is not allowed', async () => {
    tempUploadsSucceed();
    invoke.mockRejectedValue('SUDO_NOT_ALLOWED: this user may not use sudo on this server');
    useSudoStore.getState().offer([{ connectionId: 'c1', localPath: 'C:\\up\\a.txt', destPath: '/var/www/a.txt' }]);
    const run = useSudoStore.getState().run({});
    await vi.runAllTimersAsync();
    await run;
    expect(useSudoStore.getState().error).toBe('this user may not use sudo on this server');
  });
});
