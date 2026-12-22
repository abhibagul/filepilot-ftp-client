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

/**
 * A command to run in a new SSH tab (a plugin's "shell into this
 * container"): the server's login and the command, taken once by the terminal.
 */
export interface TerminalRun {
  title: string;
  command: string;
  credentials: { host: string; port?: number; username?: string; password?: string; options?: Record<string, string>; profile_id?: string };
}

let pendingRuns: TerminalRun[] = [];
export const TERMINAL_RUN_EVENT = 'filepilot:terminal-run';

export function runInTerminal(run: TerminalRun) {
  pendingRuns.push(run);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TERMINAL_RUN_EVENT));
}

export function takeTerminalRuns(): TerminalRun[] {
  const r = pendingRuns;
  pendingRuns = [];
  return r;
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

/**
 * A `cd` that leaves no trace: once it worked, the line it was typed on is
 * erased (cursor up over it, clear to the end), so the prompt just updates.
 * If the cd fails, its error stays. `column` is where the prompt ends,
 * `cols` the terminal's width (a long path takes more than one row).
 */
export function quietCdCommand(dir: string, column: number, cols: number): string {
  const word = shellWord(dir);
  const line = (rows: number) => ` cd -- ${word} && printf '\\033[${rows}A\\033[J'`;
  let rows = 1;
  for (let i = 0; i < 4; i++) {
    const needed = Math.max(1, Math.ceil((column + line(rows).length) / Math.max(1, cols)));
    if (needed === rows) break;
    rows = needed;
  }
  return `${line(rows)}\n`;
}

/** The text before the cursor ends like a shell prompt ("$ ", "# ", "% ", "❯ "…). */
export function looksLikePrompt(beforeCursor: string): boolean {
  // The symbol and one space, as prompts end (a progress line "45%" has none).
  return /[$#%>❯➜λ»] $/.test(beforeCursor);
}
