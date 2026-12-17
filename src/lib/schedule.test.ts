import { describe, expect, it } from 'vitest';
import { DEFAULT_SPEC, describeSchedule, formatDuration, fromCron, toCron, type ScheduleSpec } from './schedule';

const spec = (over: Partial<ScheduleSpec>): ScheduleSpec => ({ ...DEFAULT_SPEC, ...over });

describe('schedules', () => {
  it('turns the friendly form into cron and back', () => {
    const cases: Array<[Partial<ScheduleSpec>, string]> = [
      [{ frequency: 'minutes', every: 1 }, '* * * * *'],
      [{ frequency: 'minutes', every: 15 }, '*/15 * * * *'],
      [{ frequency: 'hourly', every: 1, minute: 5 }, '5 * * * *'],
      [{ frequency: 'hourly', every: 6, minute: 0 }, '0 */6 * * *'],
      [{ frequency: 'daily', hour: 2, minute: 30 }, '30 2 * * *'],
      [{ frequency: 'weekly', hour: 9, minute: 0, days: [5, 1, 3, 1] }, '0 9 * * 1,3,5'],
      [{ frequency: 'monthly', hour: 23, minute: 59, dayOfMonth: 28 }, '59 23 28 * *'],
    ];
    for (const [over, cron] of cases) {
      expect(toCron(spec(over))).toBe(cron);
      expect(toCron(fromCron(cron))).toBe(cron);
    }
  });

  it('reads Sunday as 0 or 7', () => {
    expect(fromCron('0 3 * * 7').days).toEqual([0]);
    expect(describeSchedule('0 3 * * 0,6')).toBe('Weekends at 03:00');
  });

  it('describes schedules in plain words', () => {
    expect(describeSchedule('0 2 * * *')).toBe('Every day at 02:00');
    expect(describeSchedule('30 9 * * 1-5')).toBe('Weekdays at 09:30');
    expect(describeSchedule('0 8 * * 1-3,5')).toBe('Mon, Tue, Wed, Fri at 08:00');
    expect(describeSchedule('30 9 * * 1,2,3,4,5')).toBe('Weekdays at 09:30');
    expect(describeSchedule('*/10 * * * *')).toBe('Every 10 minutes');
    expect(describeSchedule('0 0 1 1 *')).toBe('Custom (0 0 1 1 *)');
  });

  it('keeps unusual expressions as custom', () => {
    expect(fromCron('0 0 * * * *').frequency).toBe('custom');
    expect(fromCron('').frequency).toBe('custom');
  });

  it('formats durations', () => {
    expect(formatDuration(95_000)).toBe('1m 35s');
  });
});
