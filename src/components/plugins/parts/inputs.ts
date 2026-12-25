/**
 * Smaller parts, drawn from their own HTML:
 *
 * <fp-segmented name="view" value="table" data-action="view">list:List:List,table:Table,json:JSON</fp-segmented>
 *   (value:Label:Icon; value::Icon for an icon alone; data-size="small")
 * <fp-chips name="tags" data-suggest="staging,cache" placeholder="Add a tag" data-action="tags">production,shop</fp-chips>
 * <fp-pager data-action="page" page="3" pages="12"></fp-pager>   or   from="41" to="60" total="4812" size="20"
 * <fp-steps value="3">Connect,Choose,Alerts,Done</fp-steps>
 * <fp-skeleton lines="4"></fp-skeleton>
 * <fp-meter value="41" max="50" tone="warn" unit="GB">Disk</fp-meter>
 * <fp-markdown>text</fp-markdown>                       (no HTML or pictures from the text; links open in the browser)
 * <fp-drop data-action="import" accept=".json,.csv">Drop a .json or .csv file</fp-drop>
 * .fp-tabs > button[data-close="close:2"]               (a ✕ on the tab runs that action)
 * [data-copy] / [data-copy="text"]                       (a copy button after it)
 */
import { renderMarkdown } from '../Markdown';
import { drawChart, cleanChart } from './chart';
import { h, icon, setValue, text, tone } from './dom';
import type { Part, PartsHost } from './types';

