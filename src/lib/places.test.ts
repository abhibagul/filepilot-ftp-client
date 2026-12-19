import { describe, expect, it } from 'vitest';
import { baseName, cycle, dragSources, dropTargetOf, placeForNumber, touch, transferShare } from './places';
import type { FileSystemTab } from '../stores/fileSystemStore';
import type { TransferProgress } from '../types/transfer';

const tab = (extra: Partial<FileSystemTab>) =>
  ({ id: 't', title: 'T', connectionId: null, leftConnectionId: null, localPath: 'C:\\Users\\me', remotePath: '/', ...extra }) as FileSystemTab;
const entry = (path: string) => ({ name: baseName(path), path, entry_type: 'file' }) as never;
const transfer = (conn: string, status: string, done: number, total: number) =>
  ({ id: `${conn}-${done}`, connection_id: conn, status, transferred_bytes: done, total_bytes: total }) as TransferProgress;

describe('the places bar', () => {
  it('drops go into the folder open in that place', () => {
    expect(dropTargetOf(tab({ connectionId: 'c1', remotePath: '/var/www' }))).toEqual({ connectionId: 'c1', path: '/var/www', isLocal: false });
    expect(dropTargetOf(tab({}))).toEqual({ connectionId: null, path: 'C:\\Users\\me', isLocal: true });
    // A tab whose left pane shows a server takes them there.
    expect(dropTargetOf(tab({ leftConnectionId: 'c2', localPath: '/home' }))).toEqual({ connectionId: 'c2', path: '/home', isLocal: false });
    expect(dropTargetOf(tab({ type: 'workflow-editor' }))).toBeNull();
  });

  it('a drag carries the selection it started in, else the one row', () => {
    const entries = [entry('/a.txt'), entry('/b.txt'), entry('/c.txt')];
    const front = { connectionId: 'srv', leftConnectionId: null };
    expect(dragSources(entries[0], 'remote', front, new Set(['/a.txt', '/b.txt']), entries).items.map((e) => e.path)).toEqual(['/a.txt', '/b.txt']);
    expect(dragSources(entries[2], 'remote', front, new Set(['/a.txt']), entries).items.map((e) => e.path)).toEqual(['/c.txt']);
    expect(dragSources(entries[0], 'local', front, new Set(), entries).connectionId).toBeNull();
    expect(dragSources(entries[0], 'remote', front, new Set(), entries).connectionId).toBe('srv');
  });

  it('shows how far the transfers on a tab’s connections are', () => {
    const t = tab({ connectionId: 'c1' });
    expect(transferShare(t, [])).toBeNull();
    expect(transferShare(t, [transfer('c1', 'inprogress', 30, 100), transfer('c1', 'queued', 0, 100), transfer('c2', 'inprogress', 90, 100)])).toEqual({ percent: 15, count: 2 });
    expect(transferShare(t, [transfer('c1', 'completed', 100, 100)])).toBeNull();
    expect(transferShare(tab({}), [transfer('c1', 'inprogress', 1, 2)])).toBeNull();
  });

  it('Ctrl+1…8 go to that place, Ctrl+9 to the last', () => {
    const places = ['a', 'b', 'c'].map((id) => tab({ id }));
    expect(placeForNumber(places, 2)?.id).toBe('b');
    expect(placeForNumber(places, 9)?.id).toBe('c');
    expect(placeForNumber(places, 5)).toBeUndefined();
  });

  it('Ctrl+Tab follows the order of use', () => {
    let mru = touch([], 'a', ['a', 'b', 'c']);
    expect(mru).toEqual(['a', 'b', 'c']);
    mru = touch(mru, 'c', ['a', 'b', 'c']);
    expect(mru).toEqual(['c', 'a', 'b']);
    // One press: back to the one before; two: the one before that.
    expect(cycle(mru, 1)).toBe('a');
    expect(cycle(mru, 2)).toBe('b');
    expect(cycle(mru, -1)).toBe('b');
    // Closed tabs drop out; new ones join at the end.
    expect(touch(mru, 'a', ['a', 'c', 'd'])).toEqual(['a', 'c', 'd']);
  });

  it('names from paths', () => {
    expect(baseName('/var/www/site/')).toBe('site');
    expect(baseName('C:\\Users\\me\\report.pdf')).toBe('report.pdf');
  });
});
