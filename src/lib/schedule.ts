/**
 * Schedules in plain terms ("every day at 02:00") and the 5-field cron
 * expressions the scheduler stores ("minute hour day-of-month month
 * day-of-week", local time, Sunday = 0).
 */

export type Frequency = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

export interface ScheduleSpec {
  frequency: Frequency;
  /** Interval for "minutes" (5, 10, …) and "hourly" (1, 2, …). */
  every: number;
  minute: number;
  hour: number;
  /** Weekdays for "weekly", 0 = Sunday. */
  days: number[];
  dayOfMonth: number;
  /** The expression for "custom". */
  cron: string;
}

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MINUTE_INTERVALS = [1, 5, 10, 15, 30];
export const HOUR_INTERVALS = [1, 2, 3, 4, 6, 8, 12];

export const DEFAULT_SPEC: ScheduleSpec = {
  frequency: 'daily',
  every: 1,
  minute: 0,
  hour: 2,
  days: [1, 2, 3, 4, 5],
  dayOfMonth: 1,
  cron: '0 2 * * *',
};

const pad = (n: number) => String(n).padStart(2, '0');
export const formatTime = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;

export function toCron(spec: ScheduleSpec): string {
  const m = spec.minute;
  const h = spec.hour;
  switch (spec.frequency) {
    case 'minutes':
      return spec.every <= 1 ? '* * * * *' : `*/${spec.every} * * * *`;
    case 'hourly':
      return spec.every <= 1 ? `${m} * * * *` : `${m} */${spec.every} * * *`;
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekly': {
      const days = [...new Set(spec.days)].sort((a, b) => a - b);
      return `${m} ${h} * * ${days.length ? days.join(',') : '*'}`;
    }
    case 'monthly':
      return `${m} ${h} ${spec.dayOfMonth} * *`;
    default:
      return spec.cron.trim();
  }
}

const isNum = (s: string) => /^\d+$/.test(s);

/** Read an expression back into the friendly form ("custom" if it does
 *  not fit one). */
export function fromCron(expr: string): ScheduleSpec {
  const base = { ...DEFAULT_SPEC, cron: expr.trim() };
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return { ...base, frequency: 'custom' };
  const [mi, ho, dom, mon, dow] = f;
  if (mon !== '*') return { ...base, frequency: 'custom' };

  if (ho === '*' && dom === '*' && dow === '*') {
    if (mi === '*') return { ...base, frequency: 'minutes', every: 1 };
    const step = /^\*\/(\d+)$/.exec(mi);
    if (step) return { ...base, frequency: 'minutes', every: Number(step[1]) };
    if (isNum(mi)) return { ...base, frequency: 'hourly', every: 1, minute: Number(mi) };
  }
  const hourStep = /^\*\/(\d+)$/.exec(ho);
  if (hourStep && isNum(mi) && dom === '*' && dow === '*') {
    return { ...base, frequency: 'hourly', every: Number(hourStep[1]), minute: Number(mi) };
  }
  if (!isNum(mi) || !isNum(ho)) return { ...base, frequency: 'custom' };
  const time = { minute: Number(mi), hour: Number(ho) };
  if (dom === '*' && dow === '*') return { ...base, ...time, frequency: 'daily' };
  // Weekdays as a list (1,3,5) or ranges (1-5).
  if (dom === '*' && /^[0-7](-[0-7])?(,[0-7](-[0-7])?)*$/.test(dow)) {
    const days = new Set<number>();
    for (const part of dow.split(',')) {
      const [a, b = a] = part.split('-').map(Number);
      for (let d = a; d <= b; d++) days.add(d % 7);
    }
    return { ...base, ...time, frequency: 'weekly', days: [...days] };
  }
  if (isNum(dom) && dow === '*') return { ...base, ...time, frequency: 'monthly', dayOfMonth: Number(dom) };
  return { ...base, frequency: 'custom' };
}

/** "Every day at 02:00", "Mon–Fri at 09:30", … */
export function describeSchedule(expr: string): string {
  const s = fromCron(expr);
  const at = formatTime(s.hour, s.minute);
  switch (s.frequency) {
    case 'minutes':
      return s.every <= 1 ? 'Every minute' : `Every ${s.every} minutes`;
    case 'hourly':
      return s.every <= 1 ? `Every hour at :${pad(s.minute)}` : `Every ${s.every} hours at :${pad(s.minute)}`;
    case 'daily':
      return `Every day at ${at}`;
    case 'weekly': {
      const days = [...s.days].sort((a, b) => a - b);
      const key = days.join(',');
      const label =
        key === '1,2,3,4,5' ? 'Weekdays' : key === '0,6' ? 'Weekends' : key === '0,1,2,3,4,5,6' ? 'Every day' : days.map((d) => DAY_SHORT[d]).join(', ');
      return `${label} at ${at}`;
    }
    case 'monthly':
      return `Monthly on day ${s.dayOfMonth} at ${at}`;
    default:
      return `Custom (${expr.trim()})`;
  }
}

/** "in 5 min", "in 3 h", "tomorrow 02:00", "Mon 09:30" — for next runs. */
export function formatWhen(iso: string, now = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const diffMin = Math.round((t.getTime() - now.getTime()) / 60000);
  const time = formatTime(t.getHours(), t.getMinutes());
  if (diffMin >= 0 && diffMin < 60) return diffMin <= 1 ? 'in a minute' : `in ${diffMin} min`;
  const sameDay = t.toDateString() === now.toDateString();
  if (sameDay) return `today ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (t.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  const days = (t.getTime() - now.getTime()) / 86400000;
  if (days > 0 && days < 7) return `${DAY_SHORT[t.getDay()]} ${time}`;
  return t.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "just now", "5 min ago", "yesterday", … — for past runs. */
export function formatAgo(iso: string, now = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const sec = Math.round((now.getTime() - t.getTime()) / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return t.toLocaleDateString();
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
