import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { GripVertical, Plus, MoreHorizontal, CheckCircle2, XCircle, AlertTriangle, MinusCircle, Loader2, Ban } from 'lucide-react';
import { stepDef, type Names } from '../../lib/workflows/catalog';
import type { Step, StepResult } from '../../lib/workflows/types';
import type { Slot } from '../../lib/workflows/tree';
import { StepIcon } from './fields';

/** What is being dragged: a step of the list, or a new block from the library. */
export type DragItem = { type: 'move'; id: string } | { type: 'new'; kind: string };

export const DRAG_MIME = 'application/x-filepilot-step';

export interface StepListProps {
  steps: Step[];
  parentId: string | null;
  branch: 'children' | 'elseChildren';
  names: Names;
  selectedId: string | null;
  results: Map<string, StepResult>;
  running: Set<string>;
  drag: DragItem | null;
  onSelect: (id: string) => void;
  onAdd: (slot: Slot) => void;
  onDrop: (slot: Slot) => void;
  onDragStart: (item: DragItem) => void;
  onDragEnd: () => void;
  onKey: (id: string, e: KeyboardEvent) => void;
  onMenu: (id: string, x: number, y: number) => void;
}

function StatusBadge({ result, running }: { result?: StepResult; running: boolean }) {
  if (running) return <Loader2 size={14} className="animate-spin text-brand-500 shrink-0" aria-label="Running" />;
  if (!result) return null;
  const common = 'shrink-0';
  switch (result.status) {
    case 'ok':
      return <CheckCircle2 size={14} className={`${common} text-accent-green`} aria-label="Worked" />;
    case 'failed':
      return <XCircle size={14} className={`${common} text-accent-red`} aria-label="Failed" />;
    case 'problems':
      return <AlertTriangle size={14} className={`${common} text-amber-500`} aria-label="Had problems" />;
    case 'stopped':
      return <Ban size={14} className={`${common} text-text-muted`} aria-label="Stopped" />;
    default:
      return <MinusCircle size={14} className={`${common} text-text-muted`} aria-label="Skipped" />;
  }
}

/** A gap between steps: a "+" to add, and a drop target while dragging. */
function Gap({ slot, label, drag, onAdd, onDrop, last }: { slot: Slot; label: string; drag: DragItem | null; onAdd: (s: Slot) => void; onDrop: (s: Slot) => void; last?: boolean }) {
  const [over, setOver] = useState(false);
  if (drag) {
    return (
      <div
        onDragOver={(e: DragEvent) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = drag.type === 'new' ? 'copy' : 'move';
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          onDrop(slot);
        }}
        className={`my-1 rounded-lg border-2 border-dashed transition-all flex items-center justify-center text-[11px] ${
          over ? 'h-10 border-brand-500 bg-brand-500/10 text-brand-500' : 'h-5 border-border/70 text-transparent'
        }`}
      >
        Drop here
      </div>
    );
  }
  return (
    <div className={`group/gap relative flex items-center justify-center ${last ? 'h-9' : 'h-5'}`}>
      <span aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-border" />
      <button
        type="button"
        onClick={() => onAdd(slot)}
        aria-label={label}
        title={label}
        className={`relative z-[1] rounded-full border border-border bg-surface-1 text-text-muted hover:text-brand-500 hover:border-brand-500 flex items-center justify-center cursor-pointer transition-opacity ${
          last ? 'h-7 px-3 gap-1 text-[11px] font-semibold opacity-100' : 'w-5 h-5 opacity-0 group-hover/gap:opacity-100 focus:opacity-100'
        }`}
      >
        <Plus size={last ? 12 : 11} aria-hidden />
        {last && <span>Add a step</span>}
      </button>
    </div>
  );
}

