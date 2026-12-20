import { useId, useMemo, useState } from 'react';
import { ArrowLeft, Blocks, Code2, FolderOpen, X, Sparkles } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useToastStore } from '../../stores/toastStore';
import { resolveConnection } from '../../lib/macroSandbox';
import { makeNames } from '../../lib/workflows/engine';
import { stepDef, type Names } from '../../lib/workflows/catalog';
import { describeTrigger } from '../../lib/workflows/triggers';
import {
  RECIPES,
  RECIPE_CATEGORIES,
  defaultAnswers,
  missingAnswers,
  workflowFromRecipe,
  type Answers,
  type Question,
  type Recipe,
  type RecipeCategory,
} from '../../lib/workflows/recipes';
import type { Step } from '../../lib/workflows/types';
import { Select } from '../ui/Select';
import { FolderPicker } from '../layout/FolderPicker';
import { StepIcon, inputCls } from './fields';
import { createWorkflow, openWorkflow } from './WorkflowsPanel';

/** The steps of a recipe, as sentences (also the ones inside). */
function StepPreview({ steps, names, depth = 0 }: { steps: Step[]; names: Names; depth?: number }) {
  return (
    <ul className="list-none m-0 p-0 space-y-1">
      {steps.map((s) => {
        const def = stepDef(s.kind);
        return (
          <li key={s.id} style={{ paddingLeft: depth * 18 }}>
            <div className="flex items-start gap-2">
              {def && <StepIcon name={def.icon} group={def.group} size={12} kind={def.kind} />}
              <span className="text-[11px] text-text-primary leading-snug pt-1.5">{def ? def.summary(s.params, names) : s.kind}</span>
            </div>
            {!!s.children?.length && <StepPreview steps={s.children} names={names} depth={depth + 1} />}
            {!!s.elseChildren?.length && (
              <>
                <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted pt-1" style={{ paddingLeft: (depth + 1) * 18 }}>
                  Otherwise
                </div>
                <StepPreview steps={s.elseChildren} names={names} depth={depth + 1} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function QuestionField({ q, answers, setAnswer, recipe }: { q: Question; answers: Answers; setAnswer: (k: string, v: string) => void; recipe: Recipe }) {
  const id = useId();
  const profiles = useConnectionStore((s) => s.profiles);
  const [picker, setPicker] = useState<{ connectionId: string | null } | null>(null);
  const value = answers[q.key] ?? '';
  const optional = 'optional' in q && q.optional;
  const label = (
    <label htmlFor={id} className="block text-[11px] font-semibold text-text-secondary">
      {q.label}
    </label>
  );
  const help = 'help' in q && q.help ? <p className="text-[11px] text-text-muted leading-snug">{q.help}</p> : null;
  const browse = async (serverKey?: string) => {
    try {
      if (!serverKey) {
        setPicker({ connectionId: null });
        return;
      }
      const server = answers[serverKey];
      if (!server) {
        useToastStore.getState().addToast('Choose the server first.', 'warning');
        return;
      }
      setPicker({ connectionId: await resolveConnection(server) });
    } catch (err) {
      useToastStore.getState().addToast(`Could not open the connection: ${err instanceof Error ? err.message : err}`, 'error');
    }
  };
  const browseButton = (serverKey?: string) => (
    <button
      type="button"
      onClick={() => void browse(serverKey)}
      aria-label={`${q.label}: choose a folder`}
      title="Choose a folder"
      className="shrink-0 w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary flex items-center justify-center cursor-pointer"
    >
      <FolderOpen size={14} />
    </button>
  );

  let control: React.ReactNode;
  switch (q.type) {
    case 'server': {
      const ssh = (p: { protocol: string }) => ['sftp', 'ssh', 'scp'].includes(String(p.protocol).toLowerCase());
      control = (
        <Select
          value={value}
          onChange={(v) => setAnswer(q.key, v)}
          options={[
            ...(optional ? [{ value: '', label: 'None' }] : []),
            ...profiles.filter((p) => !q.sshOnly || ssh(p)).map((p) => ({ value: p.id, label: p.name, description: `${String(p.protocol).toUpperCase()} · ${p.host}` })),
          ]}
          placeholder={profiles.length ? 'Choose a saved connection' : 'No saved connections yet'}
          size="sm"
          aria-label={q.label}
        />
      );
      break;
    }
    case 'path':
    case 'local-folder': {
      const serverKey = q.type === 'path' ? q.server : undefined;
      const disabled = q.type === 'path' && !!serverKey && !answers[serverKey] && !!recipe.questions.find((x) => x.key === serverKey && 'optional' in x && x.optional);
      control = (
        <div className="flex gap-1.5">
          <input id={id} value={value} disabled={disabled} onChange={(e) => setAnswer(q.key, e.target.value)} placeholder={q.placeholder} className={`${inputCls} font-mono disabled:opacity-50`} spellCheck={false} />
          {!disabled && browseButton(serverKey)}
        </div>
      );
      break;
    }
    case 'number':
      control = (
        <div className="flex items-center gap-2">
          <input id={id} type="number" min={1} value={value} onChange={(e) => setAnswer(q.key, e.target.value)} className={`${inputCls} w-24`} />
          {q.unit && <span className="text-xs text-text-secondary">{q.unit}</span>}
        </div>
      );
      break;
    case 'time':
      control = <input id={id} type="time" value={value} onChange={(e) => setAnswer(q.key, e.target.value)} className={`${inputCls} w-32`} />;
      break;
    case 'secret':
      control = <input id={id} type="password" value={value} autoComplete="new-password" onChange={(e) => setAnswer(q.key, e.target.value)} className={inputCls} />;
      break;
    case 'webhook':
      control = (
        <input id={id} type="url" value={value} onChange={(e) => setAnswer(q.key, e.target.value)} placeholder="https://hooks.slack.com/services/…" className={inputCls} spellCheck={false} />
      );
      break;
    default:
      control = q.multiline ? (
        <textarea id={id} value={value} rows={2} onChange={(e) => setAnswer(q.key, e.target.value)} placeholder={q.placeholder} className={`${inputCls} h-auto py-2 font-mono`} spellCheck={false} />
      ) : (
        <input id={id} value={value} onChange={(e) => setAnswer(q.key, e.target.value)} placeholder={q.placeholder} className={inputCls} spellCheck={false} />
      );
  }
  return (
    <div className="space-y-1.5">
      {label}
      {control}
      {help}
      {picker && (
        <FolderPicker
          connectionId={picker.connectionId}
          initialPath={value}
          title={q.label}
          onPick={(path) => {
            setAnswer(q.key, path);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}

function RecipeForm({ recipe, onBack, onDone }: { recipe: Recipe; onBack: () => void; onDone: () => void }) {
  const [answers, setAnswers] = useState<Answers>(() => defaultAnswers(recipe));
  const [name, setName] = useState(recipe.title);
  const [tried, setTried] = useState(false);
  const workflows = useWorkflowStore((s) => s.workflows);
  const names = useMemo(() => makeNames((id) => workflows.find((w) => w.id === id)), [workflows]);
  const missing = missingAnswers(recipe, answers);
  const preview = useMemo(() => workflowFromRecipe(recipe, answers), [recipe, answers]);

  const create = () => {
    setTried(true);
    if (missing.length) return;
    const wf = workflowFromRecipe(recipe, answers, name.trim() || recipe.title);
    useWorkflowStore.getState().save(wf);
    openWorkflow(wf);
    useToastStore.getState().addToast(`Made “${wf.name}”. Try a test run first: it shows what it would do without changing anything.`, 'success', 7000);
    onDone();
  };

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="flex items-start gap-3 px-5 pt-4 pb-3 border-b border-border">
        <button type="button" onClick={onBack} aria-label="Back to all workflows" className="w-7 h-7 mt-0.5 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
          <ArrowLeft size={15} />
        </button>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-text-primary">{recipe.title}</h3>
          <p className="text-[11px] text-text-secondary mt-0.5">{recipe.summary}</p>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto grid md:grid-cols-[1fr_260px] gap-0">
        <div className="p-5 space-y-4">
          {recipe.questions.map((q) => (
            <QuestionField key={q.key} q={q} answers={answers} setAnswer={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))} recipe={recipe} />
          ))}
          <div className="space-y-1.5 pt-3 border-t border-border">
            <label htmlFor="recipe-name" className="block text-[11px] font-semibold text-text-secondary">
              Name of the workflow
            </label>
            <input id="recipe-name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
          </div>
        </div>
        <aside aria-label="What it will do" className="p-5 bg-surface-2/50 border-l border-border space-y-3">
          <h4 className="text-[10px] font-bold uppercase tracking-wider text-text-muted">What it will do</h4>
          <p className="text-[11px] font-semibold text-text-primary">When: {describeTrigger(preview.trigger, names)}</p>
          <StepPreview steps={preview.steps} names={names} />
          {preview.description && <p className="text-[11px] text-text-muted leading-snug pt-2 border-t border-border">{preview.description}</p>}
          <p className="text-[11px] text-text-muted leading-snug">You can change every step afterwards.</p>
        </aside>
      </div>
      <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-border">
        <p className="text-[11px] text-accent-red min-h-[1em]" role="alert">
          {tried && missing.length ? `Still to fill in: ${missing.map((q) => q.label.toLowerCase()).join(', ')}` : ''}
        </p>
        <button type="button" onClick={create} className="h-9 px-4 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-xs font-bold border-none cursor-pointer shrink-0">
          Make this workflow
        </button>
      </div>
    </div>
  );
}

/** "New workflow": ready-made recipes, or start from blocks or code. */
export function NewWorkflowDialog({ onClose, recipeId }: { onClose: () => void; recipeId?: string }) {
  const [recipe, setRecipe] = useState<Recipe | null>(() => RECIPES.find((r) => r.id === recipeId) ?? null);
  const [category, setCategory] = useState<RecipeCategory | 'All'>('All');
  const shown = RECIPES.filter((r) => category === 'All' || r.category === category);
  const start = (mode: 'blocks' | 'code') => {
    createWorkflow(mode);
    onClose();
  };
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="new-wf-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55" onClick={onClose} />
      <div className="relative w-full max-w-3xl h-[min(680px,calc(100vh-2rem-var(--titlebar-h,0px)))] flex flex-col rounded-2xl border border-border bg-surface-1 shadow-2xl text-left animate-scale-in">
        <div className="flex items-center justify-between px-5 pt-5 pb-1 shrink-0">
          <h2 id="new-wf-title" className="text-sm font-bold text-text-primary">
            New workflow
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>
        {recipe ? (
          <RecipeForm recipe={recipe} onBack={() => setRecipe(null)} onDone={onClose} />
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5">
            <p className="text-[11px] text-text-secondary">A workflow does things for you: when you click Run, on a schedule, or when something happens.</p>

            <div className="grid sm:grid-cols-2 gap-2 mt-4">
              {(
                [
                  ['blocks', Blocks, 'Start from scratch', 'Pick what starts it, then add steps. No code needed.'],
                  ['code', Code2, 'Write code', 'JavaScript with fp, for anything blocks can’t do.'],
                ] as const
              ).map(([mode, Icon, title, text]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => start(mode)}
                  className="flex items-start gap-3 text-left p-3 rounded-xl border border-border bg-surface-3 hover:border-brand-500 hover:bg-brand-500/5 cursor-pointer"
                >
                  <span className="w-8 h-8 rounded-lg bg-brand-500/15 text-brand-500 flex items-center justify-center shrink-0" aria-hidden>
                    <Icon size={16} />
                  </span>
                  <span>
                    <span className="block text-xs font-bold text-text-primary">{title}</span>
                    <span className="block text-[11px] text-text-secondary leading-snug mt-0.5">{text}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 mt-6 mb-2">
              <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-text-muted">
                <Sparkles size={12} aria-hidden /> Ready-made
              </h3>
              <div role="group" aria-label="Show" className="flex gap-1">
                {(['All', ...RECIPE_CATEGORIES] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={category === c}
                    onClick={() => setCategory(c)}
                    className={`h-7 px-2.5 rounded-md text-[11px] border cursor-pointer ${
                      category === c ? 'bg-brand-500/15 border-brand-500 text-text-primary font-semibold' : 'bg-transparent border-border text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {shown.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setRecipe(r)}
                  className="flex items-start gap-3 text-left p-3 rounded-xl border border-border bg-surface-3 hover:border-brand-500 cursor-pointer"
                >
                  <StepIcon name={r.icon} group={r.category === 'Alerts' ? 'Messages' : r.category === 'Websites' ? 'Server' : r.category === 'Backups' ? 'Find' : 'Files'} />
                  <span className="min-w-0">
                    <span className="block text-xs font-bold text-text-primary">{r.title}</span>
                    <span className="block text-[11px] text-text-secondary leading-snug mt-0.5">{r.summary}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Open the gallery, optionally at a recipe. */
export function openNewWorkflow(recipeId?: string) {
  window.dispatchEvent(new CustomEvent('open-new-workflow', { detail: recipeId ? { recipe: recipeId } : undefined }));
}
