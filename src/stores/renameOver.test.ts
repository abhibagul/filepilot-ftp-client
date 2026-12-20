// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const existing = new Set<string>();
const renamed: string[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, a: { path?: string; oldPath?: string; newPath?: string }) => {
    if (cmd === 'get_file_metadata') {
      if (existing.has(a.path!.toLowerCase())) return { name: a.path };
      throw new Error('not found');
    }
    if (cmd === 'rename_entry') renamed.push(`${a.oldPath} → ${a.newPath}`);
    if (cmd === 'list_directory' || cmd === 'list_local_directory') return { resolved_path: '/', entries: [] };
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { useFileSystemStore } from './fileSystemStore';

beforeEach(() => {
  existing.clear();
  renamed.length = 0;
  existing.add('/www/a.txt');
  existing.add('/www/b.txt');
});

describe('renaming', () => {
  it('refuses a name another item has, and leaves both alone', async () => {
    await expect(useFileSystemStore.getState().renameEntry('c1', '/www/a.txt', '/www/b.txt')).rejects.toThrow('“b.txt” already exists here.');
    expect(renamed).toEqual([]);
  });

  it('renames to a free name', async () => {
    await useFileSystemStore.getState().renameEntry('c1', '/www/a.txt', '/www/c.txt');
    expect(renamed).toEqual(['/www/a.txt → /www/c.txt']);
  });

  it('changes only the case of a name (the same item)', async () => {
    await useFileSystemStore.getState().renameEntry('c1', '/www/a.txt', '/www/A.txt');
    expect(renamed).toEqual(['/www/a.txt → /www/A.txt']);
  });
});

import { readableMessage } from './toastStore';

describe('messages', () => {
  it('drop the "Error: " of errors glued into a sentence', () => {
    expect(readableMessage('Rename failed: Error: “b.txt” already exists here.')).toBe('Rename failed: “b.txt” already exists here.');
    expect(readableMessage('Error: Connection lost')).toBe('Connection lost');
    expect(readableMessage('550 Error writing file')).toBe('550 Error writing file');
  });
});

describe('a new file', () => {
  it('is never written over an existing one (it would be emptied)', async () => {
    const write = vi.mocked((await import('@tauri-apps/api/core')).invoke);
    write.mockClear();
    await expect(useFileSystemStore.getState().createFileAt('c1', '/www/a.txt')).rejects.toThrow('“a.txt” already exists here.');
    expect(write.mock.calls.some(([cmd]) => cmd === 'write_file_content')).toBe(false);
    await useFileSystemStore.getState().createFileAt('c1', '/www/new.txt');
    expect(write.mock.calls.some(([cmd]) => cmd === 'write_file_content')).toBe(true);
  });
});
