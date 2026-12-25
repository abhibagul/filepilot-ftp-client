/**
 * The inspector on a plugin's page: every call it makes to FilePilot and everything FilePilot asks of it, with
 * how long each took; a call that failed says why (a missing permission names it) and where in the plugin's code
 * it was made. Recorded while this is open (always for plugins being developed).
 */
import { useEffect, useMemo, useState } from 'react';
import { CircleX, Copy, Pause, Play, Eraser, Search, MousePointerClick, Code2, Plug, Workflow, Bell, LayoutPanelLeft, Server, type LucideIcon } from 'lucide-react';
import { inspecting } from '../../stores/pluginStore';
import { useInspector, type InspectEntry, type InspectKind } from '../../lib/pluginInspector';
import { useToastStore } from '../../stores/toastStore';

const SLOW_MS = 1000;
const KIND_ICON: Record<InspectKind, LucideIcon> = { call: Code2, ctx: Code2, panel: LayoutPanelLeft, step: Workflow, command: MousePointerClick, event: Bell, connection: Server, other: Plug };
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'failed', label: 'Failed' },
  { id: 'slow', label: 'Slow' },
  { id: 'panels', label: 'Panels' },
  { id: 'network', label: 'Network' },
  { id: 'steps', label: 'Steps and commands' },
] as const;
type Filter = (typeof FILTERS)[number]['id'];

const matches = (e: InspectEntry, f: Filter) =>
  f === 'all' ||
  (f === 'failed' && e.ok === false) ||
  (f === 'slow' && (e.ms ?? 0) >= SLOW_MS) ||
  (f === 'panels' && e.kind === 'panel') ||
  (f === 'network' && /^(net|http|mongo|db)/.test(e.name)) ||
  (f === 'steps' && (e.kind === 'step' || e.kind === 'command'));

const time = (ms: number) => {
  const d = new Date(ms);
  return `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const took = (ms: number | null) => (ms === null ? '…' : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`);

