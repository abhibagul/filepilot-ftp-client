// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const saved: Record<string, string> = {};
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { key?: string; value?: string; shown?: boolean; status?: string }) => {
    calls.push(cmd === 'set_tray' ? `set_tray ${args?.shown} ${args?.status}` : cmd);
    if (cmd === 'save_setting') saved[args!.key!] = args!.value!;
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('./notifications', () => ({ notifyDesktop: vi.fn(async () => {}) }));

import { onWindowClose, quitForGood, trayStatus, useBackground } from './background';
import { useWorkflowStore } from '../stores/workflowStore';
import { useModalStore } from '../stores/modalStore';
import { useTransferStore } from '../stores/transferStore';

const wf = (id: string, type: string) => ({ id, name: id, enabled: true, trigger: { type }, steps: [] });
const ask = vi.fn();

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(saved)) delete saved[k];
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  ask.mockReset();
  useModalStore.setState({ confirmWithCheckbox: ask, confirm: vi.fn(async () => false) } as never);
  useBackground.setState({ closeMode: 'ask', paused: false, inTray: false, startedHidden: false });
  useWorkflowStore.setState({ workflows: [wf('a', 'schedule'), wf('b', 'manual'), wf('c', 'folder')] } as never);
  useTransferStore.setState({ transfers: new Map() });
});

describe('closing the window', () => {
  it('says what runs by itself', () => {
    expect(trayStatus(2, false)).toBe('2 workflows run by themselves');
    expect(trayStatus(1, true)).toBe('1 workflow runs by themselves (paused)');
    expect(trayStatus(0, false)).toBe('No workflows run by themselves');
  });

  it('goes to the tray when set so, without asking', async () => {
    useBackground.setState({ closeMode: 'tray' });
    expect(await onWindowClose()).toBe('tray');
    expect(ask).not.toHaveBeenCalled();
    expect(calls).toContain('hide_to_tray');
    expect(calls).toContain('set_tray true 2 workflows run by themselves');
  });

  it('quits when set so', async () => {
    useBackground.setState({ closeMode: 'quit' });
    expect(await onWindowClose()).toBe('quit');
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks only when workflows run by themselves, and remembers the answer when told to', async () => {
    useWorkflowStore.setState({ workflows: [wf('b', 'manual')] } as never);
    expect(await onWindowClose()).toBe('quit');
    expect(ask).not.toHaveBeenCalled();

    useWorkflowStore.setState({ workflows: [wf('a', 'schedule')] } as never);
    ask.mockResolvedValue({ ok: true, checked: true });
    expect(await onWindowClose()).toBe('tray');
    expect(saved.close_mode).toBe('tray');
    expect(useBackground.getState().closeMode).toBe('tray');
  });

  it('quits from the asking without remembering', async () => {
    ask.mockResolvedValue({ ok: false, checked: false });
    expect(await onWindowClose()).toBe('quit');
    expect(saved.close_mode).toBeUndefined();
  });

  it('quitting from the tray still asks when transfers would stop', async () => {
    useTransferStore.setState({ transfers: new Map([['t', { id: 't', status: 'inprogress' }]]) as never });
    await quitForGood();
    expect(calls).not.toContain('quit_app');
    useTransferStore.setState({ transfers: new Map() });
    await quitForGood();
    expect(calls).toContain('quit_app');
  });
});
