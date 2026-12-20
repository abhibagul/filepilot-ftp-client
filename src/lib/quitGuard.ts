/**
 * Closing the window while files are still being transferred, or with
 * unsaved changes in the editor, asks first: quitting would stop the
 * transfers and lose the changes.
 */
import { useTransferStore } from '../stores/transferStore';
import { useModalStore } from '../stores/modalStore';

/** Editors with changes that were not saved, by id. */
const unsaved = new Set<string>();

export function markUnsaved(id: string, dirty: boolean): void {
  if (dirty) unsaved.add(id);
  else unsaved.delete(id);
}

const UNFINISHED = new Set(['queued', 'inprogress', 'paused']);

/** What quitting now would stop or lose, in words; null when nothing. */
export function quitWarning(): string | null {
  const running = [...useTransferStore.getState().transfers.values()].filter((t) => UNFINISHED.has(t.status)).length;
  const parts: string[] = [];
  if (running > 0) parts.push(`${running} ${running === 1 ? 'transfer is' : 'transfers are'} not finished and will stop`);
  if (unsaved.size > 0) parts.push(`changes in the editor have not been saved`);
  if (parts.length === 0) return null;
  return `${parts.join(', and ')}.`.replace(/^./, (c) => c.toUpperCase());
}

/** Ask before the window closes when something would be lost. Returns the uninstaller. */
export function installQuitGuard(): () => void {
  let off: (() => void) | undefined;
  let gone = false;
  let asking = false;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      return win.onCloseRequested(async (event) => {
        // Decided here: keep running in the tray, or quit (asking first when
        // something would be lost).
        event.preventDefault();
        if (asking) return;
        asking = true;
        try {
          const { onWindowClose } = await import('./background');
          if ((await onWindowClose()) !== 'quit') return;
          const warning = quitWarning();
          if (warning && !(await useModalStore.getState().confirm('Quit FilePilot?', warning, { danger: true, confirmLabel: 'Quit anyway' }))) return;
          // The whole app (a tray icon would otherwise keep it running).
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('quit_app').catch(() => win.destroy());
        } finally {
          asking = false;
        }
      });
    })
    .then((u) => (gone ? u?.() : (off = u)))
    .catch(() => {});
  return () => {
    gone = true;
    off?.();
  };
}
