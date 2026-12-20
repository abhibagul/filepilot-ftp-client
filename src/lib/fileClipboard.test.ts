// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { cmd: string; args: any }[] = [];
let copyWithinDone = true;
let osFiles: string[] = [];
let osSeq = 0;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    calls.push({ cmd, args });
    if (cmd === 'clipboard_sequence') return osSeq;
    if (cmd === 'clipboard_files') return osFiles;
    if (cmd === 'copy_within') return copyWithinDone;
    if (cmd === 'migrate_folders') return 'transfer-1';
    if (cmd === 'list_local_directory') return { resolved_path: args.path, entries: [{ name: 'photo.jpg', path: 'C:\\Pics\\photo.jpg', entry_type: 'file', size: 9 }] };
    if (cmd === 'list_directory') return { resolved_path: args.path, entries: [] };
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const ask = vi.fn();
vi.mock('../components/file-browser/PasteConflictHost', () => ({ askPasteConflict: (q: unknown) => ask(q) }));

import { copyFiles, copyLocalPathsInto, copyName, pasteFiles, useFileClipboard } from './fileClipboard';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';

const file = (dir: string, name: string, size = 10) => ({ name, path: `${dir}/${name}`, entry_type: 'file', size, modified: '2026-12-01T00:00:00Z' });
const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd).map((c) => c.args);

beforeEach(() => {
  calls.length = 0;
  copyWithinDone = true;
  osFiles = [];
  osSeq = 0;
  ask.mockReset();
  useFileClipboard.setState({ clip: null });
  useConnectionStore.setState({ activeConnection: { connection_id: 'srv', host: 'h', protocol: 'sftp' } as never, profiles: [] as never });
  useFileSystemStore.setState({
    leftConnectionId: null,
    localPath: '/home/me',
    localEntries: [file('/home/me', 'notes.txt')] as never,
    selectedLocalPaths: new Set(),
    remotePath: '/var/www',
    remoteEntries: [file('/var/www', 'index.php'), file('/var/www', 'notes.txt', 3)] as never,
    selectedRemotePaths: new Set(['/var/www/index.php']),
    refreshLocal: vi.fn(async () => {}) as never,
    refreshRemote: vi.fn(async () => {}) as never,
  });
});

describe('copy, cut and paste', () => {
  it('names a copy pasted into its own folder like Explorer', () => {
    expect(copyName('report.txt', ['report.txt'], false)).toBe('report - Copy.txt');
    expect(copyName('report.txt', ['report.txt', 'report - Copy.txt'], false)).toBe('report - Copy (2).txt');
    expect(copyName('site.v2', ['site.v2'], true)).toBe('site.v2 - Copy');
  });

  it('a copy into its own folder is done by the server, under a new name', async () => {
    await copyFiles('remote', 'copy');
    await pasteFiles('remote');
    expect(sent('copy_within')).toEqual([{ connectionId: 'srv', from: '/var/www/index.php', to: '/var/www/index - Copy.php' }]);
  });

  it('a server that cannot copy does it as a transfer', async () => {
    copyWithinDone = false;
    useFileSystemStore.setState({ selectedRemotePaths: new Set(['/var/www/index.php']) });
    await copyFiles('remote', 'copy');
    await pasteFiles('remote', '/var/www/old');
    expect(sent('migrate_folders')[0]).toMatchObject({ srcConnId: 'srv', destConnId: 'srv', srcPath: '/var/www/index.php', destPath: '/var/www/old/index.php', deleteSource: false });
  });

  it('a cut on the same server is a rename; between places a move', async () => {
    await copyFiles('remote', 'cut');
    await pasteFiles('remote', '/var/www/archive');
    expect(sent('rename_entry')).toEqual([{ connectionId: 'srv', oldPath: '/var/www/index.php', newPath: '/var/www/archive/index.php' }]);
    expect(useFileClipboard.getState().clip).toBeNull();

    await copyFiles('remote', 'cut');
    useFileSystemStore.setState({ selectedRemotePaths: new Set(['/var/www/index.php']) });
    await copyFiles('remote', 'cut');
    await pasteFiles('local');
    expect(sent('migrate_folders').at(-1)).toMatchObject({ srcConnId: 'srv', destConnId: null, destPath: '/home/me/index.php', deleteSource: true });
  });

  it('asks when the name exists, and keeps both under a free name', async () => {
    useFileSystemStore.setState({ selectedRemotePaths: new Set(['/var/www/notes.txt']) });
    await copyFiles('remote', 'copy');
    ask.mockResolvedValueOnce({ action: 'rename', all: false });
    await pasteFiles('local');
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ name: 'notes.txt', keepBothAs: 'notes (2).txt' }));
    expect(sent('migrate_folders').at(-1)).toMatchObject({ destPath: '/home/me/notes (2).txt' });
  });

  it('cancelling the question pastes nothing', async () => {
    useFileSystemStore.setState({ selectedRemotePaths: new Set(['/var/www/notes.txt']) });
    await copyFiles('remote', 'copy');
    ask.mockResolvedValueOnce(null);
    await pasteFiles('local');
    expect(sent('migrate_folders')).toEqual([]);
  });

  it('pastes files copied in Explorer when they were copied last', async () => {
    await copyFiles('remote', 'copy');
    // Then something was copied in Explorer.
    osSeq = 7;
    osFiles = ['C:\\Pics\\photo.jpg'];
    await pasteFiles('remote');
    expect(sent('migrate_folders').at(-1)).toMatchObject({ srcConnId: null, srcPath: 'C:\\Pics\\photo.jpg', destConnId: 'srv', destPath: '/var/www/photo.jpg', deleteSource: false });
  });

  it('a file dropped from Explorer into its own folder becomes a copy, never a copy onto itself', async () => {
    await copyLocalPathsInto('local', ['/home/me/notes.txt']);
    expect(sent('copy_within')).toEqual([{ connectionId: null, from: '/home/me/notes.txt', to: '/home/me/notes - Copy.txt' }]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('a file dropped from elsewhere asks before replacing one of the same name', async () => {
    ask.mockResolvedValue(null); // cancelled
    await copyLocalPathsInto('local', ['/tmp/notes.txt']);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(sent('copy_within')).toEqual([]);
  });
});
