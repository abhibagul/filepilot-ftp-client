/**
 * <fp-chart data-chart="id" data-height="160">: a chart FilePilot draws from render()'s charts[id], in the
 * theme's colours, with axes, a legend and a card on hover:
 *   { type: 'line' | 'area' | 'bar' | 'stacked', x: [labels], series: [{ name, values, tone }], unit, max, mark: [from, to] }
 *   { type: 'donut', value, max, label, sub, tone }  or  { type: 'donut', parts: [{ name, value, tone }] }
 *   { type: 'meter', value, max, label, tone }  or  { type: 'meter', parts: [{ name, value, tone }], max, label }
 * <fp-spark values="3,4,9,2" tone="warn"></fp-spark>: a small line of recent values, inline.
 *
 * Customizing: a series' color ("#rrggbb") or tone; lines: [{ value, label, tone }] across the chart (a limit, a
 * target); smooth: true (curves); legend: false; grid: false; the palette is --fp-chart-1 … -6 (set them in your
 * style). data-action="point" on <fp-chart>: a click runs point:<index> with values.x (its label) and values.chart.
 */
import { h, svg, text, tone, type Tone } from './dom';
import type { Part, PartsHost } from './types';

type Kind = 'line' | 'area' | 'bar' | 'stacked' | 'donut' | 'meter' | 'spark';
interface Series {
  name: string;
  values: (number | null)[];
  tone?: Tone;
  color?: string;
}
const hex = (v: unknown) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v) : undefined);
export interface ChartSpec {
  type: Kind;
  x: string[];
  series: Series[];
  unit: string;
  max?: number;
  mark?: [number, number];
  lines: { value: number; label: string; tone?: Tone }[];
  smooth: boolean;
  legend: boolean;
  grid: boolean;
  value?: number;
  label?: string;
  sub?: string;
  tone?: Tone;
  parts: { name: string; value: number; tone?: Tone; color?: string }[];
}

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function cleanChart(raw: unknown): ChartSpec {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const type = (['line', 'area', 'bar', 'stacked', 'donut', 'meter', 'spark'] as const).find((k) => k === o.type) ?? 'line';
  const series = (Array.isArray(o.series) ? o.series : Array.isArray(o.values) ? [{ name: o.label ?? '', values: o.values }] : []).slice(0, 8).map((s): Series => {
    const x = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    return { name: text(x.name, 60), values: (Array.isArray(x.values) ? x.values : []).slice(0, 2000).map(num), tone: tone(x.tone), color: hex(x.color) };
  });
  const parts = (Array.isArray(o.parts) ? o.parts : []).slice(0, 12).map((p) => {
    const x = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    return { name: text(x.name, 60), value: Math.max(0, num(x.value) ?? 0), tone: tone(x.tone), color: hex(x.color) };
  });
  const mark = Array.isArray(o.mark) && o.mark.length === 2 ? ([num(o.mark[0]) ?? 0, num(o.mark[1]) ?? 0] as [number, number]) : undefined;
  return {
    type,
    x: (Array.isArray(o.x) ? o.x : []).slice(0, 2000).map((v) => text(v, 40)),
    series,
    unit: text(o.unit, 12),
    max: num(o.max) ?? undefined,
    mark,
    lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 6).flatMap((l) => {
      const x = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
      const v = num(x.value);
      return v === null ? [] : [{ value: v, label: text(x.label, 40), tone: tone(x.tone) }];
    }),
    smooth: o.smooth === true,
    legend: o.legend !== false,
    grid: o.grid !== false,
    value: num(o.value) ?? undefined,
    label: o.label === undefined ? undefined : text(o.label, 80),
    sub: o.sub === undefined ? undefined : text(o.sub, 120),
    tone: tone(o.tone),
    parts,
  };
}

/** A round top for the axis: 87 → 100, 1,340 → 1,500. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export const fmt = (v: number | null | undefined, unit = '') => {
  if (v === null || v === undefined) return '—';
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${+(v / 1e9).toFixed(1)}G` : a >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : a >= 1e4 ? `${+(v / 1e3).toFixed(1)}k` : `${+v.toFixed(a < 10 ? 2 : a < 100 ? 1 : 0)}`;
  return unit ? `${s}${unit.startsWith('/') || unit === '%' ? '' : ' '}${unit}` : s;
};

/** Series take these in turn, unless they name a tone. */
const color = (s: { tone?: Tone; color?: string }, i: number) => s.color ?? (s.tone ? `var(--fp-${s.tone})` : `var(--fp-chart-${(i % 6) + 1})`);

