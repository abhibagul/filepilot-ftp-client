import { useMemo, useState } from 'react';
import { Play, Search, Hand, CalendarClock, Zap, BookOpen, Blocks, Code2, X, Square } from 'lucide-react';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useModalStore } from '../../stores/modalStore';
import { makeNames } from '../../lib/workflows/engine';
import { describeTrigger } from '../../lib/workflows/triggers';
import type { Workflow } from '../../lib/workflows/types';
import { ContextMenu, type MenuItem } from '../layout/sidebar/ContextMenu';
import { RunStatusIcon } from './RunPanel';
import { runByHand } from './WorkflowEditorTabPane';
import { formatAgo } from '../../lib/schedule';

export function openWorkflow(wf: Workflow) {
  useFileSystemStore.getState().addWorkflowTab(wf.id, wf.name);
}

/** Make a workflow and open it. */
export function createWorkflow(mode: 'blocks' | 'code', name?: string, extra: Partial<Workflow> = {}): Workflow {
  const now = new Date().toISOString();
  const wf: Workflow = {
    id: `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name ?? (mode === 'code' ? 'New script' : 'New workflow'),
    enabled: true,
    trigger: { type: 'manual' },
    mode,
    steps: [],
    code: mode === 'code' ? "// Use fp to work with files, e.g.\nconst files = await fp.list(null, 'C:/');\nfp.log('Found', files.length, 'items');\n" : undefined,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
  useWorkflowStore.getState().save(wf);
  openWorkflow(wf);
  return wf;
}

export function newWorkflow() {
  window.dispatchEvent(new CustomEvent('open-new-workflow'));
}

/** "New workflow": blocks or code (ready-made recipes come with the gallery). */
export function NewWorkflowDialog({ onClose }: { onClose: () => void }) {
  const choose = (mode: 'blocks' | 'code') => {
    createWorkflow(mode);
    onClose();
  };
  const options: { mode: 'blocks' | 'code'; icon: typeof Blocks; title: string; text: string }[] = [
    { mode: 'blocks', icon: Blocks, title: 'Build with blocks', text: 'Pick what starts it, then add steps: copy, sync, rename, delete, post to Slack… No code needed.' },
    { mode: 'code', icon: Code2, title: 'Write code', text: 'JavaScript with fp, for anything the blocks can’t do. Test runs and history work the same.' },
  ];
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="new-wf-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-2xl border border-border bg-surface-1 shadow-2xl text-left animate-scale-in">
        <div className="flex items-center justify-between px-5 pt-5 pb-2">
          <h2 id="new-wf-title" className="text-sm font-bold text-text-primary">
            New workflow
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
            <X size={15} />
          </button>
        </div>
        <p className="px-5 text-[11px] text-text-secondary">A workflow does things for you: when you click Run, on a schedule, or when something happens.</p>
        <div className="p-5 grid gap-2">
          {options.map((o) => {
            const Icon = o.icon;
            return (
              <button
                key={o.mode}
                type="button"
                onClick={() => choose(o.mode)}
                className="flex items-start gap-3 text-left p-3.5 rounded-xl border border-border bg-surface-3 hover:border-brand-500 hover:bg-brand-500/5 cursor-pointer"
              >
                <span className="w-9 h-9 rounded-lg bg-brand-500/15 text-brand-500 flex items-center justify-center shrink-0" aria-hidden>
                  <Icon size={18} />
                </span>
                <span>
                  <span className="block text-xs font-bold text-text-primary">{o.title}</span>
                  <span className="block text-[11px] text-text-secondary leading-snug mt-0.5">{o.text}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const GROUPS: { type: Workflow['trigger']['type']; label: string; icon: typeof Hand }[] = [
  { type: 'manual', label: 'Run by hand', icon: Hand },
  { type: 'schedule', label: 'On a schedule', icon: CalendarClock },
  { type: 'event', label: 'When something happens', icon: Zap },
];

/** Sidebar → Workflows. */
export function WorkflowsPanel() {
  const workflows = useWorkflowStore((s) => s.workflows);
  const runs = useWorkflowStore((s) => s.runs);
  const live = useWorkflowStore((s) => s.live);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const names = useMemo(() => makeNames((id) => workflows.find((w) => w.id === id)), [workflows]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...workflows]
      .filter((w) => !q || `${w.name} ${w.description ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [workflows, query]);

  const openMenu = (wf: Workflow, x: number, y: number) =>
    setMenu({
      x,
      y,
      items: [
        { kind: 'item', label: 'Open', onSelect: () => openWorkflow(wf) },
        { kind: 'item', label: 'Run now', onSelect: () => void runByHand(wf.id) },
        { kind: 'item', label: 'Test run', onSelect: () => void runByHand(wf.id, true) },
        { kind: 'item', label: wf.enabled ? 'Turn off' : 'Turn on', onSelect: () => useWorkflowStore.getState().setEnabled(wf.id, !wf.enabled) },
        {
          kind: 'item',
          label: 'Duplicate',
          onSelect: () => {
            const copy = useWorkflowStore.getState().duplicate(wf.id);
            if (copy) openWorkflow(copy);
          },
        },
        { kind: 'separator' },
        {
          kind: 'item',
          label: 'Delete',
          danger: true,
          onSelect: async () => {
            if (!(await useModalStore.getState().confirm('Delete workflow', `Delete “${wf.name}” and its run history?`, { danger: true, confirmLabel: 'Delete' }))) return;
            useWorkflowStore.getState().remove(wf.id);
            const fs = useFileSystemStore.getState();
            const tab = fs.tabs.find((t) => t.type === 'workflow-editor' && t.workflowId === wf.id);
            if (tab) fs.closeTab(tab.id);
          },
        },
      ],
    });

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="px-3 py-2 space-y-2 border-b border-border">
        <label className="relative block">
          <span className="sr-only">Find a workflow</span>
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${workflows.length} workflow${workflows.length === 1 ? '' : 's'}`}
            className="w-full h-7 pl-7 pr-2 rounded-md bg-surface-2 border border-border text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
          />
        </label>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto py-1">
        {workflows.length === 0 && (
          <div className="px-4 py-6 text-center space-y-3">
            <p className="text-[11px] text-text-secondary leading-relaxed">
              Workflows do things for you: back up a folder every night, tidy old files, post to Slack when an upload finishes.
            </p>
            <button type="button" onClick={newWorkflow} className="h-8 px-3 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-xs font-bold border-none cursor-pointer">
              Make a workflow
            </button>
          </div>
        )}
        {GROUPS.map((g) => {
          const list = shown.filter((w) => w.trigger.type === g.type);
          if (list.length === 0) return null;
          const Icon = g.icon;
          return (
            <section key={g.type} aria-label={g.label} className="pb-1">
              <h3 className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                <Icon size={11} aria-hidden /> {g.label}
              </h3>
              <ul className="list-none m-0 p-0">
                {list.map((wf) => {
                  const last = runs[wf.id]?.[0];
                  const now = live[wf.id];
                  return (
                    <li key={wf.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => openWorkflow(wf)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openMenu(wf, e.clientX, e.clientY);
                        }}
                        className="w-full flex items-start gap-2 text-left pl-3 pr-9 py-1.5 border-none bg-transparent hover:bg-surface-hover cursor-pointer"
                        title={wf.description || undefined}
                      >
                        <span className="mt-0.5">{now ? <RunStatusIcon status="running" size={12} /> : last ? <RunStatusIcon status={last.status} size={12} /> : <span className="block w-3 h-3 rounded-full border border-border" aria-label="Not run yet" />}</span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-xs truncate ${wf.enabled ? 'text-text-primary' : 'text-text-secondary'}`}>{wf.name}</span>
                          <span className="block text-[11px] text-text-secondary truncate">
                            {wf.enabled ? describeTrigger(wf.trigger, names) : 'Off'}
                            {last && ` · ${formatAgo(last.startedAt)}`}
                          </span>
                        </span>
                      </button>
                      {now ? (
                        <button
                          type="button"
                          onClick={() => useWorkflowStore.getState().stop(wf.id)}
                          aria-label={`Stop ${wf.name}`}
                          title="Stop"
                          className="absolute right-2 top-1.5 w-6 h-6 rounded-md flex items-center justify-center text-accent-red hover:bg-surface-3 border-none bg-transparent cursor-pointer"
                        >
                          <Square size={12} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void runByHand(wf.id)}
                          aria-label={`Run ${wf.name}`}
                          title="Run now"
                          className="absolute right-2 top-1.5 w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-brand-500 hover:bg-surface-3 border-none bg-transparent cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100"
                        >
                          <Play size={12} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => useFileSystemStore.getState().addMacroDocsTab()}
        className="shrink-0 flex items-center gap-1.5 px-3 py-2 border-t border-border text-[11px] text-text-secondary hover:text-brand-500 bg-transparent cursor-pointer border-x-0 border-b-0"
      >
        <BookOpen size={12} aria-hidden /> How workflows work
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