export function StepList(props: StepListProps) {
  const { steps, parentId, branch, selectedId, results, running, drag } = props;
  const where = parentId ? 'here' : 'at the end';
  return (
    <ol className="list-none p-0 m-0" aria-label={parentId ? (branch === 'elseChildren' ? 'Otherwise' : 'Steps inside') : 'Steps'}>
      {steps.map((step, index) => (
        <li key={step.id}>
          <Gap slot={{ parentId, branch, index }} label="Add a step here" drag={drag} onAdd={props.onAdd} onDrop={props.onDrop} />
          <StepCard {...props} step={step} index={index} result={results.get(step.id)} isRunning={running.has(step.id)} selected={selectedId === step.id} />
        </li>
      ))}
      <li>
        <Gap slot={{ parentId, branch, index: steps.length }} label={`Add a step ${where}`} drag={drag} onAdd={props.onAdd} onDrop={props.onDrop} last />
      </li>
    </ol>
  );
}

function StepCard(
  props: StepListProps & { step: Step; index: number; result?: StepResult; isRunning: boolean; selected: boolean }
) {
  const { step, names, result, isRunning, selected } = props;
  const def = stepDef(step.kind);
  const summary = def ? def.summary(step.params, names) : `Unknown step “${step.kind}”`;
  const title = def?.title ?? step.kind;
  return (
    <div>
      <div className="relative group">
      <div
        role="button"
        tabIndex={0}
        data-step-id={step.id}
        aria-pressed={selected}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete Control+D"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_MIME, step.id);
          e.dataTransfer.effectAllowed = 'move';
          props.onDragStart({ type: 'move', id: step.id });
        }}
        onDragEnd={props.onDragEnd}
        onClick={() => props.onSelect(step.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            props.onSelect(step.id);
            return;
          }
          props.onKey(step.id, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onMenu(step.id, e.clientX, e.clientY);
        }}
        className={`flex items-center gap-2.5 pl-1.5 pr-9 py-2 rounded-xl border bg-surface-3 cursor-pointer transition-colors ${
          selected ? 'border-brand-500 ring-1 ring-brand-500/40' : 'border-border hover:border-border-hover'
        } ${step.enabled ? '' : 'opacity-55'}`}
      >
        <GripVertical size={14} className="text-text-muted shrink-0 cursor-grab opacity-50 group-hover:opacity-100" aria-hidden />
        <StepIcon name={def?.icon ?? 'Puzzle'} group={def?.group ?? 'Advanced'} kind={step.kind} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">{title}</span>
            {!step.enabled && <span className="text-[10px] font-semibold text-text-muted">· off</span>}
            {step.onError === 'continue' && <span className="text-[10px] text-text-muted">· goes on if it fails</span>}
          </div>
          <div className="text-xs text-text-primary leading-snug break-words">{summary}</div>
          {result?.message && result.status !== 'ok' && (
            <div className={`text-[11px] mt-0.5 break-words ${result.status === 'failed' ? 'text-accent-red' : 'text-text-muted'}`}>{result.message}</div>
          )}
        </div>
        <StatusBadge result={result} running={isRunning} />
      </div>
      {/* Beside the card, not in it: the menu is also on Shift+F10. */}
      <button
        type="button"
        aria-label={`More for ${title}`}
        title="More"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          props.onMenu(step.id, r.left, r.bottom + 4);
        }}
        className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100"
      >
        <MoreHorizontal size={14} />
      </button>
      </div>

      {def?.container && (
        <div className="ml-5 pl-4 border-l-2 border-dashed border-border mt-1">
          {def.container === 'if' && <div className="text-[10px] font-bold uppercase tracking-wider text-accent-green pt-1">Then</div>}
          <StepList {...props} steps={step.children ?? []} parentId={step.id} branch="children" />
          {def.container === 'if' && (
            <>
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-500 pt-1">Otherwise</div>
              <StepList {...props} steps={step.elseChildren ?? []} parentId={step.id} branch="elseChildren" />
            </>
          )}
        </div>
      )}
    </div>
  );
}