export const chartPart: Part = (host: PartsHost) => {
  const undo: (() => void)[] = [];
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-chart[data-chart]'))) {
    const spec = cleanChart(host.data.charts?.[el.dataset.chart || '']);
    undo.push(drawChart(el, spec, Number(el.dataset.height) || undefined, el.dataset.action ? (i, x) => host.act(`${el.dataset.action}:${i}`, { x, chart: el.dataset.chart }) : undefined));
  }
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-spark'))) {
    const values = (el.getAttribute('values') || el.textContent || '').split(',').map(num);
    el.replaceChildren(spark(values, tone(el.getAttribute('tone')), Number(el.getAttribute('width')) || 80, Number(el.getAttribute('height')) || 22));
  }
  return () => undo.forEach((u) => u());
};

export function spark(values: (number | null)[], t: Tone | undefined, w = 80, hgt = 22): SVGSVGElement {
  const v = values.filter((x): x is number => x !== null);
  const low = Math.min(0, ...v);
  const top = Math.max(...v, low + 1);
  const pts = values
    .map((x, i) => (x === null ? null : `${((i / Math.max(1, values.length - 1)) * w).toFixed(1)},${(hgt - 2 - ((x - low) / (top - low)) * (hgt - 4)).toFixed(1)}`))
    .filter(Boolean)
    .join(' ');
  return svg('svg', { class: 'fp-spark', width: w, height: hgt, viewBox: `0 0 ${w} ${hgt}`, 'aria-hidden': 'true', preserveAspectRatio: 'none' }, svg('polyline', { points: pts || `0,${hgt - 2} ${w},${hgt - 2}`, style: `stroke:${color({ tone: t }, 0)}` }));
}

function legend(items: { name: string; c: string; dash?: boolean }[]) {
  return h('div', { class: 'fp-chart-legend' }, ...items.filter((s) => s.name).map((s) => h('span', {}, h('i', { class: 'fp-chart-key', style: `background:${s.c}` }), s.name)));
}

