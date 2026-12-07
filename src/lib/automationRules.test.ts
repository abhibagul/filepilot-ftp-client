import { describe, expect, it } from 'vitest';
import { fillTemplate, ruleMatches, wildcardToRegExp } from './automationRules';
import type { AutomationRule } from '../stores/automationStore';

const rule = (over: Partial<AutomationRule>): AutomationRule => ({
  id: 'r',
  name: 'Rule',
  enabled: true,
  event: 'upload_completed',
  action: { type: 'notify', message: '' },
  ...over,
});

describe('automation rules', () => {
  it('fills in event values', () => {
    expect(fillTemplate('{file} sent to {server} ({missing})', { type: 'upload_completed', file: 'a.csv', server: 'Shop' })).toBe(
      'a.csv sent to Shop ()'
    );
  });

  it('matches file name patterns, case-insensitively', () => {
    expect(wildcardToRegExp('*.csv').test('Report.CSV')).toBe(true);
    expect(wildcardToRegExp('*.csv').test('report.csv.bak')).toBe(false);
    expect(wildcardToRegExp('data-??.json').test('data-01.json')).toBe(true);
    expect(wildcardToRegExp('a+b(1).txt').test('a+b(1).txt')).toBe(true);
  });

  it('applies event, connection and file filters', () => {
    const ev = { type: 'upload_completed' as const, file: 'x.csv', profileId: 'p1' };
    expect(ruleMatches(rule({}), ev)).toBe(true);
    expect(ruleMatches(rule({ enabled: false }), ev)).toBe(false);
    expect(ruleMatches(rule({ event: 'download_completed' }), ev)).toBe(false);
    expect(ruleMatches(rule({ profileId: 'p2' }), ev)).toBe(false);
    expect(ruleMatches(rule({ filePattern: '*.txt, *.csv' }), ev)).toBe(true);
    expect(ruleMatches(rule({ filePattern: '*.txt' }), ev)).toBe(false);
  });

  it('filters finished jobs by job and outcome', () => {
    const job = (status: string) => ({ type: 'job_finished' as const, jobId: 'j1', status });
    const r = rule({ event: 'job_finished', jobId: 'j1', jobStatus: 'problem' });
    expect(ruleMatches(r, job('failed'))).toBe(true);
    expect(ruleMatches(r, job('partial'))).toBe(true);
    expect(ruleMatches(r, job('success'))).toBe(false);
    expect(ruleMatches(rule({ event: 'job_finished', jobStatus: 'success' }), job('success'))).toBe(true);
    expect(ruleMatches(rule({ event: 'job_finished', jobId: 'other' }), job('success'))).toBe(false);
  });
});
