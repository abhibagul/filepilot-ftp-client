/** Which events start a workflow, and how a trigger reads in words. */
import { ruleMatches } from '../automationRules';
import { describeSchedule } from '../schedule';
import { EVENT_LABELS, type AutomationRule } from '../../stores/automationStore';
import type { AutomationContext } from '../macroSandbox';
import type { Trigger, Workflow } from './types';
import type { Names } from './catalog';

/** Does this event start the workflow? */
export function triggerMatches(wf: Workflow, event: AutomationContext): boolean {
  if (!wf.enabled || wf.trigger.type !== 'event') return false;
  const t = wf.trigger;
  // The same matching the automations used.
  const rule: AutomationRule = {
    id: wf.id,
    name: wf.name,
    enabled: true,
    event: t.event,
    profileId: t.profileId ?? null,
    filePattern: t.filePattern,
    jobId: t.jobId ?? null,
    jobStatus: t.jobStatus,
    action: { type: 'notify', message: '' },
  };
  return ruleMatches(rule, event);
}

/** "Run by hand", "Every day at 02:00", "When an upload finishes (*.csv, Shop server)". */
export function describeTrigger(trigger: Trigger, names: Names): string {
  switch (trigger.type) {
    case 'manual':
      return trigger.shortcut ? `Run by hand (${trigger.shortcut})` : 'Run by hand';
    case 'schedule':
      try {
        return describeSchedule(trigger.cron);
      } catch {
        return `On a schedule (${trigger.cron})`;
      }
    case 'folder': {
      const where = trigger.folder.connection === 'local' ? '' : `${names.connection(trigger.folder.connection)}:`;
      const pattern = trigger.pattern?.trim() ? ` (${trigger.pattern.trim()})` : '';
      const every = trigger.folder.connection === 'local' ? '' : `, checked every ${trigger.everyMinutes ?? 5} min`;
      return `When files appear in ${where}${trigger.folder.path || '…'}${pattern}${every}`;
    }
    case 'event': {
      const what = EVENT_LABELS[trigger.event] ?? trigger.event;
      const only = [
        trigger.filePattern?.trim(),
        trigger.profileId ? names.connection(trigger.profileId) : '',
        trigger.jobStatus === 'success' ? 'when it worked' : trigger.jobStatus === 'problem' ? 'when it had a problem' : '',
      ].filter(Boolean);
      return `When ${what.charAt(0).toLowerCase()}${what.slice(1)}${only.length ? ` (${only.join(', ')})` : ''}`;
    }
  }
}

/** What started a run, for its history: "An upload finished: report.csv". */
export function describeEvent(event: AutomationContext): string {
  const what = EVENT_LABELS[event.type as keyof typeof EVENT_LABELS] ?? event.type;
  const detail = event.file ?? event.server ?? event.job;
  return detail ? `${what}: ${String(detail)}` : what;
}
