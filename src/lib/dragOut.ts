/**
 * Dragging a server file out onto Explorer or the desktop (Windows). The
 * drag carries Chromium's DownloadURL: a one-off address on this computer
 * that streams the file from the server when it is dropped outside (see
 * src-tauri/src/commands/dragout.rs). One file per drag.
 */
import { invoke } from '@tauri-apps/api/core';
import { windowsSafeName } from './winname';

let port: number | null = null;
let starting = false;

export const dragOutSupported = () => typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');

/** Start the local address ahead of the first drag (drags cannot wait). */
export function prepareDragOut(): void {
  if (port !== null || starting || !dragOutSupported()) return;
  starting = true;
  invoke<number>('drag_out_port')
    .then((p) => (port = p))
    .catch(() => {})
    .finally(() => (starting = false));
}

const token = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');

/**
 * The DownloadURL value for a server file, or null when it cannot be offered
 * yet. The name goes between colons, so it must not hold one.
 */
export function dragOutValue(connectionId: string, path: string, name: string): string | null {
  if (port === null || !dragOutSupported()) return null;
  const t = token();
  void invoke('drag_out_register', { token: t, connectionId, path }).catch(() => {});
  const safe = windowsSafeName(name);
  return `application/octet-stream:${safe}:http://127.0.0.1:${port}/${t}/${encodeURIComponent(safe)}`;
}

/** For tests. */
export function setDragOutPort(p: number | null) {
  port = p;
}
