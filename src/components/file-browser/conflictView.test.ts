import { describe, expect, it } from 'vitest';
import { comparison, keepBothName, replaces } from './conflictView';

describe('the "file already exists" question', () => {
  it('finds a free name to keep both', () => {
    expect(keepBothName('logo.webp', ['logo.webp'])).toBe('logo (2).webp');
    expect(keepBothName('logo.webp', ['logo.webp', 'Logo (2).webp'])).toBe('logo (3).webp');
    expect(keepBothName('Makefile', ['Makefile'])).toBe('Makefile (2)');
    expect(keepBothName('.htaccess', ['.htaccess'])).toBe('.htaccess (2)');
  });

  it('says how the two differ', () => {
    expect(comparison({ size: 20, time: 2 }, { size: 10, time: 1 })).toBe('The incoming file is newer and larger.');
    expect(comparison({ size: 10, time: 1 }, { size: 10, time: 2 })).toBe('The incoming file is older.');
    expect(comparison({ size: 10, time: 1 }, { size: 10, time: 1 })).toContain('probably the same file');
    expect(comparison({ size: 10, time: 1 }, null)).toBe('');
  });

  it('replaces only when the condition holds', () => {
    const inc = { size: 10, time: 5 };
    expect(replaces('newer', inc, { size: 10, time: 1 })).toBe(true);
    expect(replaces('newer', inc, { size: 10, time: 9 })).toBe(false);
    expect(replaces('differentSize', inc, { size: 10, time: 1 })).toBe(false);
    expect(replaces('differentSizeOrNewer', inc, { size: 11, time: 9 })).toBe(true);
    expect(replaces('skip', inc, null)).toBe(false);
  });
});
