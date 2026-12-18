import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Play,
  FlaskConical,
  Square,
  MoreHorizontal,
  LayoutGrid,
  Hand,
  CalendarClock, FolderInput,
  Zap,
  Settings2,
  ChevronDown,
  ChevronUp,
  Code2,
  Undo2,
  Redo2,
  BookOpen,
} from 'lucide-react';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { makeNames } from '../../lib/workflows/engine';
import { newStep, stepDef } from '../../lib/workflows/catalog';
import { describeTrigger } from '../../lib/workflows/triggers';
import { workflowToCode } from '../../lib/workflows/codegen';
import { duplicateStep, findStep, insertStep, moveStepBy, moveStepTo, newStepId, removeStep, updateStep, type Slot } from '../../lib/workflows/tree';
import type { Step, StepResult, Workflow } from '../../lib/workflows/types';
import { Switch } from '../layout/settings/PreferencesCards';
import { ContextMenu, type MenuItem } from '../layout/sidebar/ContextMenu';
import { StepList, type DragItem } from './StepList';
import { StepLibraryPanel, AddStepDialog } from './StepLibrary';
import { Inspector, type Selection } from './Inspector';
import { RunPanel } from './RunPanel';
import { ScriptEditor } from './ScriptEditor';
import { isTypingTarget } from '../../lib/shortcuts';

const LIBRARY_KEY = 'filepilot-wf-library';

/** Ask the workflow's questions before a run by hand; null if cancelled. */
async function askInputs(wf: Workflow): Promise<Record<string, string> | null> {
  const answers: Record<string, string> = {};
  for (const input of wf.inputs ?? []) {
    const answer = await useModalStore.getState().prompt(wf.name, input.label || input.key, input.default ?? '');
    if (answer === null) return null;
    answers[input.key] = answer;
  }
  return answers;
}

