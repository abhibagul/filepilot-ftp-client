/**
 * The grid's side views: the whole value of a cell (as text, or readable
 * when it is WordPress's serialized format or JSON), and a row as a form.
 */
import { useMemo, useState } from 'react';
import { editorOf, type GridColumn, type GridValue } from './PluginGrid';
import { flatten, readable, setAt, writeBack, type Tree } from './gridValues';

const text = (v: GridValue | undefined) => (v === null || v === undefined ? '' : typeof v === 'object' ? ('$text' in v ? v.$text : '') : String(v));

function leafText(v: Tree) {
  return v.t === 'str' || v.t === 'int' || v.t === 'float' ? v.v : v.t === 'bool' ? (v.v ? 'true' : 'false') : v.t === 'null' ? 'null' : '';
}

/** A tree of a serialized or JSON value: each plain value can be changed in place. */
export function ReadableTree({ value, editable, onChange }: { value: string; editable: boolean; onChange: (next: string) => void }) {
  const r = useMemo(() => readable(value), [value]);
  if (!r) return <div className="fpg-muted">Not a serialized or JSON value.</div>;
  const rows = flatten(r.tree);
  const change = (path: number[], old: Tree, to: string) => {
    const next: Tree =
      old.t === 'bool' ? { t: 'bool', v: to === 'true' } : old.t === 'int' && /^-?\d+$/.test(to) ? { t: 'int', v: to } : old.t === 'float' && to.trim() !== '' && !Number.isNaN(Number(to)) ? { t: 'float', v: to } : { t: 'str', v: to };
    onChange(writeBack(r, setAt(r.tree, path, next)));
  };
  return (
    <div className="fpg-tree" role="tree">
      <div className="fpg-muted" style={{ marginBottom: 4 }}>
        {r.kind === 'php' ? 'WordPress (PHP serialized)' : 'JSON'}: lengths and quotes are written for you.
      </div>
      {rows.map((row) => (
        <div key={row.path.join('.')} role="treeitem" className="fpg-tree-row" style={{ paddingLeft: row.depth * 16 }}>
          <span className="fpg-tree-key" title={row.key}>
            {row.key}
          </span>
          {row.value.t === 'list' ? (
            <span className="fpg-muted">
              {row.value.cls ? `${row.value.cls} ` : ''}
              {row.value.items.length} item{row.value.items.length === 1 ? '' : 's'}
            </span>
          ) : row.value.t === 'bool' ? (
            <select aria-label={row.key} value={leafText(row.value)} disabled={!editable} onChange={(e) => change(row.path, row.value, e.target.value)}>
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          ) : row.value.t === 'null' ? (
            <span className="fpg-muted">null</span>
          ) : (
            <input aria-label={row.key} defaultValue={leafText(row.value)} readOnly={!editable} onBlur={(e) => e.target.value !== leafText(row.value) && change(row.path, row.value, e.target.value)} />
          )}
        </div>
      ))}
    </div>
  );
}

