/**
 * The kit gallery's Theme page: a plugin's look from a few tokens (its colour, corners, density, text size, the
 * charts' colours), shown on a panel made of many parts, and the <style> to put in its HTML.
 */
import { useMemo, useState } from 'react';
import { Copy, RotateCcw } from 'lucide-react';
import { KitPreview } from './KitPreview';
import { accentStyle } from './panelMarkup';
import { useToastStore } from '../../stores/toastStore';

const GREEN = '#00b857';
const PALETTE = ['#00b857', '#0891b2', '#a78bfa', '#eab308', '#f472b6', '#94a3b8'];
const ACCENTS = [
  ['FilePilot', GREEN],
  ['Blue', '#3b82f6'],
  ['Violet', '#8b5cf6'],
  ['Red', '#dc382c'],
  ['Orange', '#f97316'],
  ['Teal', '#14b8a6'],
] as const;
type Density = 'compact' | 'default' | 'comfortable';

/** The <style> a plugin puts first in its panel's HTML for this look (only what differs from FilePilot's). */
export function themeStyle(t: { accent: string; radius: number; density: Density; fontSize: number; palette: string[] }): string {
  const v: string[] = [];
  if (t.accent.toLowerCase() !== GREEN) {
    const a = accentStyle(t.accent);
    if (a) v.push(`--fp-brand: ${t.accent};`, `--fp-on-brand: ${a['--fp-accent-on']};`, `--fp-selected: ${a['--fp-accent-selected']};`);
  }
  if (t.radius !== 8) v.push(`--fp-radius: ${t.radius}px;`, `--fp-radius-md: ${t.radius + 2}px;`, `--fp-radius-lg: ${t.radius + 4}px;`);
  if (t.density === 'compact') v.push('--fp-control-h: 26px;', '--fp-control-h-sm: 21px;', '--fp-row-h: 22px;', '--fp-pad: 8px;', '--fp-gap: 8px;');
  if (t.density === 'comfortable') v.push('--fp-control-h: 34px;', '--fp-control-h-sm: 28px;', '--fp-row-h: 30px;', '--fp-pad: 16px;', '--fp-gap: 16px;');
  if (t.fontSize !== 12.5) v.push(`--fp-font-size: ${t.fontSize}px;`);
  t.palette.forEach((c, i) => c.toLowerCase() !== PALETTE[i] && v.push(`--fp-chart-${i + 1}: ${c};`));
  return v.length ? `<style>\n  :host {\n    ${v.join('\n    ')}\n  }\n</style>` : '';
}

const SAMPLE = `<div class="fp-between"><h1>Uptime checks</h1><div class="fp-row"><fp-segmented name="p" value="24h">24h:24 hours,7d:7 days</fp-segmented><button class="icon quiet" data-menu="m" aria-label="More"><i data-icon="Ellipsis"></i></button></div></div>
<div class="fp-grid"><div class="fp-stat"><span class="fp-stat-value">99.62% <fp-spark values="9,9,8,9,9,9,9,9" tone="brand"></fp-spark></span><span class="fp-stat-label">Up, 30 days</span></div><div class="fp-stat"><span class="fp-stat-value">182 ms</span><span class="fp-stat-label">Median now</span></div></div>
<div class="fp-row nowrap" style="align-items:flex-start">
  <div class="fp-card" style="flex:0 0 220px"><div class="fp-card-title"><span class="fp-tile"><i data-icon="Activity"></i></span>Checks</div><fp-tree data-tree="t" data-open="web" data-action="open"></fp-tree></div>
  <div class="fp-card" style="flex:1"><fp-chart data-chart="c" data-height="110"></fp-chart></div>
</div>
<div class="fp-card"><div class="fp-row"><label class="fp-field" style="flex:1"><span>Address</span><input name="url" value="https://status.example.com"></label><label class="fp-field" style="width:120px"><span>Every</span><select name="every"><option>5 minutes</option></select></label></div>
<div class="fp-row"><label class="fp-check"><input type="checkbox" name="alert" checked> Alert me when slow</label><span class="fp-spacer"></span><span class="fp-badge ok">Up</span><span class="fp-badge warn">Slow</span><button class="quiet" data-action="cancel">Cancel</button><button class="primary" data-action="save">Save</button></div></div>
<fp-menu id="m"><button data-action="check" data-icon="RefreshCw">Check now</button><button data-action="alert" aria-checked="true">Alert me when slow</button><hr><button class="danger" data-action="remove" data-icon="Trash2">Remove…</button></fp-menu>`;

const times = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
const DATA = {
  trees: { t: [{ id: 'web', label: 'Websites', icon: 'Globe', children: [{ id: 'shop', label: 'shop.example.com', tone: 'ok', icon: 'CircleCheck' }, { id: 'status', label: 'status.example.com', tone: 'warn', icon: 'TriangleAlert', badge: 'slow' }] }, { id: 'ports', label: 'Server ports', icon: 'Server', count: 3, children: [] }] },
  charts: { c: { type: 'area', smooth: true, x: times, unit: 'ms', series: [{ name: 'Median', values: times.map((_, i) => 160 + 40 * Math.sin(i / 3)) }, { name: '95th', values: times.map((_, i) => 230 + 50 * Math.cos(i / 4)) }], lines: [{ value: 300, label: 'Slow', tone: 'warn' }] } },
};

