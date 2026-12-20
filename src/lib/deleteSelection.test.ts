// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ resolved_path: '/', entries: [] })) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const deleted: string[][] = [];
let releaseCount: () => void = () => {};
vi.mock('./safeDelete', () => ({
  deleteQuestion: () => ({ title: 'Delete?', message: '', danger: true, confirmLabel: 'Delete', permanent: undefined }),
  // Counting a big folder on the server takes a while.
  scopeLine: () => new Promise<string>((r) => (releaseCount = () => r(''))),
  deleteSafely: vi.fn(async (_c: string, targets: { path: string }[]) => {
    deleted.push(targets.map((t) => t.path));
    return { failures: [], binned: [] };
  }),
  announceDelete: vi.fn(),
}));
vi.mock('./productionGuard', () => ({ productionWarning: () => '' }));

import { deleteSelection } from './fileActions';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useModalStore } from '../stores/modalStore';

const entry = (name: string) => ({ name, path: `/www/${name}`, entry_type: 'file', size: 1 });
const confirm = vi.fn(async () => ({ ok: true, checked: false }));
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  deleted.length = 0;
  confirm.mockClear();
  useModalStore.setState({ confirmWithCheckbox: confirm } as never);
  useFileSystemStore.setState({
    leftConnectionId: null,
    localPath: '/www',
    localEntries: [entry('a.txt'), entry('b.txt')] as never,
    selectedLocalPaths: new Set(['/www/a.txt']),
  });
});

describe('the Delete key', () => {
  it('deletes what the question was about, even if the selection changed meanwhile', async () => {
    const pending = deleteSelection('local');
    await settle();
    useFileSystemStore.setState({ selectedLocalPaths: new Set(['/www/b.txt']) });
    releaseCount();
    await pending;
    expect(deleted).toEqual([['/www/a.txt']]);
  });

  it('held down, asks and deletes once', async () => {
    const first = deleteSelection('local');
    const again = deleteSelection('local');
    const andAgain = deleteSelection('local');
    await settle();
    releaseCount();
    await Promise.all([first, again, andAgain]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveLength(1);
  });
});