/** One row, top to bottom: each column with an editor that fits it. */
export function RowForm({
  cols,
  row,
  total,
  label,
  valueAt,
  canEdit,
  setCell,
  go,
}: {
  cols: GridColumn[];
  row: number;
  total: number;
  label: string;
  valueAt: (r: number, c: number) => GridValue | undefined;
  canEdit: (r: number, c: number) => boolean;
  setCell: (r: number, c: number, v: GridValue) => void;
  go: (row: number) => void;
}) {
  const [tree, setTree] = useState<number | null>(null);
  return (
    <div className="fpg-form">
      <div className="fpg-form-head">
        <strong>Row {label}</strong>
        <span className="fpg-muted">
          {row + 1} of {total}
        </span>
        <span className="fpg-spacer" />
        <button type="button" className="fpg-icon" aria-label="Row before" disabled={row <= 0} onClick={() => go(row - 1)}>
          ‹
        </button>
        <button type="button" className="fpg-icon" aria-label="Row after" disabled={row >= total - 1} onClick={() => go(row + 1)}>
          ›
        </button>
      </div>
      <div className="fpg-form-body">
        {cols.map((col, c) => {
          const v = valueAt(row, c);
          const kind = editorOf(col);
          const ok = canEdit(row, c);
          const id = `fpg-f-${c}`;
          const t = text(v);
          const isNull = v === null;
          const r = typeof v === 'string' ? readable(v) : null;
          let input: React.ReactNode;
          if (v !== null && typeof v === 'object' && '$bytes' in v) input = <span className="fpg-muted">binary data: change it with SQL</span>;
          else if (kind === 'bool')
            input = (
              <input id={id} type="checkbox" checked={!!Number(v) || v === true} disabled={!ok} onChange={(e) => setCell(row, c, typeof v === 'boolean' ? e.target.checked : e.target.checked ? 1 : 0)} />
            );
          else if (kind === 'select' && col.options)
            input = (
              <select id={id} value={isNull ? '\u0000null' : t} disabled={!ok} onChange={(e) => setCell(row, c, e.target.value === '\u0000null' ? null : e.target.value)}>
                {col.nullable && <option value={'\u0000null'}>NULL</option>}
                {!col.options.some((o) => o.value === t) && !isNull && <option value={t}>{t}</option>}
                {col.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label === o.value ? o.value : `${o.value} · ${o.label}`}
                  </option>
                ))}
              </select>
            );
          else if (kind === 'long' || kind === 'json' || t.length > 80 || t.includes('\n'))
            input = <textarea id={id} rows={Math.min(8, Math.max(2, t.split('\n').length))} defaultValue={t} key={`${row}:${c}:${t.length}`} readOnly={!ok} placeholder={isNull ? 'NULL' : ''} onBlur={(e) => e.target.value !== t && setCell(row, c, typeof v === 'number' && !Number.isNaN(Number(e.target.value)) ? Number(e.target.value) : e.target.value)} />;
          else
            input = (
              <input
                id={id}
                key={`${row}:${c}:${t}`}
                type={kind === 'date' ? 'date' : kind === 'time' ? 'time' : kind === 'datetime' && /^\d{4}-/.test(t) ? 'datetime-local' : 'text'}
                step={kind === 'datetime' || kind === 'time' ? 1 : undefined}
                defaultValue={kind === 'datetime' && /^\d{4}-/.test(t) ? t.replace(' ', 'T').slice(0, 19) : t}
                readOnly={!ok}
                placeholder={isNull ? 'NULL' : v === undefined ? 'default' : ''}
                onBlur={(e) => {
                  const raw = kind === 'datetime' && e.target.type === 'datetime-local' ? (e.target.value.length === 16 ? `${e.target.value}:00` : e.target.value).replace('T', ' ') : e.target.value;
                  if (raw !== t) setCell(row, c, typeof v === 'number' && raw.trim() !== '' && !Number.isNaN(Number(raw)) ? Number(raw) : raw);
                }}
              />
            );
          return (
            <div key={c} className="fpg-form-field">
              <label htmlFor={id}>
                <span>{col.key ? '⚿ ' : ''}{col.name}</span>
                <span className="fpg-type">{col.type}</span>
              </label>
              <div className="fpg-form-input">
                {input}
                <span className="fpg-form-tools">
                  {col.nullable && ok && !isNull && (
                    <button type="button" className="fpg-link" onClick={() => setCell(row, c, null)}>
                      Set NULL
                    </button>
                  )}
                  {r && (
                    <button type="button" className="fpg-link" onClick={() => setTree(tree === c ? null : c)}>
                      {tree === c ? 'Hide readable' : 'Readable'}
                    </button>
                  )}
                </span>
                {r && tree === c && <ReadableTree value={t} editable={ok} onChange={(next) => setCell(row, c, next)} />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
