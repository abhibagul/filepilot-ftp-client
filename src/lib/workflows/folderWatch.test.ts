import { describe, expect, it } from 'vitest';
import { checkFolder, markStarted, putBack, watchSignature, checkEveryMs, matchesPattern, type Listed, type WatchMemory, type WatchPending } from './folderWatch';
import { describeTrigger } from './triggers';

const file = (name: string, size = 10, modified = '2026-12-18T10:00:00Z'): Listed => ({ name, path: `/inbox/${name}`, size, modified });
const trigger = { type: 'folder' as const, folder: { connection: 'p1', path: '/inbox' }, pattern: '*.csv' };
const sig = watchSignature(trigger);

/** Run checks in a row and collect the names that would start runs. */
function checks(listings: Listed[][], pattern = trigger.pattern, startMemory?: WatchMemory) {
  let memory = startMemory;
  let pending: WatchPending = {};
  const started: string[][] = [];
  for (const entries of listings) {
    const r = checkFolder(memory, sig, pending, entries, pattern);
    memory = r.memory;
    pending = r.pending;
    for (const f of r.ready) memory = markStarted(memory, f.path);
    started.push(r.ready.map((f) => f.name));
  }
  return { started, memory: memory! };
}

describe('when files appear in a folder', () => {
  it('ignores what is there at first, and starts a new file once it stopped changing', () => {
    const { started } = checks([
      [file('old.csv')],
      [file('old.csv'), file('new.csv', 100)],
      [file('old.csv'), file('new.csv', 500)], // still arriving
      [file('old.csv'), file('new.csv', 500)], // done
      [file('old.csv'), file('new.csv', 500)],
    ]);
    expect(started).toEqual([[], [], [], ['new.csv'], []]);
  });

  it('starts each file once, and again after it was moved away and came back', () => {
    const { started } = checks([[], [file('a.csv')], [file('a.csv')], [file('a.csv', 20)], [], [file('a.csv')], [file('a.csv')]]);
    // Changed in place (size 20): no new run. Gone, then back: a new run.
    expect(started).toEqual([[], [], ['a.csv'], [], [], [], ['a.csv']]);
  });

  it('only counts files like the pattern, and never folders', () => {
    const { started } = checks([[], [file('a.csv'), file('b.txt'), { ...file('dir.csv'), isDir: true }], [file('a.csv'), file('b.txt'), { ...file('dir.csv'), isDir: true }]]);
    expect(started.flat()).toEqual(['a.csv']);
    expect(matchesPattern('REPORT.CSV', '*.pdf, *.csv')).toBe(true);
    expect(matchesPattern('x', '')).toBe(true);
  });

  it('starts over for another folder or pattern', () => {
    const { memory } = checks([[file('a.csv')]]);
    const r = checkFolder(memory, watchSignature({ ...trigger, pattern: '*.pdf' }), {}, [file('a.csv'), file('b.pdf')], '*.pdf');
    expect(r.ready).toEqual([]);
    expect(r.memory.known).toEqual(['/inbox/b.pdf']);
  });

  it('starts at most the limit per check, the rest at the next', () => {
    const many = Array.from({ length: 5 }, (_, i) => file(`f${i}.csv`));
    let memory: WatchMemory = { sig, known: [] };
    let r = checkFolder(memory, sig, {}, many, '*.csv', 2);
    r = checkFolder(r.memory, sig, r.pending, many, '*.csv', 2);
    expect(r.ready.map((f) => f.name)).toEqual(['f0.csv', 'f1.csv']);
    memory = r.ready.reduce((m, f) => markStarted(m, f.path), r.memory);
    r = checkFolder(memory, sig, r.pending, many, '*.csv', 2);
    expect(r.ready.map((f) => f.name)).toEqual(['f2.csv', 'f3.csv']);
  });

  it('puts back a file whose run could not start', () => {
    let r = checkFolder({ sig, known: [] }, sig, {}, [file('a.csv')], '*.csv');
    r = checkFolder(r.memory, sig, r.pending, [file('a.csv')], '*.csv');
    expect(r.ready.map((f) => f.name)).toEqual(['a.csv']);
    // The workflow was busy: not marked started, ready again next time.
    const again = checkFolder(r.memory, sig, putBack(r.pending, r.ready[0]), [file('a.csv')], '*.csv');
    expect(again.ready.map((f) => f.name)).toEqual(['a.csv']);
  });

  it('checks this computer every 15 s and servers as asked, and describes itself', () => {
    expect(checkEveryMs({ ...trigger, folder: { connection: 'local', path: 'C:/in' } })).toBe(15_000);
    expect(checkEveryMs(trigger)).toBe(5 * 60_000);
    expect(checkEveryMs({ ...trigger, everyMinutes: 1 })).toBe(60_000);
    const names = { connection: (id: string) => (id === 'p1' ? 'Partner' : id), workflow: (id: string) => id };
    expect(describeTrigger(trigger, names)).toBe('When files appear in Partner:/inbox (*.csv), checked every 5 min');
    expect(describeTrigger({ type: 'folder', folder: { connection: 'local', path: 'C:\\Drop' } }, names)).toBe('When files appear in C:\\Drop');
  });
});
