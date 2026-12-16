/**
 * Five-field cron ("minute hour day-of-month month day-of-week") for
 * scheduled workflows, as the scheduled jobs use it: numbers, *, lists (1,5),
 * ranges (1-5), steps (*\/15, 1-30/5) and names (MON, JAN). Day of week 0 and
 * 7 are Sunday. When both the day of month and the day of week are given,
 * either one matching is enough (standard cron).
 */

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

interface Field {
  values: Set<number>;
  any: boolean;
}

function parseField(text: string, min: number, max: number, names?: string[], nameBase = 0): Field {
  const any = text === '*' || text === '?';
  const values = new Set<number>();
  const num = (s: string) => {
    const upper = s.toUpperCase();
    const named = names?.indexOf(upper) ?? -1;
    const n = named >= 0 ? named + nameBase : Number(s);
    if (!Number.isInteger(n)) throw new Error(`"${s}" is not a number`);
    return n;
  };
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step "${stepText}"`);
    let lo: number;
    let hi: number;
    if (range === '*' || range === '?') {
      lo = min;
      hi = max;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      lo = num(a);
      hi = num(b);
    } else {
      lo = num(range);
      hi = stepText === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`"${range}" is out of range (${min}-${max})`);
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, any };
}

export interface CronSchedule {
  matches(date: Date): boolean;
}

export function parseCron(expr: string): CronSchedule {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A schedule has five parts: minute hour day month weekday');
  const minute = parseField(parts[0], 0, 59);
  const hour = parseField(parts[1], 0, 23);
  const dom = parseField(parts[2], 1, 31);
  const month = parseField(parts[3], 1, 12, MONTHS, 1);
  const dow = parseField(parts[4], 0, 7, DAYS, 0);
  if (dow.values.has(7)) dow.values.add(0);
  return {
    matches(d: Date) {
      if (!minute.values.has(d.getMinutes()) || !hour.values.has(d.getHours()) || !month.values.has(d.getMonth() + 1)) return false;
      const domOk = dom.values.has(d.getDate());
      const dowOk = dow.values.has(d.getDay());
      if (dom.any || dow.any) return domOk && dowOk;
      return domOk || dowOk;
    },
  };
}

/** Start of the minute. */
export function minuteOf(d: Date): Date {
  const m = new Date(d);
  m.setSeconds(0, 0);
  return m;
}

/**
 * The last time the schedule was due after `since` and up to `until`
 * (looking back at most `maxDays`), or null. Used to find runs missed while
 * FilePilot was closed.
 */
export function lastDueBetween(cron: CronSchedule, since: Date, until: Date, maxDays = 31): Date | null {
  const end = minuteOf(until).getTime();
  const start = Math.max(minuteOf(since).getTime() + 60_000, end - maxDays * 86_400_000);
  for (let t = end; t >= start; t -= 60_000) {
    const d = new Date(t);
    if (cron.matches(d)) return d;
  }
  return null;
}
