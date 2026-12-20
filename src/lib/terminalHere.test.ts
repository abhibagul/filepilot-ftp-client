// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { cdCommand, openTerminalHere, shellWord, takeTerminalDir, TERMINAL_HERE_EVENT } from './terminalHere';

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
});