const list = (s: string | null | undefined) =>
  String(s ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** "list:List" → value list, label List; "Table" → value and label Table; "grid::Table2" → an icon only. */
const option = (s: string) => {
  const [value, label, ic] = s.split(':').map((x) => x.trim());
  return label === undefined ? { value, label: value, icon: undefined } : { value, label, icon: ic || undefined };
};

export const inputsPart: Part = (host: PartsHost) => {
  const root = host.root;
  const undo: (() => void)[] = [];

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-markdown'))) {
    el.innerHTML = renderMarkdown(el.textContent || '');
    el.classList.add('fp-markdown');
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-segmented'))) {
    const name = el.getAttribute('name') || '';
    const opts = list(el.textContent).map(option);
    let value = el.getAttribute('value') ?? opts[0]?.value ?? '';
    const group = h('div', { class: 'fp-segmented', role: 'radiogroup', 'aria-label': el.getAttribute('aria-label') || name });
    const draw = () => {
      group.replaceChildren(
        ...opts.map((o) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(o.value === value), 'data-value': o.value, tabindex: o.value === value ? 0 : -1, 'aria-label': o.label ? null : o.value, 'data-tip': o.label ? null : o.value }, o.icon ? icon(o.icon) : null, o.label)),
      );
      host.iconsChanged();
      setValue(el, name, value);
    };
    group.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-value]');
      if (!b) return;
      e.stopPropagation();
      value = b.dataset.value || '';
      draw();
      if (el.dataset.action) host.act(el.dataset.action, { [name]: value }, b);
    });
    group.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const i = opts.findIndex((o) => o.value === value);
      value = opts[(i + (e.key === 'ArrowRight' ? 1 : opts.length - 1)) % opts.length]?.value ?? value;
      draw();
      group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
      if (el.dataset.action) host.act(el.dataset.action, { [name]: value });
    });
    el.replaceChildren(group);
    draw();
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-chips'))) {
    const name = el.getAttribute('name') || '';
    const initial = el.textContent || '';
    const key = `chips:${name}`;
    const kept = host.keep.get(key);
    // What was typed stays until the plugin gives other chips.
    let chips: string[] = kept && kept.initial === initial ? kept.chips : list(initial);
    host.keep.set(key, { initial, chips });
    const suggest = list(el.dataset.suggest);
    const input = h('input', { type: 'text', class: 'fp-chips-input', placeholder: el.getAttribute('placeholder') || 'Add…', 'aria-label': el.getAttribute('aria-label') || el.getAttribute('placeholder') || name });
    const box = h('div', { class: 'fp-chips' });
    const hints = h('div', { class: 'fp-chips-suggest' });
    const changed = () => {
      host.keep.set(key, { initial, chips });
      draw();
      if (el.dataset.action) host.act(el.dataset.action, { [name]: chips });
    };
    const add = (v: string) => {
      const t = v.trim().slice(0, 100);
      if (t && !chips.includes(t) && chips.length < 200) chips = [...chips, t];
      input.value = '';
      changed();
      box.querySelector<HTMLInputElement>('.fp-chips-input')?.focus();
    };
    const draw = () => {
      box.replaceChildren(
        ...chips.map((c) => {
          const x = h('button', { type: 'button', class: 'fp-chip-x', 'aria-label': `Remove ${c}` }, icon('X'));
          x.addEventListener('click', (e) => {
            e.stopPropagation();
            chips = chips.filter((y) => y !== c);
            changed();
          });
          return h('span', { class: 'fp-chip' }, c, x);
        }),
        input,
      );
      const left = suggest.filter((s) => !chips.includes(s));
      hints.replaceChildren(
        ...(left.length
          ? [
              h('span', { class: 'fp-muted' }, 'Suggested:'),
              ...left.map((s) => {
                const b = h('button', { type: 'button', class: 'fp-chip suggest' }, s);
                b.addEventListener('click', (e) => {
                  e.stopPropagation();
                  add(s);
                });
                return b;
              }),
            ]
          : []),
      );
      setValue(el, name, chips);
      host.iconsChanged();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && input.value.trim())) {
        e.preventDefault();
        e.stopPropagation();
        add(input.value);
      } else if (e.key === 'Backspace' && !input.value && chips.length) {
        chips = chips.slice(0, -1);
        changed();
        box.querySelector<HTMLInputElement>('.fp-chips-input')?.focus();
      }
    });
    box.addEventListener('click', () => input.focus());
    el.replaceChildren(box, hints);
    draw();
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-pager'))) {
    const action = el.dataset.action || 'page';
    const n = (a: string) => Math.max(0, Math.floor(Number(el.getAttribute(a)) || 0));
    let page: number;
    let pages: number;
    let words: string;
    if (el.hasAttribute('total')) {
      const size = Math.max(1, n('size') || 20);
      const total = n('total');
      const from = Math.max(1, n('from') || 1);
      page = Math.floor((from - 1) / size) + 1;
      pages = Math.max(1, Math.ceil(total / size));
      words = total ? `${from.toLocaleString('en')}–${Math.min(total, n('to') || from + size - 1).toLocaleString('en')} of ${total.toLocaleString('en')}` : 'None';
    } else {
      page = Math.max(1, n('page') || 1);
      pages = Math.max(1, n('pages') || 1);
      words = `${page.toLocaleString('en')} of ${pages.toLocaleString('en')}`;
    }
    const go = (to: number, label: string, ic: string) => h('button', { type: 'button', class: 'small icon quiet', 'aria-label': label, 'data-action': `${action}:${to}`, disabled: to < 1 || to > pages || to === page }, icon(ic));
    el.replaceChildren(h('nav', { class: 'fp-pager', 'aria-label': 'Pages' }, go(1, 'First page', 'ChevronsLeft'), go(page - 1, 'Page before', 'ChevronLeft'), h('span', { class: 'fp-pager-words' }, words), go(page + 1, 'Next page', 'ChevronRight'), go(pages, 'Last page', 'ChevronsRight')));
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-steps'))) {
    const steps = list(el.textContent);
    const now = Math.max(1, Number(el.getAttribute('value')) || 1);
    el.replaceChildren(
      h(
        'ol',
        { class: 'fp-steps', 'aria-label': el.getAttribute('aria-label') || 'Steps' },
        ...steps.map((s, i) => h('li', { 'data-state': i + 1 < now ? 'done' : i + 1 === now ? 'now' : 'next', 'aria-current': i + 1 === now ? 'step' : null }, h('span', { class: 'fp-step-dot' }, i + 1 < now ? '' : String(i + 1)), h('span', {}, s))),
      ),
    );
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-skeleton'))) {
    const n = Math.max(1, Math.min(30, Number(el.getAttribute('lines')) || 3));
    el.setAttribute('aria-busy', 'true');
    el.setAttribute('aria-label', 'Loading');
    el.replaceChildren(...Array.from({ length: n }, (_, i) => h('span', { class: 'fp-skel', style: `width:${i === 0 ? 40 : 70 + ((i * 37) % 28)}%` })));
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-meter'))) {
    const label = el.textContent || '';
    drawChart(el, cleanChart({ type: 'meter', value: el.getAttribute('value'), max: el.getAttribute('max') ?? 100, label, tone: el.getAttribute('tone') ?? undefined, unit: el.getAttribute('unit') ?? '' }));
  }

  // A ✕ on tabs that can be closed.
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('.fp-tabs > button[data-close]'))) {
    const x = h('button', { type: 'button', class: 'fp-tab-close', 'data-action': b.dataset.close!, 'aria-label': `Close ${b.textContent?.trim() || 'tab'}` }, icon('X'));
    const wrap = h('span', { class: 'fp-tab', 'aria-selected': b.getAttribute('aria-selected') });
    b.replaceWith(wrap);
    wrap.append(b, x);
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-copy]'))) {
    const b = h('button', { type: 'button', class: 'small icon quiet fp-copy', 'aria-label': `Copy ${text(el.getAttribute('aria-label') || el.textContent, 60)}` }, icon('Copy'));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      host.copy(el.dataset.copy || el.textContent || '');
    });
    el.after(b);
  }

  for (const el of Array.from(root.querySelectorAll<HTMLElement>('fp-drop'))) {
    const words = el.textContent?.trim() || 'Drop files here';
    const accept = el.getAttribute('accept');
    const pick = h('button', { type: 'button', class: 'fp-linkish' }, 'choose');
    el.replaceChildren(
      h('div', { class: 'fp-drop', tabindex: 0, role: 'button', 'aria-label': words }, icon('Upload'), h('b', {}, words), h('span', { class: 'fp-hint' }, 'or ', pick, accept ? ` · ${accept.split(',').join(', ')}` : '')),
    );
    const zone = el.firstElementChild as HTMLElement;
    let depth = 0;
    const over = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    zone.addEventListener('dragenter', (e) => {
      over(e);
      depth++;
      zone.classList.add('over');
    });
    zone.addEventListener('dragover', over);
    zone.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) zone.classList.remove('over');
    });
    zone.addEventListener('drop', (e) => {
      over(e);
      depth = 0;
      zone.classList.remove('over');
      host.drop?.(el, e);
    });
    const choose = (e: Event) => {
      e.stopPropagation();
      host.drop?.(el, null);
    };
    pick.addEventListener('click', choose);
    zone.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && choose(e));
    undo.push(() => {});
  }

  return () => undo.forEach((u) => u());
};

export const toneOf = tone;
