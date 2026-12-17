import { Workflow as WorkflowIcon, ArrowRight } from 'lucide-react';
import { MOVED_KEY } from '../../lib/workflows/activate';
import { useWorkflowStore } from '../../stores/workflowStore';
import { makeNames } from '../../lib/workflows/engine';
import { describeTrigger } from '../../lib/workflows/triggers';
import { openWorkflow } from './WorkflowsPanel';

/** Whether macros, automations and scheduled jobs have become workflows. */
export const movedToWorkflows = () => !!localStorage.getItem(MOVED_KEY);

/** Where the old automations / scheduled jobs went. */
export function MovedToWorkflows({ what, onOpen, only }: { what: string; onOpen?: () => void; only?: 'schedule' | 'event' }) {
  const workflows = useWorkflowStore((s) => s.workflows);
  const names = makeNames((id) => workflows.find((w) => w.id === id));
  const list = only ? workflows.filter((w) => w.trigger.type === only) : [];
  const showSidebar = () => {
    window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: 'workflows' }));
    onOpen?.();
  };
  return (
    <div className="p-5 space-y-4 text-left">
      <div className="flex items-start gap-3 p-4 rounded-2xl border border-brand-500/30 bg-brand-500/5">
        <span className="w-9 h-9 rounded-lg bg-brand-500/15 text-brand-500 flex items-center justify-center shrink-0" aria-hidden>
          <WorkflowIcon size={18} />
        </span>
        <div className="space-y-2 min-w-0">
          <p className="text-xs font-bold text-text-primary">{what} are now Workflows</p>
          <p className="text-[11px] text-text-secondary leading-relaxed">
            A workflow is a trigger (by hand, a schedule, or an event like “an upload finishes”) and steps you build with blocks or
            code. Yours were moved over; they run there now, with test runs and a history of every run.
          </p>
          <button
            type="button"
            onClick={showSidebar}
            className="h-8 px-3 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-xs font-bold flex items-center gap-1.5 border-none cursor-pointer"
          >
            Open Workflows <ArrowRight size={13} aria-hidden />
          </button>
        </div>
      </div>
      {list.length > 0 && (
        <ul className="list-none m-0 p-0 rounded-xl border border-border divide-y divide-border">
          {list.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                onClick={() => {
                  openWorkflow(w);
                  onOpen?.();
                }}
                className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left bg-transparent hover:bg-surface-hover border-none cursor-pointer"
              >
                <span className="text-xs text-text-primary truncate">{w.name}</span>
                <span className="text-[11px] text-text-muted shrink-0">{w.enabled ? describeTrigger(w.trigger, names) : 'Off'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