/** Run a workflow by hand (asks its questions first). */
export async function runByHand(id: string, testRun = false) {
  const store = useWorkflowStore.getState();
  const wf = store.workflows.find((w) => w.id === id);
  if (!wf) return;
  const inputs = await askInputs(wf);
  if (inputs === null) return;
  try {
    await store.run(id, { testRun, inputs, interactive: true, triggerLabel: testRun ? 'Test run by hand' : 'By hand' });
  } catch (err) {
    useToastStore.getState().addToast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/**
 * Run a workflow on files chosen in a file list ("Offer it when right-
 * clicking files"): once per file, with {file}, {path}, {server} and the
 * trigger's server set to where the file is.
 */
export async function runOnFiles(id: string, files: { name: string; path: string }[], connectionId: string | null) {
  const store = useWorkflowStore.getState();
  const wf = store.workflows.find((w) => w.id === id);
  if (!wf) return;
  const inputs = await askInputs(wf);
  if (inputs === null) return;
  const cs = useConnectionStore.getState();
  const session = connectionId ? cs.sessions[connectionId] : undefined;
  const server = session ? (cs.profiles.find((p) => p.id === session.profileId)?.name ?? session.info.host) : 'This computer';
  let problems = 0;
  for (const f of files) {
    try {
      const run = await store.run(id, {
        inputs,
        interactive: true,
        triggerLabel: `On ${f.name}`,
        event: { type: 'manual', file: f.name, path: f.path, server, connectionId: connectionId ?? 'local', profileId: session?.profileId ?? null },
      });
      if (run.status !== 'success') problems++;
    } catch (err) {
      problems++;
      useToastStore.getState().addToast(err instanceof Error ? err.message : String(err), 'error');
      break;
    }
  }
  useToastStore
    .getState()
    .addToast(
      problems ? `“${wf.name}”: ${problems} of ${files.length} run(s) had problems (see its history).` : `“${wf.name}” finished for ${files.length} item(s).`,
      problems ? 'warning' : 'success'
    );
}

export function WorkflowEditorTabPane({ tab }: { tab: { id: string; workflowId?: string } }) {
  const wf = useWorkflowStore((s) => s.workflows.find((w) => w.id === tab.workflowId));
  const workflows = useWorkflowStore((s) => s.workflows);
  const live = useWorkflowStore((s) => (tab.workflowId ? s.live[tab.workflowId] : undefined));
  const runs = useWorkflowStore((s) => (tab.workflowId ? s.runs[tab.workflowId] : undefined)) ?? [];
  const [selection, setSelection] = useState<Selection>('settings');
  const [libraryOpen, setLibraryOpen] = useState(() => localStorage.getItem(LIBRARY_KEY) !== 'false');
  const [addAt, setAddAt] = useState<Slot | null>(null);
  const [drag, setDrag] = useState<DragItem | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [runsOpen, setRunsOpen] = useState(true);
  const [codeView, setCodeView] = useState(false);
  const undo = useRef<Workflow[]>([]);
  const redo = useRef<Workflow[]>([]);
  const lastPush = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const names = useMemo(() => makeNames((id) => workflows.find((w) => w.id === id)), [workflows]);

  // Every change is saved at once; Ctrl+Z undoes it.
  const commit = useCallback(
    (next: Workflow) => {
      if (!wf) return;
      const now = Date.now();
      if (now - lastPush.current > 700) {
        undo.current = [...undo.current.slice(-50), wf];
        redo.current = [];
      }
      lastPush.current = now;
      useWorkflowStore.getState().save(next);
      if (next.name !== wf.name) {
        useFileSystemStore.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, title: next.name } : t)) }));
      }
    },
    [wf, tab.id]
  );
  const setSteps = (steps: Step[]) => wf && commit({ ...wf, steps });

  const doUndo = () => {
    const prev = undo.current.pop();
    if (!prev || !wf) return;
    redo.current.push(wf);
    lastPush.current = 0;
    useWorkflowStore.getState().save(prev);
  };
  const doRedo = () => {
    const next = redo.current.pop();
    if (!next || !wf) return;
    undo.current.push(wf);
    lastPush.current = 0;
    useWorkflowStore.getState().save(next);
  };

  // Show the step a keyboard action moved or added.
  const focusStep = (id: string) =>
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-step-id="${CSS.escape(id)}"]`)?.focus());

  const addStep = (kind: string, slot: Slot | null) => {
    if (!wf) return;
    const step = newStep(kind, newStepId());
    const at = slot ?? { parentId: null, branch: 'children' as const, index: wf.steps.length };
    // Inside a "For each", a step starts out working on the file it found.
    const parent = at.parentId ? findStep(wf.steps, at.parentId) : null;
    const inLoop = !!parent && [parent.step, ...parent.ancestors].some((s) => s.kind === 'for-each');
    const firstPlace = stepDef(kind)?.fields.find((f) => f.type === 'location');
    if (inLoop && firstPlace) step.params[firstPlace.key] = { connection: 'item', path: '{item.path}' };
    setSteps(insertStep(wf.steps, at, step));
    setSelection(step.id);
    setAddAt(null);
    focusStep(step.id);
  };

  const removeAndSelect = (id: string) => {
    if (!wf) return;
    const found = findStep(wf.steps, id);
    const next = removeStep(wf.steps, id);
    setSteps(next);
    const neighbour = found ? found.list[found.index + 1] ?? found.list[found.index - 1] ?? found.parent : null;
    setSelection(neighbour?.id ?? 'settings');
    if (neighbour) focusStep(neighbour.id);
  };

  const duplicate = (id: string) => {
    if (!wf) return;
    const { steps, copy } = duplicateStep(wf.steps, id, newStepId);
    setSteps(steps);
    if (copy) {
      setSelection(copy.id);
      focusStep(copy.id);
    }
  };

  const onStepKey = (id: string, e: KeyboardEvent) => {
    if (!wf) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      setSteps(moveStepBy(wf.steps, id, e.key === 'ArrowUp' ? -1 : 1));
      focusStep(id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeAndSelect(id);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicate(id);
    } else if (!e.altKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Move between steps.
      e.preventDefault();
      const cards = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? []);
      const i = cards.findIndex((c) => c.dataset.stepId === id);
      cards[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  };

  const stepMenu = (id: string, x: number, y: number) => {
    if (!wf) return;
    const step = findStep(wf.steps, id)?.step;
    if (!step) return;
    setSelection(id);
    setMenu({
      x,
      y,
      items: [
        { kind: 'item', label: 'Duplicate', hint: 'Ctrl+D', onSelect: () => duplicate(id) },
        { kind: 'item', label: 'Move up', hint: 'Alt+↑', onSelect: () => setSteps(moveStepBy(wf.steps, id, -1)) },
        { kind: 'item', label: 'Move down', hint: 'Alt+↓', onSelect: () => setSteps(moveStepBy(wf.steps, id, 1)) },
        { kind: 'item', label: step.enabled ? 'Turn off' : 'Turn on', onSelect: () => setSteps(updateStep(wf.steps, id, (s) => ({ ...s, enabled: !s.enabled }))) },
        { kind: 'separator' },
        { kind: 'item', label: 'Remove', danger: true, hint: 'Delete', onSelect: () => removeAndSelect(id) },
      ],
    });
  };

  const onDrop = (slot: Slot) => {
    if (!wf || !drag) return;
    if (drag.type === 'new') addStep(drag.kind, slot);
    else {
      setSteps(moveStepTo(wf.steps, drag.id, slot));
      setSelection(drag.id);
    }
    setDrag(null);
  };

  // Results to show on the steps: the run going on, else the last one.
  const shownRun = live ?? runs[0];
  const results = useMemo(() => {
    const map = new Map<string, StepResult>();
    const add = (list: StepResult[]) =>
      list.forEach((r) => {
        map.set(r.stepId, r);
        add(r.children ?? []);
      });
    add(shownRun?.steps ?? []);
    return map;
  }, [shownRun]);
  const running = useMemo(() => new Set<string>(), []);

  useEffect(() => {
    localStorage.setItem(LIBRARY_KEY, String(libraryOpen));
  }, [libraryOpen]);

  if (!wf) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-text-muted">
        This workflow was deleted.
      </div>
    );
  }

  const isRunning = !!live;
  const TriggerIcon =
    wf.trigger.type === 'schedule' ? CalendarClock : wf.trigger.type === 'event' ? Zap : wf.trigger.type === 'folder' ? FolderInput : Hand;

  const moreMenu = (x: number, y: number) =>
    setMenu({
      x,
      y,
      items: [
        ...(wf.mode === 'blocks'
          ? [{ kind: 'item' as const, label: codeView ? 'Show the blocks' : 'Show as code', onSelect: () => setCodeView(!codeView) }]
          : []),
        {
          kind: 'item',
          label: 'Duplicate workflow',
          onSelect: () => {
            const copy = useWorkflowStore.getState().duplicate(wf.id);
            if (copy) useFileSystemStore.getState().addWorkflowTab(copy.id, copy.name);
          },
        },
        { kind: 'item', label: 'Open the guide', onSelect: () => useFileSystemStore.getState().addMacroDocsTab() },
        { kind: 'separator' },
        {
          kind: 'item',
          label: 'Delete workflow',
          danger: true,
          onSelect: async () => {
            if (!(await useModalStore.getState().confirm('Delete workflow', `Delete “${wf.name}” and its run history?`, { danger: true, confirmLabel: 'Delete' }))) return;
            useWorkflowStore.getState().remove(wf.id);
            useFileSystemStore.getState().closeTab(tab.id);
          },
        },
      ],
    });

  return (
    <div
      ref={rootRef}
      className="flex-1 min-h-0 flex flex-col bg-surface-0 text-left"
      onKeyDown={(e) => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && e.key === 'Enter') {
          e.preventDefault();
          void runByHand(wf.id, e.shiftKey);
        } else if (ctrl && !isTypingTarget(e.target) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) doRedo();
          else doUndo();
        } else if (ctrl && !isTypingTarget(e.target) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          doRedo();
        }
      }}
    >
      <h2 className="sr-only">Workflow: {wf.name}</h2>
      {/* Header */}
      <div className="flex items-center gap-2 px-3 h-12 border-b border-border bg-surface-1 shrink-0">
        <button
          type="button"
          onClick={() => setLibraryOpen(!libraryOpen)}
          aria-pressed={libraryOpen}
          title={libraryOpen ? 'Hide blocks' : 'Show blocks'}
          aria-label="Blocks"
          disabled={wf.mode === 'code'}
          className={`w-8 h-8 rounded-lg flex items-center justify-center border cursor-pointer disabled:opacity-30 disabled:cursor-default ${
            libraryOpen && wf.mode === 'blocks' ? 'border-brand-500/40 bg-brand-500/10 text-brand-500' : 'border-border bg-surface-1 text-text-secondary hover:text-text-primary'
          }`}
        >
          <LayoutGrid size={15} />
        </button>
        <input
          value={wf.name}
          onChange={(e) => commit({ ...wf, name: e.target.value })}
          aria-label="Workflow name"
          className="min-w-0 flex-1 max-w-md h-8 px-2 rounded-lg bg-transparent border border-transparent hover:border-border focus:border-brand-500 focus:bg-surface-1 text-sm font-semibold text-text-primary focus:outline-none"
        />
        <div className="flex items-center gap-1 ml-auto">
          <button type="button" onClick={doUndo} title="Undo (Ctrl+Z)" aria-label="Undo" className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <Undo2 size={14} />
          </button>
          <button type="button" onClick={doRedo} title="Redo (Ctrl+Y)" aria-label="Redo" className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <Redo2 size={14} />
          </button>
          <label className="flex items-center gap-2 px-2 text-[11px] text-text-secondary" title={wf.trigger.type === 'manual' ? 'Off: hidden from menus and shortcuts' : 'Off: its trigger does not start it'}>
            <span>{wf.enabled ? 'On' : 'Off'}</span>
            <Switch checked={wf.enabled} onChange={(enabled) => commit({ ...wf, enabled })} label="Workflow on" />
          </label>
          {isRunning ? (
            <button
              type="button"
              onClick={() => useWorkflowStore.getState().stop(wf.id)}
              className="h-8 px-3 rounded-lg bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 border-none cursor-pointer hover:opacity-90"
            >
              <Square size={12} aria-hidden /> Stop
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void runByHand(wf.id, true)}
                title="Shows what would happen, without changing anything (Ctrl+Shift+Enter)"
                className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FlaskConical size={13} aria-hidden /> Test run
              </button>
              <button
                type="button"
                onClick={() => void runByHand(wf.id)}
                title="Run now (Ctrl+Enter)"
                className="h-8 px-3.5 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-xs font-bold flex items-center gap-1.5 border-none cursor-pointer whitespace-nowrap"
              >
                <Play size={13} aria-hidden /> Run
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="More"
            title="More"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              moreMenu(r.right - 200, r.bottom + 4);
            }}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <MoreHorizontal size={16} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 flex">
        {libraryOpen && wf.mode === 'blocks' && !codeView && (
          <StepLibraryPanel
            onPick={(kind) => addStep(kind, null)}
            onDragStart={setDrag}
            onDragEnd={() => setDrag(null)}
            onClose={() => setLibraryOpen(false)}
          />
        )}

        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          {wf.mode === 'code' || codeView ? (
            <div className="flex-1 min-h-0 flex flex-col">
              {codeView && (
                <div className="px-4 py-2 border-b border-border bg-surface-1 text-[11px] text-text-secondary flex items-center gap-2">
                  <Code2 size={13} aria-hidden /> This is what the blocks do, written with <code>fp</code>. It is read-only.
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date().toISOString();
                      const copy: Workflow = {
                        ...wf,
                        id: `wf-${Date.now().toString(36)}`,
                        name: `${wf.name} (code)`,
                        mode: 'code',
                        code: workflowToCode(wf, names.connection),
                        steps: [],
                        enabled: false,
                        migratedFrom: undefined,
                        createdAt: now,
                        updatedAt: now,
                      };
                      useWorkflowStore.getState().save(copy);
                      useFileSystemStore.getState().addWorkflowTab(copy.id, copy.name);
                    }}
                    className="ml-auto h-7 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
                  >
                    Make a code workflow from it
                  </button>
                </div>
              )}
              <div className="flex-1 min-h-0">
                <ScriptEditor
                  value={codeView ? workflowToCode(wf, names.connection) : (wf.code ?? '')}
                  onChange={codeView ? undefined : (code) => commit({ ...wf, code })}
                  readOnly={codeView}
                  ariaLabel={`Code of ${wf.name}`}
                />
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <div className="max-w-2xl mx-auto px-6 py-6">
                {/* When */}
                <button
                  type="button"
                  onClick={() => setSelection('trigger')}
                  aria-pressed={selection === 'trigger'}
                  className={`w-full flex items-center gap-3 text-left px-3 py-3 rounded-xl border cursor-pointer ${
                    selection === 'trigger' ? 'border-brand-500 ring-1 ring-brand-500/40 bg-brand-500/5' : 'border-border bg-surface-3 hover:border-border-hover'
                  }`}
                >
                  <span className="w-8 h-8 rounded-lg bg-brand-500/15 text-brand-500 flex items-center justify-center shrink-0" aria-hidden>
                    <TriggerIcon size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted">When</span>
                    <span className="block text-xs font-semibold text-text-primary">{describeTrigger(wf.trigger, names)}</span>
                  </span>
                  <Settings2 size={14} className="text-text-muted shrink-0" aria-hidden />
                </button>

                <div className="flex justify-center" aria-hidden>
                  <span className="w-px h-4 bg-border" />
                </div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted text-center pb-1">Do</div>

                {wf.steps.length === 0 && !drag && (
                  <p className="text-center text-xs text-text-muted py-3">
                    Add the first step with the button below, or drag a block here from the left.
                  </p>
                )}
                <StepList
                  steps={wf.steps}
                  parentId={null}
                  branch="children"
                  names={names}
                  selectedId={selection}
                  results={results}
                  running={running}
                  drag={drag}
                  onSelect={setSelection}
                  onAdd={setAddAt}
                  onDrop={onDrop}
                  onDragStart={setDrag}
                  onDragEnd={() => setDrag(null)}
                  onKey={onStepKey}
                  onMenu={stepMenu}
                />
                <p className="text-[11px] text-text-muted text-center pt-4">
                  Changes are saved as you make them · Alt+↑/↓ moves a step · Delete removes it · Ctrl+Z undoes
                </p>
              </div>
            </div>
          )}

          {/* Runs */}
          <div className={`border-t border-border shrink-0 ${runsOpen ? 'h-56' : 'h-9'} flex flex-col`}>
            {runsOpen ? (
              <div className="relative h-full">
                <RunPanel live={live} runs={runs} onClearHistory={() => useWorkflowStore.getState().clearRuns(wf.id)} />
                <button
                  type="button"
                  onClick={() => setRunsOpen(false)}
                  aria-label="Hide runs"
                  title="Hide runs"
                  className="absolute right-2 top-2 w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
                >
                  <ChevronDown size={14} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setRunsOpen(true)}
                className="h-full w-full flex items-center gap-2 px-4 text-[11px] text-text-secondary bg-surface-1 border-none cursor-pointer hover:text-text-primary"
              >
                <ChevronUp size={13} aria-hidden /> Runs{shownRun ? ` · ${shownRun.message}` : ''}
              </button>
            )}
          </div>
        </div>

        {/* Settings of the selection */}
        {wf.mode === 'blocks' && !codeView ? (
          <aside aria-label="Settings" className="w-80 shrink-0 border-l border-border bg-surface-1 min-h-0">
            <Inspector
              workflow={wf}
              selection={selection}
              workflows={workflows}
              onChange={commit}
              onChangeStep={(id, change) => setSteps(updateStep(wf.steps, id, change))}
              onDuplicate={duplicate}
              onDelete={removeAndSelect}
            />
          </aside>
        ) : wf.mode === 'code' ? (
          <aside aria-label="Settings" className="w-80 shrink-0 border-l border-border bg-surface-1 min-h-0 flex flex-col">
            <div className="flex border-b border-border shrink-0" role="tablist" aria-label="Settings">
              {(['trigger', 'settings'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selection === id}
                  onClick={() => setSelection(id)}
                  className={`flex-1 h-9 text-[11px] font-semibold border-none cursor-pointer ${selection === id ? 'bg-surface-2 text-text-primary' : 'bg-transparent text-text-muted'}`}
                >
                  {id === 'trigger' ? 'When' : 'Settings'}
                </button>
              ))}
            </div>
            <div className="flex-1 min-h-0">
              <Inspector
                workflow={wf}
                selection={selection === 'trigger' ? 'trigger' : 'settings'}
                workflows={workflows}
                onChange={commit}
                onChangeStep={() => {}}
                onDuplicate={() => {}}
                onDelete={() => {}}
              />
            </div>
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                useFileSystemStore.getState().addMacroDocsTab();
              }}
              className="shrink-0 flex items-center gap-1.5 px-4 py-2.5 border-t border-border text-[11px] text-brand-500 hover:underline"
            >
              <BookOpen size={12} aria-hidden /> What fp can do (guide)
            </a>
          </aside>
        ) : null}
      </div>

      {addAt && <AddStepDialog onPick={(kind) => addStep(kind, addAt)} onClose={() => setAddAt(null)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {/* Unknown steps (a removed plugin) stay, but say so. */}
      {wf.steps.some((s) => !stepDef(s.kind)) && (
        <div className="sr-only" role="status">
          This workflow has a step from a plugin that is not installed.
        </div>
      )}
    </div>
  );
}
