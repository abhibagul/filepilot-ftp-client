/**
 * Every keyboard shortcut of the app, for the shortcuts list (Settings →
 * Keyboard and the "?" panel). The keys themselves are handled where they
 * act: AppShell (app-wide), TabBar, Sidebar, FileList (in a file list).
 */

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "Ctrl" on Windows/Linux, "⌘" on macOS. */
export const MOD = isMac ? '⌘' : 'Ctrl';

export interface Shortcut {
  keys: string[];
  /** Another set of keys that does the same. */
  alt?: string[];
  desc: string;
}

export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'General',
    items: [
      { keys: [MOD, 'K'], alt: [MOD, 'Shift', 'P'], desc: 'Command palette: run any command' },
      { keys: [MOD, 'P'], desc: 'Go to a file in the open folders' },
      { keys: [MOD, 'N'], desc: 'New connection' },
      { keys: [MOD, ','], alt: [MOD, 'S'], desc: 'Settings' },
      { keys: [MOD, 'F'], desc: 'Search files' },
      { keys: ['?'], alt: ['F1'], desc: 'Keyboard shortcuts' },
      { keys: ['Esc'], desc: 'Close the dialog or menu' },
    ],
  },
  {
    title: 'Moving around',
    items: [
      { keys: ['F6'], alt: ['Shift', 'F6'], desc: 'Next (previous) part of the window: sidebar, toolbar, tabs, file lists, panel' },
      { keys: [MOD, '1'], desc: 'Left file list' },
      { keys: [MOD, '2'], desc: 'Right file list' },
      { keys: ['Tab'], desc: 'In a file list: switch to the other file list' },
      { keys: [MOD, 'L'], desc: 'Type a folder path (focused file list)' },
      { keys: ['Alt', '←'], alt: ['Alt', '→'], desc: 'Back (forward) to the folder visited before, in the focused file list; the mouse\'s back and forward buttons too' },
      { keys: [MOD, 'B'], desc: 'Show or hide the sidebar' },
      { keys: [MOD, 'J'], alt: [MOD, '`'], desc: 'Show or hide the transfers panel' },
      { keys: ['Shift', 'F10'], alt: ['Menu'], desc: 'Open the menu of the focused item (like a right-click)' },
    ],
  },
  {
    title: 'Tabs',
    items: [
      { keys: [MOD, 'T'], desc: 'New tab' },
      { keys: [MOD, 'W'], desc: 'Close tab' },
      { keys: [MOD, 'Tab'], alt: [MOD, 'Shift', 'Tab'], desc: 'Back to the last tab; keep Ctrl down and press Tab again to go further back' },
      { keys: ['Alt', '1…9'], desc: 'Go to that tab (9: the last one); hold Alt to see their numbers' },
      { keys: [MOD, 'PgDn'], alt: [MOD, 'PgUp'], desc: 'Next (previous) tab, in order' },
      { keys: [MOD, 'Shift', 'PgUp'], alt: [MOD, 'Shift', 'PgDn'], desc: 'Move the tab left or right' },
    ],
  },
  {
    title: 'File lists',
    items: [
      { keys: ['↑'], alt: ['↓'], desc: 'Move between files (Shift: select a range)' },
      { keys: ['Home'], alt: ['End'], desc: 'First or last file' },
      { keys: ['Enter'], desc: 'Open the folder or file' },
      { keys: ['Backspace'], alt: ['Alt', '↑'], desc: 'Up to the parent folder' },
      { keys: ['Space'], desc: 'Select or unselect (with ' + MOD + ': keep others selected)' },
      { keys: [MOD, 'A'], desc: 'Select all' },
      { keys: [MOD, 'Enter'], desc: 'Transfer the selection to the other side' },
      { keys: [MOD, 'C'], alt: [MOD, 'X'], desc: 'Copy (cut) the selection, to paste in another folder, pane or server' },
      { keys: [MOD, 'V'], desc: 'Paste here: what you copied or cut, in FilePilot or in Explorer' },
      { keys: ['F2'], desc: 'Rename' },
      { keys: ['Delete'], desc: 'Delete the selection (to the bin, when that is on)' },
      { keys: [MOD, 'Z'], desc: 'Undo the last rename or delete' },
      { keys: [MOD, 'Shift', 'N'], desc: 'New folder' },
      { keys: ['F5'], alt: [MOD, 'R'], desc: 'Refresh' },
      { keys: ['a–z'], desc: 'Jump to the next name starting with what you type' },
    ],
  },
  {
    title: 'View',
    items: [
      { keys: [MOD, '='], alt: [MOD, '−'], desc: 'Make everything bigger or smaller' },
      { keys: [MOD, '0'], desc: 'Normal size' },
      { keys: [MOD, 'Alt', 'P'], desc: 'Show or hide the preview of the selected file' },
      { keys: [MOD, 'Shift', 'D'], desc: 'Developer tools' },
    ],
  },
];

/** True when typing in this element should not trigger shortcuts. */
/**
 * A dialog is open (settings, properties, the bin, a question…): app-wide
 * shortcuts leave the tabs, panes and panels behind it alone.
 */
export function dialogOpen(): boolean {
  return typeof document !== 'undefined' && !!document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]');
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.closest('.monaco-editor, .xterm')) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}
