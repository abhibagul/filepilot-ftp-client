import { Copy, Trash2, Plus, X, ShieldAlert } from 'lucide-react';
import { stepDef } from '../../lib/workflows/catalog';
import { findStep } from '../../lib/workflows/tree';
import type { Step, Workflow, WorkflowInput } from '../../lib/workflows/types';
import { Select } from '../ui/Select';
import { StepField, StepIcon, FieldLabel, inputCls, triggerHasConnection, type TokenContext, type PlaceContext } from './fields';
import { TriggerEditor, ToggleRow } from './TriggerEditor';
import { ScriptEditor } from './ScriptEditor';

export type Selection = 'trigger' | 'settings' | string;

export function Inspector({
  workflow,
  selection,
  workflows,
  onChange,
  onChangeStep,
  onDuplicate,
  onDelete,
}: {
  workflow: Workflow;
  selection: Selection;
  workflows: Workflow[];
  onChange: (wf: Workflow) => void;
  onChangeStep: (id: string, change: (s: Step) => Step) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (selection === 'trigger') {
    return (
      <Panel title="When" description="What starts this workflow.">
        <TriggerEditor trigger={workflow.trigger} onChange={(trigger) => onChange({ ...workflow, trigger })} />
      </Panel>
    );
  }
  if (selection === 'settings') return <WorkflowSettings workflow={workflow} onChange={onChange} />;

  const found = findStep(workflow.steps, selection);
  if (!found) return <WorkflowSettings workflow={workflow} onChange={onChange} />;
  const step = found.step;
  const def = stepDef(step.kind);
  const inLoop = found.ancestors.some((a) => a.kind === 'for-each');
  // Values steps give later ones ({gitCommit} and the like): those of every step of the workflow.
  const outputs = (() => {
    const out: { key: string; label: string }[] = [];
    const walk = (list: Step[] | undefined) => {
      for (const st of list ?? []) {
        for (const o of stepDef(st.kind)?.outputs ?? []) if (!out.some((x) => x.key === o.key)) out.push(o);
        walk(st.children);
        walk(st.elseChildren);
      }
    };
    walk(workflow.steps);
    return out;
  })();
  const ctx: TokenContext = { trigger: workflow.trigger, inLoop, inputs: workflow.inputs, outputs };
  const place: PlaceContext = { hasTriggerConnection: triggerHasConnection(workflow.trigger), inLoop };
  const setParam = (key: string, value: unknown) => onChangeStep(step.id, (s) => ({ ...s, params: { ...s.params, [key]: value } }));
  const codeField = def?.fields.find((f) => f.type === 'code');

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="px-4 pt-4 pb-3 border-b border-border flex items-start gap-2.5">
        {def && <StepIcon name={def.icon} group={def.group} kind={def.kind} />}
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-text-primary">{def?.title ?? step.kind}</h3>
          <p className="text-[11px] text-text-secondary leading-snug mt-0.5">{def?.description ?? 'A step from a plugin that is not installed.'}</p>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {def?.fields.map((f) => (
          <StepField
            key={f.key}
            field={f}
            value={step.params[f.key]}
            onChange={(v) => setParam(f.key, v)}
            params={step.params}
            place={place}
            ctx={ctx}
            workflows={workflows}
            selfId={workflow.id}
          />
        ))}
        {codeField && (
          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold text-text-secondary">{codeField.label}</span>
            <div className="h-64 rounded-lg overflow-hidden border border-border">
              <ScriptEditor value={String(step.params[codeField.key] ?? '')} onChange={(v) => setParam(codeField.key, v)} ariaLabel="JavaScript of this step" />
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-border space-y-3">
          {!def?.container && (
            <FieldLabel label="If this step fails">
              <Select
                value={step.onError}
                onChange={(onError) => onChangeStep(step.id, (s) => ({ ...s, onError }))}
                options={[
                  { value: 'stop', label: 'Stop the workflow' },
                  { value: 'continue', label: 'Note the problem and go on' },
                ]}
                size="sm"
                aria-label="If this step fails"
              />
            </FieldLabel>
          )}
          <ToggleRow label="Turned on" help="A step that is off is skipped." checked={step.enabled} onChange={(enabled) => onChangeStep(step.id, (s) => ({ ...s, enabled }))} />
          <div className="flex gap-2">
            <button type="button" onClick={() => onDuplicate(step.id)} className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary flex items-center gap-1.5 cursor-pointer">
              <Copy size={12} aria-hidden /> Duplicate
            </button>
            <button type="button" onClick={() => onDelete(step.id)} className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-accent-red/10 hover:border-accent-red/40 text-xs text-accent-red flex items-center gap-1.5 cursor-pointer">
              <Trash2 size={12} aria-hidden /> Remove
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <h3 className="text-sm font-bold text-text-primary">{title}</h3>
        {description && <p className="text-[11px] text-text-secondary mt-0.5">{description}</p>}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">{children}</div>
    </div>
  );
}

function WorkflowSettings({ workflow, onChange }: { workflow: Workflow; onChange: (wf: Workflow) => void }) {
  const inputs = workflow.inputs ?? [];
  const setInputs = (next: WorkflowInput[]) => onChange({ ...workflow, inputs: next.length ? next : undefined });
  const moved = workflow.migratedFrom
    ? { macro: 'a macro', automation: 'an automation', job: 'a scheduled job', 'ssh-macro': 'an SSH macro' }[workflow.migratedFrom.kind]
    : null;
  return (
    <Panel title="Workflow settings" description="Select a step to change it, or “When” to change what starts it.">
      <FieldLabel label="What it does (for you)">
        <textarea
          value={workflow.description ?? ''}
          onChange={(e) => onChange({ ...workflow, description: e.target.value || undefined })}
          rows={3}
          placeholder="Backs up the shop's uploads every night and tells #ops."
          className={`${inputCls} h-auto py-2 resize-y`}
          aria-label="Description"
        />
      </FieldLabel>

      <div className="space-y-2">
        <ToggleRow
          label="Allowed to change production servers"
          help="Servers marked production are protected: this workflow may only copy to, delete on or run commands on them when this is on."
          checked={!!workflow.allowProduction}
          onChange={(allowProduction) => onChange({ ...workflow, allowProduction })}
        />
        {workflow.allowProduction && (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-500">
            <ShieldAlert size={13} className="shrink-0 mt-0.5" aria-hidden /> Try it with a test run first.
          </p>
        )}
      </div>

      <div className="space-y-2 pt-3 border-t border-border">
        <span className="block text-[11px] font-semibold text-text-secondary">Ask when run by hand</span>
        <p className="text-[11px] text-text-muted leading-snug">Questions asked before a run by hand; use the answers in steps as {'{input.name}'}.</p>
        {inputs.map((inp, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              value={inp.label}
              onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              placeholder="Question, e.g. Which folder?"
              aria-label={`Question ${i + 1}`}
              className={`${inputCls} flex-1`}
            />
            <input
              value={inp.key}
              onChange={(e) => setInputs(inputs.map((x, j) => (j === i ? { ...x, key: e.target.value.replace(/[^\w]/g, '') } : x)))}
              placeholder="name"
              aria-label={`Name of answer ${i + 1}`}
              className={`${inputCls} w-24 font-mono`}
            />
            <button
              type="button"
              onClick={() => setInputs(inputs.filter((_, j) => j !== i))}
              aria-label={`Remove question ${i + 1}`}
              className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => setInputs([...inputs, { key: `answer${inputs.length + 1}`, label: '', type: 'text' }])}
          className="h-7 px-2.5 rounded-lg border border-dashed border-border text-[11px] text-text-secondary hover:text-text-primary hover:border-border-hover flex items-center gap-1 bg-transparent cursor-pointer"
        >
          <Plus size={12} aria-hidden /> Add a question
        </button>
      </div>

      {moved && <p className="text-[11px] text-text-muted pt-3 border-t border-border">Made from {moved} when macros, automations and scheduled jobs became workflows.</p>}
    </Panel>
  );
}
