/**
 * <fp-log data-log="id" data-tools data-height="320">: lines FilePilot shows as a log, from render()'s logs[id]
 * (lines: text, or { text, level, time }; or { lines, follow }) or the element's own text. Errors and warnings
 * stand out (from their level, or words like ERROR and WARN), terminal colours (ANSI) are kept, and the view
 * follows new lines while it is scrolled to the end. data-tools adds a find box, All / Warnings / Errors, Wrap
 * and Follow.
 */
import { h, text } from './dom';
import type { Part, PartsHost } from './types';

const MAX_LINES = 20000;

export interface LogLine {
  text: string;
  level?: 'error' | 'warn' | 'info' | 'debug';
  time?: string;
}

const LEVELS = ['error', 'warn', 'info', 'debug'] as const;

/** A line's level: as given, else from its words. */
export function levelOf(line: LogLine): LogLine['level'] {
  if (line.level) return line.level;
  if (/\b(error|err|fatal|panic|exception|critical|crit|emerg|alert)\b|\[E\]|PHP (Fatal|Parse) error/i.test(line.text)) return 'error';
  if (/\b(warn|warning|deprecated|notice)\b|\[W\]/i.test(line.text)) return 'warn';
  if (/\b(debug|trace)\b/i.test(line.text)) return 'debug';
  return undefined;
}

export function cleanLog(raw: unknown): { lines: LogLine[]; follow: boolean } {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { lines: raw };
  const src: unknown[] = Array.isArray(o.lines) ? o.lines : typeof o.lines === 'string' ? o.lines.split(/\r?\n/) : [];
  const lines = src.slice(-MAX_LINES).map((l): LogLine => {
    if (l && typeof l === 'object') {
      const x = l as Record<string, unknown>;
      return { text: text(x.text, 20000), level: (LEVELS as readonly string[]).includes(String(x.level)) ? (x.level as LogLine['level']) : undefined, time: x.time ? text(x.time, 40) : undefined };
    }
    return { text: text(l, 20000) };
  });
  return { lines, follow: o.follow !== false };
}

const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

