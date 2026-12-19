import { describe, expect, it } from 'vitest';
import { moveTo, normalizeOrder } from './panelTabOrder';

describe('the panel tab order', () => {
  it('keeps the saved order, drops unknown tabs and adds new ones at the end', () => {
    expect(normalizeOrder(['ssh', 'gone', 'logs', 'ssh'], ['transfers', 'sync', 'logs', 'ssh'])).toEqual(['ssh', 'logs', 'transfers', 'sync']);
  });

  it('moves a tab before another, or to the end', () => {
    const o = ['a', 'b', 'c', 'd'];
    expect(moveTo(o, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveTo(o, 0, 2)).toEqual(['b', 'a', 'c', 'd']);
    expect(moveTo(o, 0, 4)).toEqual(['b', 'c', 'd', 'a']);
  });
});
