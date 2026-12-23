import { describe, expect, it } from 'vitest';
import { flatten, jsonProblem, phpSerialize, phpUnserialize, readable, setAt, writeBack } from './gridValues';
import { editorOf } from './PluginGrid';
import { parseDelimited } from '../../lib/pluginDatabase';

describe('readable values', () => {
  it('reads and writes PHP serialized values, lengths in bytes', () => {
    const s = 'a:2:{s:4:"name";s:6:"Chloé";s:4:"tags";a:1:{i:0;s:3:"new";}}';
    const t = phpUnserialize(s)!;
    expect(phpSerialize(t)).toBe(s);
    const r = readable(s)!;
    expect(r.kind).toBe('php');
    const rows = flatten(r.tree);
    expect(rows.map((x) => [x.key, x.depth])).toEqual([['name', 0], ['tags', 0], ['0', 1]]);
    const next = writeBack(r, setAt(r.tree, [0], { t: 'str', v: 'Zoë Ä' }));
    expect(next).toBe('a:2:{s:4:"name";s:7:"Zoë Ä";s:4:"tags";a:1:{i:0;s:3:"new";}}');
    expect(phpUnserialize('s:9:"broken";')).toBeNull();
  });

  it('reads JSON objects and lists; plain text is not readable', () => {
    const r = readable('{"a":1,"b":[true,null]}')!;
    expect(r.kind).toBe('json');
    expect(writeBack(r, setAt(r.tree, [0], { t: 'int', v: '2' }))).toBe('{"a":2,"b":[true,null]}');
    expect(readable('hello')).toBeNull();
    expect(readable('42')).toBeNull();
    expect(jsonProblem('{"a":')).toMatch(/JSON|Unexpected|end/i);
    expect(jsonProblem('{"a":1}')).toBeNull();
  });

  it('picks an editor from the column type', () => {
    expect(editorOf({ name: 'x', type: 'tinyint(1)' })).toBe('bool');
    expect(editorOf({ name: 'x', type: 'datetime' })).toBe('datetime');
    expect(editorOf({ name: 'x', type: 'date' })).toBe('date');
    expect(editorOf({ name: 'x', type: 'longtext' })).toBe('long');
    expect(editorOf({ name: 'x', type: 'json' })).toBe('json');
    expect(editorOf({ name: 'x', type: 'bigint(20) unsigned' })).toBe('number');
    expect(editorOf({ name: 'x', type: "enum('a','b')", options: [{ value: 'a', label: 'a' }] })).toBe('select');
    expect(editorOf({ name: 'x', type: 'varchar(20)' })).toBe('text');
  });
});

describe('CSV files', () => {
  it('reads quotes, line ends in quotes, and Excel’s separators', () => {
    expect(parseDelimited('name,note\r\nAna,"says ""hi"", twice"\r\nBen,"two\nlines"\r\n')).toEqual({ columns: ['name', 'note'], rows: [['Ana', 'says "hi", twice'], ['Ben', 'two\nlines']] });
    expect(parseDelimited('a;b\n1;2\n')).toEqual({ columns: ['a', 'b'], rows: [['1', '2']] });
    expect(parseDelimited('a\tb\n1\t2').rows).toEqual([['1', '2']]);
  });
});
