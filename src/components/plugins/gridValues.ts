/**
 * Values a grid shows readably: PHP serialized values (WordPress keeps its
 * settings so) and JSON, as a tree to read and edit, written back in their
 * own format (PHP string lengths in bytes, written again).
 */

export type Tree =
  | { t: 'null' }
  | { t: 'bool'; v: boolean }
  | { t: 'int' | 'float'; v: string }
  | { t: 'str'; v: string }
  | { t: 'list'; items: Array<{ key: Tree; value: Tree }>; cls?: string | null; json?: 'array' | 'object' };

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A PHP serialized value, or null when the text is not one. */
export function phpUnserialize(text: string): Tree | null {
  const b = enc.encode(text);
  let i = 0;
  const until = (ch: string) => {
    const j = b.indexOf(ch.charCodeAt(0), i);
    if (j < 0) throw new Error('end');
    const s = dec.decode(b.subarray(i, j));
    i = j + 1;
    return s;
  };
  const expect = (ch: string) => {
    if (b[i] !== ch.charCodeAt(0)) throw new Error('shape');
    i += 1;
  };
  const value = (): Tree => {
    const t = String.fromCharCode(b[i]);
    i += 1;
    if (t === 'N') {
      expect(';');
      return { t: 'null' };
    }
    expect(':');
    if (t === 'b') return { t: 'bool', v: until(';') === '1' };
    if (t === 'i') return { t: 'int', v: until(';') };
    if (t === 'd') return { t: 'float', v: until(';') };
    if (t === 's') {
      const len = Number(until(':'));
      if (!Number.isInteger(len) || len < 0 || i + 1 + len > b.length) throw new Error('length');
      expect('"');
      const v = dec.decode(b.subarray(i, i + len));
      i += len;
      expect('"');
      expect(';');
      return { t: 'str', v };
    }
    if (t === 'a' || t === 'O') {
      let cls: string | null = null;
      if (t === 'O') {
        const len = Number(until(':'));
        expect('"');
        cls = dec.decode(b.subarray(i, i + len));
        i += len;
        expect('"');
        expect(':');
      }
      const n = Number(until(':'));
      expect('{');
      const items: Array<{ key: Tree; value: Tree }> = [];
      for (let k = 0; k < n; k++) items.push({ key: value(), value: value() });
      expect('}');
      return { t: 'list', items, cls };
    }
    throw new Error('kind');
  };
  if (!/^[aObidsN][:;]/.test(text)) return null;
  try {
    const v = value();
    return i === b.length ? v : null;
  } catch {
    return null;
  }
}

export function phpSerialize(v: Tree): string {
  switch (v.t) {
    case 'null':
      return 'N;';
    case 'bool':
      return `b:${v.v ? 1 : 0};`;
    case 'int':
      return `i:${v.v};`;
    case 'float':
      return `d:${v.v};`;
    case 'str':
      return `s:${enc.encode(v.v).length}:"${v.v}";`;
    case 'list': {
      const body = v.items.map((it) => phpSerialize(it.key) + phpSerialize(it.value)).join('');
      return v.cls ? `O:${enc.encode(v.cls).length}:"${v.cls}":${v.items.length}:{${body}}` : `a:${v.items.length}:{${body}}`;
    }
  }
}

function fromJson(x: unknown): Tree {
  if (x === null) return { t: 'null' };
  if (typeof x === 'boolean') return { t: 'bool', v: x };
  if (typeof x === 'number') return { t: Number.isInteger(x) ? 'int' : 'float', v: String(x) };
  if (typeof x === 'string') return { t: 'str', v: x };
  if (Array.isArray(x)) return { t: 'list', json: 'array', items: x.map((v, i) => ({ key: { t: 'int', v: String(i) }, value: fromJson(v) })) };
  return { t: 'list', json: 'object', items: Object.entries(x as Record<string, unknown>).map(([k, v]) => ({ key: { t: 'str', v: k }, value: fromJson(v) })) };
}

function toJson(v: Tree): unknown {
  switch (v.t) {
    case 'null':
      return null;
    case 'bool':
      return v.v;
    case 'int':
    case 'float':
      return Number(v.v);
    case 'str':
      return v.v;
    case 'list':
      return v.json === 'array' ? v.items.map((it) => toJson(it.value)) : Object.fromEntries(v.items.map((it) => [String(keyText(it.key)), toJson(it.value)]));
  }
}

const keyText = (k: Tree) => (k.t === 'str' || k.t === 'int' || k.t === 'float' ? k.v : k.t === 'bool' ? String(k.v) : '');

export type Readable = { kind: 'php' | 'json'; tree: Tree };

/** The value as a tree when it is PHP serialized or a JSON object or list. */
export function readable(text: string): Readable | null {
  const s = text.trim();
  if (!s) return null;
  const php = phpUnserialize(s);
  if (php && php.t === 'list') return { kind: 'php', tree: php };
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const tree = fromJson(JSON.parse(s));
      if (tree.t === 'list') return { kind: 'json', tree };
    } catch {
      /* not JSON */
    }
  }
  return null;
}

export function writeBack(r: Readable, tree: Tree): string {
  return r.kind === 'php' ? phpSerialize(tree) : JSON.stringify(toJson(tree));
}

/** The tree with the value at `path` (item indexes) set to `to`. */
export function setAt(tree: Tree, path: number[], to: Tree): Tree {
  if (!path.length) return to;
  if (tree.t !== 'list') return tree;
  const [i, ...rest] = path;
  return { ...tree, items: tree.items.map((it, k) => (k === i ? { key: it.key, value: setAt(it.value, rest, to) } : it)) };
}

/** Rows to show: each leaf with its path and depth (lists open). */
export function flatten(tree: Tree, depth = 0, path: number[] = [], out: Array<{ path: number[]; depth: number; key: string; value: Tree }> = []) {
  if (tree.t !== 'list') return out;
  tree.items.forEach((it, i) => {
    out.push({ path: [...path, i], depth, key: keyText(it.key), value: it.value });
    if (it.value.t === 'list') flatten(it.value, depth + 1, [...path, i], out);
  });
  return out;
}

/** Text that is a valid JSON value (to check before saving a JSON column). */
export function jsonProblem(text: string): string | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'Not valid JSON';
  }
}
