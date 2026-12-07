// Matching events to automation rules (no app state, so it can be tested).
import type { AutomationContext } from './macroSandbox';
import type { AutomationRule } from '../stores/automationStore';

/** Put event values into "{file} was uploaded to {server}". */
export function fillTemplate(template: string, event: AutomationContext): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = event[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

export function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

/** Does this enabled rule apply to the event? */
export function ruleMatches(rule: AutomationRule, event: AutomationContext): boolean {
  if (!rule.enabled || rule.event !== event.type) return false;
  if (rule.profileId && event.profileId !== rule.profileId) return false;
  if (rule.filePattern?.trim()) {
    const file = String(event.file ?? '');
    const patterns = rule.filePattern.split(',').map((p) => p.trim()).filter(Boolean);
    if (!patterns.some((p) => wildcardToRegExp(p).test(file))) return false;
  }
  if (rule.event === 'job_finished') {
    if (rule.jobId && event.jobId !== rule.jobId) return false;
    const status = String(event.status ?? '');
    if (rule.jobStatus === 'success' && status !== 'success') return false;
    if (rule.jobStatus === 'problem' && status !== 'partial' && status !== 'failed') return false;
  }
  return true;
}
