import { describe, expect, it } from 'vitest';
import { patternMatcher } from './pattern';

describe('patternMatcher', () => {
  it('matches globs, ignoring case', () => {
    const m = patternMatcher('*.php')!;
    expect(m('index.php')).toBe(true);
    expect(m('INDEX.PHP')).toBe(true);
    expect(m('index.php.bak')).toBe(false);
    expect(patternMatcher('img??.jpg')!('img01.jpg')).toBe(true);
    expect(patternMatcher('img??.jpg')!('img1.jpg')).toBe(false);
  });

  it('takes several patterns and bare words', () => {
    const m = patternMatcher('*.log, *.tmp; cache')!;
    expect(['error.log', 'a.tmp', 'wp-cache-old', 'index.php'].map(m)).toEqual([true, true, true, false]);
  });

  it('treats regex characters literally', () => {
    const m = patternMatcher('a+b(1).txt')!;
    expect(m('a+b(1).txt')).toBe(true);
    expect(m('aab1.txt')).toBe(false);
  });

  it('gives nothing for an empty pattern', () => {
    expect(patternMatcher('  , ')).toBeNull();
  });
});