/** A line's text with its ANSI colour codes as spans (others dropped). */
export function ansiSpans(s: string): (HTMLElement | string)[] {
  // eslint-disable-next-line no-control-regex
  const re = /\x1b\[([0-9;]*)m/g;
  const out: (HTMLElement | string)[] = [];
  let at = 0;
  let cls: string[] = [];
  let m: RegExpExecArray | null;
  const push = (t: string) => {
    if (!t) return;
    out.push(cls.length ? h('span', { class: cls.join(' ') }, t) : t);
  };
  while ((m = re.exec(s))) {
    push(s.slice(at, m.index));
    at = re.lastIndex;
    for (const code of (m[1] || '0').split(';').map(Number)) {
      if (code === 0) cls = [];
      else if (code === 1) cls = [...cls.filter((c) => c !== 'fp-a-bold'), 'fp-a-bold'];
      else if (code >= 30 && code <= 37) cls = [...cls.filter((c) => !c.startsWith('fp-a-fg')), `fp-a-fg-${ANSI_COLORS[code - 30]}`];
      else if (code >= 90 && code <= 97) cls = [...cls.filter((c) => !c.startsWith('fp-a-fg')), `fp-a-fg-${ANSI_COLORS[code - 90]}`];
      else if (code === 39) cls = cls.filter((c) => !c.startsWith('fp-a-fg'));
    }
  }
  // eslint-disable-next-line no-control-regex
  push(s.slice(at).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
  return out;
}

interface Keep {
  level: 'all' | 'error' | 'warn';
  q: string;
  wrap: boolean;
  follow: boolean;
  scroll: number;
}

export const logPart: Part = (host: PartsHost) => {
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-log'))) drawLog(host, el);
};

function drawLog(host: PartsHost, el: HTMLElement) {
  const id = el.dataset.log || '';
  const spec = cleanLog(id && host.data.logs && id in host.data.logs ? host.data.logs[id] : el.textContent || '');
  const key = `log:${id}`;
  const keep: Keep = host.keep.get(key) ?? { level: 'all', q: '', wrap: el.hasAttribute('data-wrap'), follow: spec.follow, scroll: -1 };
  host.keep.set(key, keep);
  const box = h('div', { class: `fp-log-lines${keep.wrap ? ' wrap' : ''}`, role: 'log', tabindex: 0, 'aria-label': el.getAttribute('aria-label') || 'Log' });
  if (el.dataset.height) box.style.maxHeight = `${Math.max(80, Number(el.dataset.height))}px`;
  el.replaceChildren();
  const count = h('span', { class: 'fp-log-count' });
  if (el.hasAttribute('data-tools')) {
    const find = h('input', { type: 'search', placeholder: 'Find in the log', 'aria-label': 'Find in the log', value: keep.q });
    const wrap = h('button', { type: 'button', class: 'small quiet', 'aria-pressed': String(keep.wrap) }, 'Wrap');
    const follow = h('button', { type: 'button', class: 'small quiet', 'aria-pressed': String(keep.follow) }, 'Follow');
    find.addEventListener('input', () => {
      keep.q = find.value;
      paint();
    });
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      keep.wrap = !keep.wrap;
      wrap.setAttribute('aria-pressed', String(keep.wrap));
      box.classList.toggle('wrap', keep.wrap);
    });
    follow.addEventListener('click', (e) => {
      e.stopPropagation();
      keep.follow = !keep.follow;
      follow.setAttribute('aria-pressed', String(keep.follow));
      if (keep.follow) box.scrollTop = box.scrollHeight;
    });
    // Only errors, or errors and warnings.
    const levels = h('div', { class: 'fp-segmented', role: 'radiogroup', 'aria-label': 'Show' });
    const drawLevels = () =>
      levels.replaceChildren(
        ...(['all', 'warn', 'error'] as const).map((lv) => {
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(keep.level === lv) }, lv === 'all' ? 'All' : lv === 'warn' ? 'Warnings' : 'Errors');
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            keep.level = lv;
            drawLevels();
            paint();
          });
          return b;
        }),
      );
    drawLevels();
    el.append(h('div', { class: 'fp-log-bar' }, find, count, levels, wrap, follow));
  }
  el.append(box);

  function paint() {
    const q = keep.q.trim().toLowerCase();
    const levelOk = (l: LogLine) => keep.level === 'all' || levelOf(l) === 'error' || (keep.level === 'warn' && levelOf(l) === 'warn');
    const shown = spec.lines.filter((l) => levelOk(l) && (!q || l.text.toLowerCase().includes(q)));
    count.textContent = q || keep.level !== 'all' ? `${shown.length.toLocaleString('en')} of ${spec.lines.length.toLocaleString('en')}` : '';
    box.replaceChildren(
      ...(shown.length
        ? shown.map((l) => h('div', { class: `fp-log-line${levelOf(l) ? ` ${levelOf(l)}` : ''}` }, l.time ? h('time', {}, l.time) : null, h('span', {}, ...ansiSpans(l.text))))
        : [h('div', { class: 'fp-log-none' }, q ? 'No line has that' : el.dataset.empty || 'Nothing yet')]),
    );
  }
  paint();
  // Following: at the end; else where it was.
  if (keep.follow || keep.scroll < 0) box.scrollTop = box.scrollHeight;
  else box.scrollTop = keep.scroll;
  box.addEventListener(
    'scroll',
    () => {
      keep.scroll = box.scrollTop;
      // Scrolled up: stop following; back at the end: follow again.
      const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
      if (keep.follow !== atEnd && el.hasAttribute('data-tools')) {
        keep.follow = atEnd;
        el.querySelector('.fp-log-bar button:last-child')?.setAttribute('aria-pressed', String(atEnd));
      } else if (!el.hasAttribute('data-tools')) keep.follow = atEnd;
    },
    { passive: true },
  );
}
