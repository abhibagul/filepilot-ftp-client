// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { cdCommand, openTerminalHere, takeTerminalDir, TERMINAL_HERE_EVENT } from './terminalHere';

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
    expect(cdCommand('/var/www/it\'s $(here)')).toBe("cd -- '/var/www/it'\\''s $(here)'\n");
  });
});
