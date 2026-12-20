/**
 * "Open terminal here": the SSH tab opens in a folder. The terminal may not
 * exist yet (the bottom panel shows it only when its tab is open), so the
 * folder waits here until the terminal takes it.
 */
let pending: string | null = null;

export const TERMINAL_HERE_EVENT = 'filepilot:terminal-here';

export function openTerminalHere(path: string) {
  pending = path;
  window.dispatchEvent(new CustomEvent(TERMINAL_HERE_EVENT, { detail: { path } }));
}

/** The folder asked for, once (null when there is none). */
export function takeTerminalDir(): string | null {
  const p = pending;
  pending = null;
  return p;
}

/** `s` as one shell word: nothing in it is expanded (a leading ~/ still means home). */
export function shellWord(s: string): string {
  const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
  if (s === '~') return '~';
  if (s.startsWith('~/')) return `~/${q(s.slice(2))}`;
  return q(s);
}

/**
 * `cd` to `dir` as one shell word (nothing in it is expanded). A leading
 * space keeps it out of the shell's history where it ignores such lines
 * (bash's ignorespace, the default on Debian and Ubuntu).
 */
export function cdCommand(dir: string): string {
  return ` cd -- ${shellWord(dir)}\n`;
}