export function PluginInspector({ pluginId, pluginName }: { pluginId: string; pluginName: string }) {
  useEffect(() => {
    inspecting(pluginId, true);
    return () => inspecting(pluginId, false);
  }, [pluginId]);
  const entries = useInspector((s) => s.entries[pluginId]) ?? [];
  const paused = useInspector((s) => !!s.paused[pluginId]);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    return entries.filter((e) => matches(e, filter) && (!words || `${e.name} ${e.summary} ${e.error ?? ''}`.toLowerCase().includes(words))).slice().reverse();
  }, [entries, filter, q]);
  const pick = entries.find((e) => e.seq === chosen) ?? null;

  const minuteAgo = Date.now() - 60_000;
  const perMinute = entries.filter((e) => e.at >= minuteAgo).length;
  const failed = entries.filter((e) => e.ok === false).length;
  const slowest = entries.reduce<InspectEntry | null>((m, e) => ((e.ms ?? 0) > (m?.ms ?? -1) ? e : m), null);
  const lastRender = [...entries].reverse().find((e) => e.name === 'panel_render' && e.ms !== null);
  const count = (f: Filter) => entries.filter((e) => matches(e, f)).length;

  const copy = (text: string) =>
    navigator.clipboard?.writeText(text).then(
      () => useToastStore.getState().addToast('Copied', 'success', 1500),
      () => {},
    );

  const tile = (value: string, label: string, tone?: 'error' | 'warn') => (
    <div className="flex-1 min-w-[120px] rounded-lg border border-border bg-surface-1 px-3 py-2">
      <div className={`text-[15px] font-bold tabular-nums ${tone === 'error' ? 'text-accent-red' : tone === 'warn' ? 'text-accent-amber' : 'text-text-primary'}`}>{value}</div>
      <div className="text-[11px] text-text-muted truncate">{label}</div>
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {tile(String(perMinute), 'calls in the last minute')}
        {tile(String(failed), 'refused or failed', failed ? 'error' : undefined)}
        {tile(slowest?.ms != null ? took(slowest.ms) : '—', slowest ? `slowest: ${slowest.name}` : 'slowest', (slowest?.ms ?? 0) >= SLOW_MS ? 'warn' : undefined)}
        {tile(lastRender ? took(lastRender.ms) : '—', 'last panel drawn')}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`inline-flex items-center gap-1.5 mr-1 text-[11.5px] font-semibold ${paused ? 'text-text-muted' : 'text-accent-red'}`}>
          <span className={`w-2 h-2 rounded-full ${paused ? 'bg-text-muted' : 'bg-accent-red'}`} />
          {paused ? 'Paused' : 'Recording'}
        </span>
        <button type="button" onClick={() => useInspector.getState().setPaused(pluginId, !paused)} aria-label={paused ? 'Record again' : 'Pause'} title={paused ? 'Record again' : 'Pause'} className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary cursor-pointer">
          {paused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <button type="button" onClick={() => useInspector.getState().clear(pluginId)} className="h-7 px-2 inline-flex items-center gap-1 rounded-md border-none bg-transparent hover:bg-surface-hover text-[11.5px] font-semibold text-text-secondary cursor-pointer">
          <Eraser size={12} /> Clear
        </button>
        <span className="w-px h-4 bg-border mx-1" />
        {FILTERS.map((f) => {
          const n = f.id === 'all' ? 0 : count(f.id);
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`h-7 px-2.5 rounded-md text-[11.5px] font-semibold cursor-pointer border ${filter === f.id ? 'bg-surface-hover border-border-hover text-text-primary' : 'bg-transparent border-transparent hover:bg-surface-hover'} ${f.id === 'failed' && n ? 'text-accent-red' : f.id === 'slow' && n ? 'text-accent-amber' : filter === f.id ? '' : 'text-text-secondary'}`}
            >
              {f.label}
              {n ? ` · ${n}` : ''}
            </button>
          );
        })}
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 h-7 px-2 rounded-md border border-border bg-surface-1 text-text-muted w-48">
          <Search size={12} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a call" aria-label="Find a call" className="flex-1 min-w-0 bg-transparent border-none outline-none text-[11.5px] text-text-primary" />
        </label>
      </div>

      <div className={`grid gap-3 ${pick ? "@5xl:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
        <div className="rounded-lg border border-border bg-surface-1 overflow-auto max-h-[60vh]">
          {shown.length === 0 ? (
            <p className="m-0 p-6 text-center text-xs text-text-muted">
              {entries.length ? 'No call matches.' : `Nothing yet: use ${pluginName} (open its panel, run a command) and its calls show here.`}
            </p>
          ) : (
            <table className="w-full border-collapse text-[11.5px]">
              <thead className="sticky top-0 bg-surface-2">
                <tr className="text-left text-[10.5px] uppercase tracking-wide text-text-muted">
                  <th className="px-2.5 py-1.5 font-semibold">Time</th>
                  <th className="px-1 py-1.5" aria-label="Kind" />
                  <th className="px-2.5 py-1.5 font-semibold">Call</th>
                  <th className="px-2.5 py-1.5 font-semibold">With</th>
                  <th className="px-2.5 py-1.5 font-semibold text-right">Took</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const Icon = KIND_ICON[e.kind];
                  return (
                    <tr key={e.seq} onClick={() => setChosen(e.seq)} aria-selected={chosen === e.seq} className={`cursor-pointer border-t border-border ${chosen === e.seq ? 'bg-surface-4' : 'hover:bg-surface-hover'}`}>
                      <td className="px-2.5 py-1.5 font-mono text-[10.5px] text-text-muted whitespace-nowrap">{time(e.at)}</td>
                      <td className="px-1 py-1.5 text-text-secondary">
                        <Icon size={12} aria-label={e.kind} />
                      </td>
                      <td className="px-2.5 py-1.5 font-semibold text-text-primary whitespace-nowrap">{e.name}</td>
                      <td className="px-2.5 py-1.5 font-mono text-[10.5px] text-text-secondary max-w-[260px] truncate">{e.summary}</td>
                      <td className={`px-2.5 py-1.5 text-right whitespace-nowrap ${e.ok === false ? 'text-accent-red' : (e.ms ?? 0) >= SLOW_MS ? 'text-accent-amber' : 'text-text-secondary'}`}>
                        {e.ok === false ? (
                          <span className="inline-flex items-center gap-1">
                            <CircleX size={11} /> failed
                          </span>
                        ) : (
                          took(e.ms)
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {pick && (
          <aside aria-label="The call" className="rounded-lg border border-border bg-surface-2 p-3 space-y-2.5 min-w-0">
            <div className="flex items-center gap-2">
              {pick.ok === false && <CircleX size={15} className="text-accent-red shrink-0" />}
              <b className="flex-1 min-w-0 truncate text-[13px] text-text-primary">{pick.name}</b>
              <span className="text-[11px] text-text-muted">{took(pick.ms)}</span>
            </div>
            {pick.error && <div className="rounded-md border border-accent-red/35 bg-accent-red/10 px-2.5 py-2 text-xs text-text-primary break-words">{pick.error}</div>}
            <Block label="Arguments" text={pick.args} />
            {pick.result !== undefined && <Block label="Answer" text={pick.result} />}
            {pick.where?.length ? <Block label="Called from" text={pick.where.join('\n')} /> : null}
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => copy(JSON.stringify({ call: pick.name, args: safeParse(pick.args), ...(pick.error ? { error: pick.error } : { answer: pick.result }) }, null, 2))} className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11.5px] font-semibold text-text-primary cursor-pointer">
                <Copy size={12} /> Copy the call
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

const safeParse = (t: string) => {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};

function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="space-y-1">
      <div className="text-[10.5px] font-bold uppercase tracking-wide text-text-muted">{label}</div>
      <pre className="m-0 max-h-48 overflow-auto rounded-md border border-border bg-surface-1 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-text-primary whitespace-pre-wrap break-words">{pretty(text)}</pre>
    </div>
  );
}

const pretty = (t: string) => {
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
};
