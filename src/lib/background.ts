/**
 * Running in the background. Scheduled workflows run inside this window, so
 * closing it can leave FilePilot in the tray (next to the clock) instead of
 * quitting, and FilePilot can start there when the user signs in.
 *
 * - closeMode 'ask' (the first time it matters, a question), 'tray' or 'quit'.
 * - The tray shows how many workflows run by themselves, can pause them,
 *   opens the window and quits.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { automaticWorkflowCount, schedulesPaused, setSchedulesPaused, useWorkflowStore } from '../stores/workflowStore';
import { useModalStore } from '../stores/modalStore';
import { quitWarning } from './quitGuard';
import { notifyDesktop } from './notifications';

export type CloseMode = 'ask' | 'tray' | 'quit';

interface BackgroundState {
  closeMode: CloseMode;
  paused: boolean;
  autostart: boolean;
  /** Started at sign-in: no window yet, only the tray. */
  startedHidden: boolean;
  /** The window is hidden in the tray now. */
  inTray: boolean;
}

export const useBackground = create<BackgroundState>(() => ({
  closeMode: 'ask',
  paused: false,
  autostart: false,
  startedHidden: false,
  inTray: false,
}));

const inTauri = () => typeof window !== 'undefined' && !!(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
const getSetting = (key: string) => invoke<string | null>('get_setting', { key }).catch(() => null);
const saveSetting = (key: string, value: string) => invoke('save_setting', { key, value }).catch(() => {});

/** "3 workflows run by themselves", for the tray. */
export function trayStatus(count: number, paused: boolean): string {
  if (count === 0) return 'No workflows run by themselves';
  const base = `${count} ${count === 1 ? 'workflow runs' : 'workflows run'} by themselves`;
  return paused ? `${base} (paused)` : base;
}

/** Show the tray icon when it is needed: in the tray now, set to go there, or started there. */
export async function syncTray(): Promise<void> {
  if (!inTauri()) return;
  const s = useBackground.getState();
  const shown = s.inTray || s.startedHidden || s.closeMode === 'tray';
  await invoke('set_tray', { shown, status: trayStatus(automaticWorkflowCount(), s.paused), paused: s.paused }).catch(() => {});
}

export async function setCloseMode(mode: CloseMode): Promise<void> {
  useBackground.setState({ closeMode: mode });
  await saveSetting('close_mode', mode);
  await syncTray();
}

export async function setPaused(paused: boolean): Promise<void> {
  setSchedulesPaused(paused);
  useBackground.setState({ paused });
  await syncTray();
}

export async function setAutostart(on: boolean): Promise<void> {
  await invoke('set_autostart', { on });
  useBackground.setState({ autostart: on });
}

/** Hide the window and keep running; the first time, say where FilePilot went. */
export async function goToTray(): Promise<void> {
  useBackground.setState({ inTray: true });
  await syncTray();
  await invoke('hide_to_tray').catch(() => {});
  if (!localStorage.getItem('filepilot_tray_told')) {
    localStorage.setItem('filepilot_tray_told', '1');
    void notifyDesktop('jobs', 'FilePilot is still running', 'It runs your scheduled workflows from the tray. Click its icon to open it, or right-click it to quit.', { evenIfFocused: true });
  }
}

async function showWindow(): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const w = getCurrentWindow();
    await w.show();
    await w.setFocus();
  } catch {
    // not in Tauri
  }
  useBackground.setState({ inTray: false });
}

/** Quit for good, asking first when transfers or unsaved edits would be lost. */
export async function quitForGood(): Promise<void> {
  const warning = quitWarning();
  if (warning) {
    await showWindow();
    const ok = await useModalStore.getState().confirm('Quit FilePilot?', warning, { danger: true, confirmLabel: 'Quit anyway' });
    if (!ok) return;
  }
  await invoke('quit_app').catch(() => {});
}

/**
 * The window's close button: keep running in the tray, quit, or (the first
 * time it matters) ask. Returns true when the window should really close.
 */
export async function onWindowClose(): Promise<'tray' | 'quit' | 'stay'> {
  const { closeMode } = useBackground.getState();
  if (closeMode === 'tray') {
    await goToTray();
    return 'tray';
  }
  const count = automaticWorkflowCount();
  if (closeMode === 'ask' && count > 0) {
    const { ok, checked } = await useModalStore.getState().confirmWithCheckbox(
      'Keep FilePilot running?',
      `${count} ${count === 1 ? 'workflow runs' : 'workflows run'} on a schedule or when files appear, but only while FilePilot runs. In the background it waits in the tray, next to the clock, and runs them on time.`,
      { confirmLabel: 'Keep running in the background', cancelLabel: 'Quit', checkbox: { label: "Don't ask again (change it in Settings → General)" } }
    );
    if (checked) await setCloseMode(ok ? 'tray' : 'quit');
    if (ok) {
      await goToTray();
      return 'tray';
    }
  }
  return 'quit';
}

let installed = false;

/** Load the settings, show the tray when needed, and answer the tray (once, at startup). */
export async function installBackground(): Promise<void> {
  if (installed || !inTauri()) return;
  installed = true;
  const [mode, startedHidden, autostart] = await Promise.all([
    getSetting('close_mode'),
    invoke<boolean>('started_hidden').catch(() => false),
    invoke<boolean>('autostart_enabled').catch(() => false),
  ]);
  useBackground.setState({
    closeMode: mode === 'tray' || mode === 'quit' ? mode : 'ask',
    paused: schedulesPaused(),
    autostart,
    startedHidden,
    inTray: startedHidden,
  });
  await syncTray();
  void listen('tray-pause', () => void setPaused(!useBackground.getState().paused));
  void listen('tray-quit', () => void quitForGood());
  // The tray's count follows the workflows.
  let last = '';
  useWorkflowStore.subscribe(() => {
    const now = trayStatus(automaticWorkflowCount(), useBackground.getState().paused);
    if (now !== last) {
      last = now;
      void syncTray();
    }
  });
  // Opened from the tray (or a second start): no longer in the tray.
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  void getCurrentWindow().onFocusChanged(({ payload }) => {
    if (payload && useBackground.getState().inTray) {
      useBackground.setState({ inTray: false, startedHidden: false });
      void syncTray();
    }
  });
}
