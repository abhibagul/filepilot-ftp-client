import { useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { allSteps, STEP_GROUPS, type StepDef } from '../../lib/workflows/catalog';
import { DRAG_MIME, type DragItem } from './StepList';
import { StepIcon } from './fields';

function useFiltered(query: string) {
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return STEP_GROUPS.map((g) => ({ group: g, steps: allSteps().filter((s) => s.group === g.id) })).filter((g) => g.steps.length > 0);
    // Searching: best matches first (the title, then the description).
    const score = (s: StepDef) => {
      const t = s.title.toLowerCase();
      if (t.startsWith(q)) return 0;
      if (t.includes(q)) return 1;
      if (q.split(/\s+/).every((w) => t.includes(w))) return 2;
      if (`${s.description} ${s.group}`.toLowerCase().includes(q)) return 3;
      return -1;
    };
    const hits = allSteps()
      .map((s) => ({ s, n: score(s) }))
      .filter((x) => x.n >= 0)
      .sort((a, b) => a.n - b.n)
      .map((x) => x.s);
    return hits.length ? [{ group: { id: 'Files' as const, label: 'Best matches', description: `for “${query.trim()}”` }, steps: hits }] : [];
  }, [query]);
}

function BlockButton({ def, onPick, onDragStart, onDragEnd, compact }: { def: StepDef; onPick: (kind: string) => void; onDragStart?: (d: DragItem) => void; onDragEnd?: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      draggable={!!onDragStart}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, `new:${def.kind}`);
        e.dataTransfer.effectAllowed = 'copy';
        onDragStart?.({ type: 'new', kind: def.kind });
      }}
      onDragEnd={onDragEnd}
      onClick={() => onPick(def.kind)}
      title={def.description}
      className="w-full flex items-start gap-2.5 text-left p-2 rounded-lg border border-transparent hover:border-border hover:bg-surface-hover bg-transparent cursor-pointer"
    >
      <StepIcon name={def.icon} group={def.group} size={13} kind={def.kind} />
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-text-primary">{def.title}</span>
        {!compact && <span className="block text-[11px] text-text-muted leading-snug">{def.description}</span>}
      </span>
    </button>
  );
}

/** The blocks beside the steps: drag one onto the list, or click to add it at the end. */
export function StepLibraryPanel({ onPick, onDragStart, onDragEnd, onClose }: { onPick: (kind: string) => void; onDragStart: (d: DragItem) => void; onDragEnd: () => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const groups = useFiltered(query);
  return (
    <aside aria-label="Blocks" className="w-60 shrink-0 border-r border-border bg-surface-2/60 flex flex-col min-h-0">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Blocks</h3>
        <button type="button" onClick={onClose} aria-label="Hide blocks" title="Hide blocks" className="w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
          <X size={13} />
        </button>
      </div>
      <div className="px-3 pb-2">
        <label className="relative block">
          <span className="sr-only">Find a block</span>
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a block"
            className="w-full h-8 pl-7 pr-2 rounded-lg bg-surface-1 border border-border text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
          />
        </label>
        <p className="text-[11px] text-text-muted mt-2 leading-snug">Drag a block onto the steps, or click it to add it at the end.</p>
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-3">
        {groups.map(({ group, steps }) => (
          <section key={group.id} aria-label={group.label}>
            <h4 className="px-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">{group.label}</h4>
            {steps.map((def) => (
              <BlockButton key={def.kind} def={def} onPick={onPick} onDragStart={onDragStart} onDragEnd={onDragEnd} compact />
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}

/** "Add a step": a dialog with every block, searchable. */
export function AddStepDialog({ onPick, onClose }: { onPick: (kind: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const groups = useFiltered(query);
  const listRef = useRef<HTMLDivElement>(null);
  const first = groups[0]?.steps[0];
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="add-step-title" className="fixed inset-0 z-[60] flex items-start justify-center pt-[8vh] p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full max-w-2xl max-h-[78vh] flex flex-col rounded-2xl border border-border bg-surface-1 shadow-2xl text-left animate-scale-in">
        <div className="flex items-center gap-3 px-4 pt-4 pb-3 border-b border-border">
          <h2 id="add-step-title" className="text-sm font-bold text-text-primary shrink-0">
            Add a step
          </h2>
          <label className="relative block flex-1">
            <span className="sr-only">Find a step</span>
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && first) {
                  e.preventDefault();
                  onPick(first.kind);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
                }
              }}
              placeholder="What should it do? e.g. copy, delete, slack, ssh"
              className="w-full h-9 pl-8 pr-3 rounded-xl bg-surface-2 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
            />
          </label>
          <button type="button" onClick={onClose} aria-label="Close" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>
        <div
          ref={listRef}
          className="flex-1 overflow-y-auto p-3 space-y-4"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            const all = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
            const i = all.indexOf(document.activeElement as HTMLButtonElement);
            const next = all[i + (e.key === 'ArrowDown' ? 1 : -1)];
            if (next) {
              e.preventDefault();
              next.focus();
            }
          }}
        >
          {groups.length === 0 && <p className="text-xs text-text-muted px-1">No step matches “{query}”.</p>}
          {groups.map(({ group, steps }) => (
            <section key={group.id} aria-labelledby={`grp-${group.id}`}>
              <h3 id={`grp-${group.id}`} className="px-1 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                {group.label} <span className="font-normal normal-case tracking-normal">· {group.description}</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                {steps.map((def) => (
                  <BlockButton key={def.kind} def={def} onPick={onPick} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