export function ThemeDesigner() {
  const [accent, setAccent] = useState(GREEN);
  const [radius, setRadius] = useState(8);
  const [density, setDensity] = useState<Density>('default');
  const [fontSize, setFontSize] = useState(12.5);
  const [palette, setPalette] = useState<string[]>(PALETTE);
  const [said, setSaid] = useState('');
  const style = useMemo(() => themeStyle({ accent, radius, density, fontSize, palette }), [accent, radius, density, fontSize, palette]);
  const manifest = accent.toLowerCase() !== GREEN ? `// manifest.json, for its panels and its icon in FilePilot:\n"accent": "${accent}"\n\n` : '';
  const code = style || manifest ? `${manifest}${style ? `// First in your panel’s HTML:\n${style}` : ''}` : '// FilePilot’s own look: nothing to add.';
  const reset = () => {
    setAccent(GREEN);
    setRadius(8);
    setDensity('default');
    setFontSize(12.5);
    setPalette(PALETTE);
  };
  const label = 'text-[11px] font-semibold text-text-secondary';
  return (
    <div className="grid gap-4 @4xl:grid-cols-[260px_minmax(0,1fr)] items-start">
      <div className="rounded-lg border border-border bg-surface-2 p-3 space-y-4">
        <div className="flex items-center justify-between">
          <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">Tokens</p>
          <button type="button" onClick={reset} className="h-6 px-2 inline-flex items-center gap-1 rounded-md border-none bg-transparent hover:bg-surface-hover text-[11px] font-semibold text-text-secondary cursor-pointer">
            <RotateCcw size={11} /> FilePilot’s
          </button>
        </div>
        <div className="space-y-1.5">
          <span className={label}>Your colour</span>
          <div className="flex flex-wrap gap-1.5 items-center">
            {ACCENTS.map(([name, c]) => (
              <button key={c} type="button" title={name} aria-label={name} aria-pressed={accent.toLowerCase() === c} onClick={() => setAccent(c)} className={`w-6 h-6 rounded-full border-2 cursor-pointer ${accent.toLowerCase() === c ? 'border-text-primary' : 'border-transparent'}`} style={{ background: c }} />
            ))}
            <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} aria-label="Another colour" className="w-7 h-7 p-0 border-none bg-transparent cursor-pointer" />
          </div>
        </div>
        <label className="block space-y-1">
          <span className={`${label} flex justify-between`}>
            Corners <span className="text-text-muted font-normal">{radius} px</span>
          </span>
          <input type="range" min={0} max={16} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="w-full accent-brand-500" />
        </label>
        <div className="space-y-1">
          <span className={label}>Density</span>
          <div role="radiogroup" aria-label="Density" className="flex p-0.5 rounded-md border border-border bg-surface-1">
            {(['compact', 'default', 'comfortable'] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={density === d} onClick={() => setDensity(d)} className={`flex-1 h-6 rounded border-none text-[11px] font-semibold cursor-pointer ${density === d ? 'bg-surface-hover text-text-primary' : 'bg-transparent text-text-muted'}`}>
                {d === 'compact' ? 'Compact' : d === 'default' ? 'Default' : 'Roomy'}
              </button>
            ))}
          </div>
        </div>
        <label className="block space-y-1">
          <span className={`${label} flex justify-between`}>
            Text <span className="text-text-muted font-normal">{fontSize} px</span>
          </span>
          <input type="range" min={11.5} max={14} step={0.5} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="w-full accent-brand-500" />
        </label>
        <div className="space-y-1.5">
          <span className={label}>Charts’ colours</span>
          <div className="flex gap-1.5">
            {palette.map((c, i) => (
              <input key={i} type="color" value={c} aria-label={`Chart colour ${i + 1}`} onChange={(e) => setPalette((p) => p.map((x, k) => (k === i ? e.target.value : x)))} className="w-7 h-7 p-0 border-none bg-transparent cursor-pointer" />
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-3 min-w-0">
        <KitPreview html={`${style}${SAMPLE}`} data={DATA} onAction={setSaid} />
        <div className="font-mono text-[10.5px] text-text-secondary bg-surface-2 border border-border rounded-md px-2.5 py-1.5 break-all min-h-[28px]">{said || 'Everything here works: click, choose, open the menu.'}</div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">Your look</p>
            <button
              type="button"
              onClick={() => navigator.clipboard?.writeText(code).then(() => useToastStore.getState().addToast('Copied', 'success', 1500), () => {})}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md border border-border bg-surface-2 hover:bg-surface-hover text-[11.5px] font-semibold text-text-primary cursor-pointer"
            >
              <Copy size={12} /> Copy
            </button>
          </div>
          <pre className="m-0 p-3 rounded-lg border border-border bg-surface-2 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre-wrap">{code}</pre>
        </div>
      </div>
    </div>
  );
}
