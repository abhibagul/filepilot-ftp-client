// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { cdCommand, looksLikePrompt, openTerminalHere, quietCdCommand, shellWord, takeTerminalDir, TERMINAL_HERE_EVENT } from './terminalHere';

describe('terminal here', () => {
  it('hands the folder over once and announces it', () => {
    const seen = vi.fn();
    window.addEventListener(TERMINAL_HERE_EVENT, seen);
    openTerminalHere('/var/www/site');
    expect(seen).toHaveBeenCalledTimes(1);
    expect(takeTerminalDir()).toBe('/var/www/site');
    expect(takeTerminalDir()).toBeNull();
    window.removeEventListener(TERMINAL_HERE_EVENT, seen);
  });

  it('quotes the folder so nothing in it runs', () => {
    expect(cdCommand('/var/www/it\'s $(here)')).toBe(" cd -- '/var/www/it'\\''s $(here)'\n");
  });

  it('keeps a leading ~/ meaning home, and quotes the rest', () => {
    expect(shellWord('~/my site')).toBe("~/'my site'");
    expect(shellWord('~')).toBe('~');
    expect(shellWord('/srv/`id`/$HOME "x"')).toBe("'/srv/`id`/$HOME \"x\"'");
  });

  it('types a cd that erases its own line, over as many rows as it takes', () => {
    expect(quietCdCommand('/var/www', 20, 120)).toBe(" cd -- '/var/www' && printf '\\033[1A\\033[J'\n");
    // Prompt 40 wide, a long path in an 80-column terminal: two rows.
    const long = '/home/u/domains/blanchedalmond-lyrebird-996446.hostingersite.com/nodejs';
    expect(quietCdCommand(long, 40, 80)).toContain('\\033[2A');
  });

  it('knows a prompt from a running program', () => {
    expect(looksLikePrompt('[u@host www]$ ')).toBe(true);
    expect(looksLikePrompt('root@host:~# ')).toBe(true);
    expect(looksLikePrompt('~/site ❯ ')).toBe(true);
    expect(looksLikePrompt('[u@host www]$ ls -l')).toBe(false);
    expect(looksLikePrompt('Downloading 45%')).toBe(false);
  });
});
