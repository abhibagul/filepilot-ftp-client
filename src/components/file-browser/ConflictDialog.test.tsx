// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConflictDialog } from './ConflictDialog';
import type { ConflictAction } from './conflictView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onConfirm = vi.fn();
const onCancel = vi.fn();

function Harness() {
  const [action, setAction] = useState<ConflictAction>('overwrite');
  const [all, setAll] = useState(false);
  return (
    <ConflictDialog
      name="logo.webp"
      index={1}
      total={3}
      incoming={{ path: '/home/u/domains/very-long-site-name.example.com/nodejs/uploads/branding/logo.webp', size: 23_800, time: Date.UTC(2026, 11, 17) }}
      existing={{ path: 'C:\\Users\\me\\Downloads\\logo.webp', size: 20_000, time: Date.UTC(2026, 11, 10) }}
      keepBothAs="logo (2).webp"
      action={action}
      onAction={setAction}
      applyToAll={all}
      onApplyToAll={setAll}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? '';
const button = (name: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(name))!;

beforeEach(async () => {
  onConfirm.mockReset();
  onCancel.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the "file already exists" dialog', () => {
  it('shows both files and how they differ', () => {
    expect(text()).toContain('1 of 3');
    expect(text()).toContain('Incoming');
    expect(text()).toContain('Already there');
    expect(text()).toContain('Newer');
    expect(text()).toContain('Larger');
    expect(text()).toContain('The incoming file is newer and larger.');
    expect(text()).toContain('Save the incoming file as “logo (2).webp”.');
  });

  it('names the button after the choice, and can do the same for the rest', async () => {
    const exact = (t: string) => Array.from(host.querySelectorAll('button')).some((b) => b.textContent === t);
    expect(exact('Replace')).toBe(true);
    await act(async () => button('If newer').click());
    expect(text()).toContain('Replace if newer');
    await act(async () => button('Keep both').click());
    expect(text()).not.toContain('If newer');
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(text()).toContain('the other 2 files');
    const confirm = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Keep both (all 3)')!;
    await act(async () => confirm.click());
    expect(onConfirm).toHaveBeenCalled();
  });

  it('Escape cancels the transfer', async () => {
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onCancel).toHaveBeenCalled();
  });
});
