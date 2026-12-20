/**
 * Back and forward through the folders visited in a pane, like Explorer:
 * one history per tab and pane. The file store reports each visit
 * (recordVisit); goBack and goForward move through it.
 */
import { dialogOpen } from './shortcuts';
import { create } from 'zustand';
import { useFileSystemStore } from '../stores/fileSystemStore';

export type Pane = 'local' | 'remote';

interface History {
  /** The connection these paths are on: another one starts a new history. */
  conn: string;
  back: string[];
  forward: string[];
}

const MAX = 50;
const histories = new Map<string, History>();
/** The pane moving through its history now: that visit is not a new one. */
let moving: string | null = null;

const key = (tabId: string, pane: Pane) => `${tabId}:${pane}`;

/** Bumped on every change, so buttons can show whether they can go. */
export const useFolderHistory = create<{ rev: number }>(() => ({ rev: 0 }));
const changed = () => useFolderHistory.setState((s) => ({ rev: s.rev + 1 }));

/** A pane went from `from` to `to` on connection `conn` ("local" for this computer). */
export function recordVisit(tabId: string, pane: Pane, conn: string, from: string, to: string): void {
  const k = key(tabId, pane);
  const h = histories.get(k);
  if (!h || h.conn !== conn) {
    histories.set(k, { conn, back: [], forward: [] });
    changed();
    return;
  }
  if (moving === k) {
    moving = null;
    return;
  }
  if (!from || from === to) return;
  if (h.back[h.back.length - 1] !== from) h.back.push(from);
  if (h.back.length > MAX) h.back.shift();
  h.forward = [];
  changed();
}

export function canGo(tabId: string, pane: Pane): { back: boolean; forward: boolean } {
  const h = histories.get(key(tabId, pane));
  return { back: !!h?.back.length, forward: !!h?.forward.length };
}

/** Forget a tab's histories (it was closed). */
export function forgetTab(tabId: string): void {
  histories.delete(key(tabId, 'local'));
  histories.delete(key(tabId, 'remote'));
}

async function go(pane: Pane, direction: 'back' | 'forward'): Promise<boolean> {
  const fs = useFileSystemStore.getState();
  const tab = fs.tabs.find((t) => t.id === fs.activeTabId);
  if (!tab || (tab.type && tab.type !== 'file-browser')) return false;
  const k = key(tab.id, pane);
  const h = histories.get(k);
  const from = direction === 'back' ? h?.back : h?.forward;
  const to = direction === 'back' ? h?.forward : h?.back;
  const target = from?.pop();
  if (!h || !target) return false;
  to!.push(pane === 'local' ? fs.localPath : fs.remotePath);
  changed();
  moving = k;
  try {
    if (pane === 'local') await fs.navigateLocal(target);
    else if (tab.connectionId) await fs.navigateRemote(tab.connectionId, target);
  } finally {
    if (moving === k) moving = null;
  }
  return true;
}

export const goBack = (pane: Pane) => go(pane, 'back');
export const goForward = (pane: Pane) => go(pane, 'forward');

/** The pane an element is in (its data-pane), else the active one. */
function paneOf(el: Element | null): Pane {
  const p = el?.closest?.('[data-pane]')?.getAttribute('data-pane');
  return p === 'local' || p === 'remote' ? p : useFileSystemStore.getState().activePane;
}

const typing = (el: Element | null) =>
  !!el && ((el as HTMLElement).isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('.monaco-editor, .xterm'));

/**
 * Alt+← and Alt+→ in the focused pane, and the mouse's back and forward
 * buttons in the pane under the pointer. Returns the uninstaller.
 */
export function installHistoryKeys(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    if (typing(document.activeElement) || dialogOpen()) return;
    e.preventDefault();
    void (e.key === 'ArrowLeft' ? goBack : goForward)(paneOf(document.activeElement));
  };
  // Buttons 3 and 4: back and forward. Kept from the web view, which would
  // otherwise step through its own page history.
  const onMouse = (e: MouseEvent) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (e.type === 'mouseup' && !dialogOpen()) void (e.button === 3 ? goBack : goForward)(paneOf(e.target as Element | null));
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('mousedown', onMouse);
  window.addEventListener('mouseup', onMouse);
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('mousedown', onMouse);
    window.removeEventListener('mouseup', onMouse);
  };
}

/** For tests. */
export function resetFolderHistory(): void {
  histories.clear();
  moving = null;
}