/** A smooth path through points (Catmull-Rom as Béziers). */
function smoothPath(pts: [number, number][]): string {
  if (pts.length < 3) return `M${pts.map((p) => p.join(',')).join(' L')}`;
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

export function drawChart(el: HTMLElement, spec: ChartSpec, height?: number, onPoint?: (i: number, x: string) => void): () => void {
  el.replaceChildren();
  el.setAttribute('role', 'img');
  if (spec.type === 'donut') return drawDonut(el, spec), () => {};
  if (spec.type === 'meter') return drawMeter(el, spec), () => {};
  if (spec.type === 'spark') return el.append(spark(spec.series[0]?.values ?? [], spec.series[0]?.tone ?? spec.tone, 120, height ?? 28)), () => {};
  const H = height ?? 160;
  const n = Math.max(spec.x.length, ...spec.series.map((s) => s.values.length), 1);
  const stacked = spec.type === 'stacked';
  const totals = Array.from({ length: n }, (_, i) => spec.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const top = spec.max ?? niceMax(Math.max(...(stacked ? totals : spec.series.flatMap((s) => s.values.filter((v): v is number => v !== null))), ...spec.lines.map((l) => l.value), 0));
  el.setAttribute('aria-label', el.getAttribute('aria-label') || `${spec.type} chart of ${spec.series.map((s) => s.name).filter(Boolean).join(', ') || 'values'}`);
  if (spec.legend) el.append(legend(spec.series.map((s, i) => ({ name: s.name, c: color(s, i) }))));
  const W = 600;
  const plot = svg('svg', { class: 'fp-chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', height: H });
  if (spec.grid) for (let g = 0; g <= 4; g++) plot.append(svg('line', { x1: 0, x2: W, y1: (H * g) / 4, y2: (H * g) / 4, class: 'fp-chart-grid' }));
  const y = (v: number) => H - (Math.max(0, Math.min(v, top)) / top) * H;
  const xAt = (i: number) => (spec.type === 'bar' || stacked ? ((i + 0.5) / n) * W : n > 1 ? (i / (n - 1)) * W : W / 2);
  if (spec.mark) plot.append(svg('rect', { x: xAt(spec.mark[0]), y: 0, width: Math.max(2, xAt(spec.mark[1]) - xAt(spec.mark[0])), height: H, class: 'fp-chart-mark' }));
  if (spec.type === 'line' || spec.type === 'area') {
    spec.series.forEach((s, i) => {
      // A gap (null) breaks the line.
      const runs: string[][] = [[]];
      s.values.forEach((v, j) => (v === null ? runs.push([]) : runs[runs.length - 1].push(`${xAt(j).toFixed(1)},${y(v).toFixed(1)}`)));
      for (const r of runs.filter((r) => r.length)) {
        const pts = r.map((p) => p.split(',').map(Number) as [number, number]);
        const line = spec.smooth ? smoothPath(pts) : `M${r.join(' L')}`;
        if (spec.type === 'area') plot.append(svg('path', { d: `${line} L${pts[pts.length - 1][0]},${H} L${pts[0][0]},${H} Z`, style: `fill:${color(s, i)}`, class: 'fp-chart-area' }));
        plot.append(svg('path', { d: line, style: `stroke:${color(s, i)}`, class: 'fp-chart-line', 'vector-effect': 'non-scaling-stroke' }));
      }
    });
  } else {
    const slot = W / n;
    const groups = stacked ? 1 : Math.max(1, spec.series.length);
    const bw = Math.max(1, (slot * 0.7) / groups);
    for (let j = 0; j < n; j++) {
      let base = 0;
      spec.series.forEach((s, i) => {
        const v = s.values[j] ?? 0;
        const x = stacked ? j * slot + slot * 0.15 : j * slot + slot * 0.15 + i * bw;
        const y1 = y(base + v);
        const y0 = y(base);
        plot.append(svg('rect', { x, y: y1, width: stacked ? slot * 0.7 : bw - 1, height: Math.max(0, y0 - y1), style: `fill:${color(s, i)}`, class: 'fp-chart-bar' }));
        if (stacked) base += v;
      });
    }
  }
  // Lines across: a limit, a target.
  for (const l of spec.lines) {
    plot.append(svg('line', { x1: 0, x2: W, y1: y(l.value), y2: y(l.value), class: 'fp-chart-limit', style: `stroke:${color({ tone: l.tone ?? 'warn' }, 0)}`, 'vector-effect': 'non-scaling-stroke' }));
  }
  const ticks = [top, (top * 3) / 4, top / 2, top / 4, 0];
  // The labels sit at their own heights (on the grid lines), so the column is as wide as the longest.
  const axisW = Math.max(28, Math.ceil(Math.max(...ticks.map((v) => fmt(v).length)) * 6.4));
  const axisY = h('div', { class: 'fp-chart-y', style: `height:${H}px;width:${axisW}px` }, ...ticks.map((v) => h('span', { style: `top:${(y(v) / H) * 100}%` }, fmt(v))));
  const hover = h('div', { class: 'fp-chart-hover', hidden: true });
  const cursor = h('div', { class: 'fp-chart-cursor', hidden: true });
  const limits = spec.lines.filter((l) => l.label).map((l) => h('span', { class: 'fp-chart-limit-label', style: `top:${(y(l.value) / H) * 100}%;color:${color({ tone: l.tone ?? 'warn' }, 0)}` }, l.label));
  const area = h('div', { class: `fp-chart-area-box${onPoint ? ' clickable' : ''}`, style: `height:${H}px` }, plot, ...limits, cursor, hover);
  if (onPoint)
    area.addEventListener('click', (e) => {
      const r = area.getBoundingClientRect();
      if (!r.width) return;
      const fx = ((e.clientX - r.left) / r.width) * W;
      const i = spec.type === 'bar' || stacked ? Math.floor((fx / W) * n) : Math.round((fx / W) * (n - 1));
      if (i >= 0 && i < n) {
        e.stopPropagation();
        onPoint(i, spec.x[i] ?? String(i + 1));
      }
    });
  el.append(h('div', { class: 'fp-chart-body' }, axisY, area));
  // Labels under: evenly, at most about 8, and as many as the width has room for (one each 56 px or so).
  if (spec.x.length) {
    const room = area.clientWidth ? Math.max(2, Math.floor(area.clientWidth / 56)) : 8;
    const step = Math.max(1, Math.ceil(spec.x.length / Math.min(8, room)));
    const labels = spec.x.map((l, i) => (i % step === 0 ? h('span', { style: `left:${(xAt(i) / W) * 100}%` }, l) : null)).filter(Boolean) as HTMLElement[];
    el.append(h('div', { class: 'fp-chart-x', style: `margin-left:${axisW + 6}px` }, ...labels));
  }
  const onMove = (e: MouseEvent) => {
    const r = area.getBoundingClientRect();
    if (!r.width) return;
    const fx = ((e.clientX - r.left) / r.width) * W;
    const i = spec.type === 'bar' || stacked ? Math.floor((fx / W) * n) : Math.round((fx / W) * (n - 1));
    if (i < 0 || i >= n) return;
    cursor.hidden = false;
    cursor.style.left = `${(xAt(i) / W) * 100}%`;
    hover.hidden = false;
    hover.replaceChildren(
      h('b', {}, spec.x[i] ?? String(i + 1)),
      ...spec.series.map((s, k) => h('span', {}, h('i', { class: 'fp-chart-key', style: `background:${color(s, k)}` }), `${s.name ? `${s.name} ` : ''}${fmt(s.values[i], spec.unit)}`)),
      ...(stacked && spec.series.length > 1 ? [h('span', { class: 'fp-muted' }, `Total ${fmt(totals[i], spec.unit)}`)] : []),
    );
    const left = (xAt(i) / W) * r.width;
    hover.style.left = `${Math.min(left + 12, r.width - hover.offsetWidth - 4)}px`;
    hover.style.top = '6px';
  };
  const onLeave = () => {
    hover.hidden = true;
    cursor.hidden = true;
  };
  area.addEventListener('mousemove', onMove);
  area.addEventListener('mouseleave', onLeave);
  return () => {
    area.removeEventListener('mousemove', onMove);
    area.removeEventListener('mouseleave', onLeave);
  };
}

function drawDonut(el: HTMLElement, spec: ChartSpec) {
  const parts = spec.parts.length ? spec.parts : [{ name: spec.label ?? '', value: spec.value ?? 0, tone: spec.tone }];
  const max = spec.max ?? (spec.parts.length ? parts.reduce((s, p) => s + p.value, 0) : 100);
  const r = 30;
  const C = 2 * Math.PI * r;
  const ring = svg('svg', { class: 'fp-donut', width: 76, height: 76, viewBox: '0 0 76 76', 'aria-hidden': 'true' }, svg('circle', { cx: 38, cy: 38, r, class: 'fp-donut-track' }));
  let at = 0;
  parts.forEach((p, i) => {
    const len = max > 0 ? (Math.min(p.value, max) / max) * C : 0;
    ring.append(svg('circle', { cx: 38, cy: 38, r, class: 'fp-donut-part', style: `stroke:${color(p, i)}`, 'stroke-dasharray': `${len.toFixed(1)} ${C.toFixed(1)}`, 'stroke-dashoffset': (-at).toFixed(1), transform: 'rotate(-90 38 38)' }));
    at += len;
  });
  const pct = max > 0 && !spec.parts.length ? Math.round(((spec.value ?? 0) / max) * 100) : null;
  const center = svg('text', { x: 38, y: 42, 'text-anchor': 'middle', class: 'fp-donut-text' });
  center.textContent = pct !== null ? `${pct}%` : fmt(parts.reduce((s, p) => s + p.value, 0));
  ring.append(center);
  el.setAttribute('aria-label', `${spec.label ?? 'Donut'}: ${center.textContent}${spec.sub ? `, ${spec.sub}` : ''}`);
  el.classList.add('fp-chart-donut');
  el.append(ring, h('div', { class: 'fp-donut-words' }, spec.label ? h('b', {}, spec.label) : null, spec.sub ? h('span', {}, spec.sub) : null, spec.parts.length ? legend(spec.parts.map((p, i) => ({ name: `${p.name} ${fmt(p.value, spec.unit)}`, c: color(p, i) }))) : null));
}

function drawMeter(el: HTMLElement, spec: ChartSpec) {
  const parts = spec.parts.length ? spec.parts : [{ name: spec.label ?? '', value: spec.value ?? 0, tone: spec.tone }];
  const used = parts.reduce((s, p) => s + p.value, 0);
  const max = spec.max ?? (spec.parts.length ? used : 100);
  el.classList.add('fp-chart-meter');
  el.setAttribute('aria-label', `${spec.label ?? 'Meter'}: ${fmt(used, spec.unit)} of ${fmt(max, spec.unit)}`);
  const bar = h('div', { class: 'fp-meter' }, ...parts.map((p, i) => h('span', { style: `width:${max > 0 ? Math.min(100, (p.value / max) * 100) : 0}%;background:${spec.parts.length ? color(p, i) : color({ tone: p.tone ?? 'brand' }, 0)}`, title: `${p.name}: ${fmt(p.value, spec.unit)}` })));
  el.append(h('div', { class: 'fp-meter-head' }, h('span', {}, spec.label ?? ''), h('span', { class: 'fp-muted' }, `${fmt(used, spec.unit)} of ${fmt(max, spec.unit)}`)), bar);
  if (spec.parts.length > 1) el.append(legend(spec.parts.map((p, i) => ({ name: `${p.name} ${fmt(p.value, spec.unit)}`, c: color(p, i) }))));
}
