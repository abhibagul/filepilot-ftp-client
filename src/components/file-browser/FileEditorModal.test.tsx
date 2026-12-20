// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The file as it is on the server, and what was written.
let onServer = 'hello';
const written: string[] = [];
vi.mock('../../lib/tauri-api', () => ({
  readFileContent: vi.fn(async () => onServer),
  writeFileContent: vi.fn(async (_c: string, _p: string, text: string) => {
    written.push(text);
    onServer = text;
  }),
  getSetting: vi.fn(async () => null),
}));
// Monaco replaced by a text box.
vi.mock('../../lib/monacoEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ resolved_path: '/', entries: [] })) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { FileEditorModal } from './FileEditorModal';
import { useModalStore } from '../../stores/modalStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let closed = 0;
const confirm = vi.fn(async () => false);

const type = async (text: string) => {
  const box = host.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
const click = async (label: string) => act(async () => button(label).click());

beforeEach(async () => {
  onServer = 'hello';
  written.length = 0;
  closed = 0;
  confirm.mockReset();
  confirm.mockResolvedValue(false);
  useModalStore.setState({ confirm } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<FileEditorModal isOpen onClose={() => closed++} connectionId="c1" filePath="/www/a.txt" fileName="a.txt" />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the editor', () => {
  it('closes at once without edits', async () => {
    await click('Cancel');
    expect(confirm).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });

  it('asks before throwing away edits', async () => {
    await type('hello world');
    await click('Close');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closed).toBe(0);
  });

  it('asks before saving over a change made elsewhere since it was opened', async () => {
    await type('mine');
    onServer = 'theirs';
    await click('Save');
    expect(confirm).toHaveBeenCalledWith('Changed since you opened it', expect.any(String), expect.anything());
    expect(written).toEqual([]);
    confirm.mockResolvedValue(true);
    await click('Save');
    expect(written).toEqual(['mine']);
  });

  it('saves without asking when nothing changed elsewhere', async () => {
    await type('mine');
    await click('Save');
    expect(confirm).not.toHaveBeenCalled();
    expect(written).toEqual(['mine']);
    expect(closed).toBe(1);
  });
});
