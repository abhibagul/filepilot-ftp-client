// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CustomModalContainer } from './CustomModalContainer';
import { useModalStore } from '../../stores/modalStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const buttons = () => Array.from(document.querySelectorAll('button'));
const confirmButton = () => buttons().find((b) => b.textContent?.includes('Move to the bin') || b.textContent?.includes('Delete permanently'))!;

beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<CustomModalContainer />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useModalStore.setState({ confirmConfig: null });
});

const ask = () =>
  useModalStore.getState().confirmWithCheckbox('Move to the bin', 'Move “a.txt” to this server’s bin?', {
    confirmLabel: 'Move to the bin',
    checkbox: { label: 'Delete permanently (skip the bin)', hint: 'It is erased now.', confirmLabel: 'Delete permanently' },
  });

describe('the confirm dialog with a box to tick', () => {
  it('answers unticked by default', async () => {
    let answer: unknown;
    await act(async () => void ask().then((a) => (answer = a)));
    expect(confirmButton().textContent).toContain('Move to the bin');
    await act(async () => confirmButton().click());
    expect(answer).toEqual({ ok: true, checked: false });
  });

  it('ticked: the button says "Delete permanently" and Enter no longer confirms', async () => {
    let answer: unknown;
    await act(async () => void ask().then((a) => (answer = a)));
    const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => box.click());
    expect(confirmButton().textContent).toContain('Delete permanently');
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    expect(answer).toBeUndefined();
    await act(async () => confirmButton().click());
    expect(answer).toEqual({ ok: true, checked: true });
  });

  it('cancelled: not ticked, whatever the box says', async () => {
    let answer: unknown;
    await act(async () => void ask().then((a) => (answer = a)));
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(answer).toEqual({ ok: false, checked: false });
  });
});
