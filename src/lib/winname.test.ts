import { describe, expect, it } from 'vitest';
import { downloadNames, windowsSafeName } from './winname';

describe('names Windows can hold', () => {
  it('matches the engine rules', () => {
    expect(windowsSafeName('a:b.txt')).toBe('a_b.txt');
    expect(windowsSafeName('what?*.png')).toBe('what__.png');
    expect(windowsSafeName('notes. ')).toBe('notes');
    expect(windowsSafeName('CON')).toBe('_CON');
    expect(windowsSafeName('nul.txt')).toBe('_nul.txt');
    expect(windowsSafeName('com0.log')).toBe('com0.log');
    expect(windowsSafeName('console.log')).toBe('console.log');
    expect(windowsSafeName('...')).toBe('unnamed');
  });

  it('keeps several downloads apart', () => {
    expect(downloadNames(['index.php', 'Index.php', 'a:b'], ['a_b'], true, true)).toEqual(['index.php', 'Index (2).php', 'a_b (2)']);
    // An unchanged name that exists was already asked about: not renamed.
    expect(downloadNames(['readme.md'], ['README.md'], true, true)).toEqual(['readme.md']);
    expect(downloadNames(['A', 'a'], [], false, false)).toEqual(['A', 'a']);
  });
});
