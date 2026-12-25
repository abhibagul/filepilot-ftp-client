/**
 * What plugin commands show, drawn by FilePilot: the question a command asks
 * before it starts, a progress card with Stop while it runs, and the result
 * window at the end. Mounted once (AppShell).
 */
import { useEffect, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, ChevronRight, CircleAlert, CircleCheck, ExternalLink, Search, Square, TriangleAlert, X } from 'lucide-react';
import { usePluginStore } from '../../stores/pluginStore';
import { askProblems, fieldShown, finalValues, usePluginUi, type AskField, type AskValues, type PluginRun, type ResultStatus } from '../../lib/pluginUi';
import { Switch } from '../layout/settings/PreferencesCards';
import { PanelIcon, PluginTile, pluginIconName } from './PluginParts';
import { NewPluginDialog } from './NewPluginDialog';

const inputCls =
  'w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
const btn =
  'h-8 px-3.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';
const primary = 'h-8 px-4 rounded-lg border-none bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50';

/** The plugin's icon, as its page shows it. */
function PluginMark({ pluginId, size = 32 }: { pluginId: string; size?: number }) {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId));
  return <PluginTile icon={pluginIconName(plugin?.manifest)} image={plugin?.icon} size={size} />;
}

function useEscape(onEscape: () => void, on: boolean) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!on) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        ref.current();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [on]);
}

// ── The question before a command runs ───────────────────────────────────

type Change = (v: AskValues[string]) => void;

/** A "select" as tiles, each with its hint under the label. */
function ChoiceCards({ f, value, onChange }: { f: AskField; value: AskValues[string]; onChange: Change }) {
  const options = f.options ?? [];
  return (
    <div role="radiogroup" aria-label={f.label} className="grid gap-1.5 grid-cols-[repeat(auto-fill,minmax(118px,1fr))]">
      {options.map((o) => {
        const on = String(value) === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`relative text-left px-2.5 py-2 rounded-lg border cursor-pointer transition-colors min-w-0 ${
              on ? 'border-brand-500 bg-brand-500/10' : 'border-border bg-surface-2 hover:bg-surface-hover hover:border-border-hover'
            }`}
          >
            <span className={`block text-[12px] font-semibold leading-tight pr-4 ${on ? 'text-text-primary' : 'text-text-secondary'}`}>{o.label}</span>
            {o.hint && <span className="block mt-0.5 text-[11px] text-text-muted truncate">{o.hint}</span>}
            {on && <Check size={12} className="absolute top-2 right-2 text-brand-400" aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}

/** A "select" as a row of buttons, one pressed. */
function ChoiceButtons({ f, value, onChange }: { f: AskField; value: AskValues[string]; onChange: Change }) {
  return (
    <div role="radiogroup" aria-label={f.label} className="flex p-0.5 rounded-lg bg-surface-2 border border-border">
      {(f.options ?? []).map((o) => {
        const on = String(value) === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={o.hint}
            onClick={() => onChange(o.value)}
            className={`flex-1 min-w-0 h-7 px-2 rounded-md text-[12px] font-semibold truncate cursor-pointer border-none transition-colors ${
              on ? 'bg-surface-1 text-text-primary shadow-sm ring-1 ring-brand-500/60' : 'bg-transparent text-text-muted hover:text-text-primary'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function AskInput({ f, value, onChange, problem }: { f: AskField; value: AskValues[string]; onChange: Change; problem?: string }) {
  const id = `ask-${f.key}`;
  if (f.type === 'toggle') {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3 px-3 min-h-9 py-1.5 rounded-lg bg-surface-2 border border-border">
          <span className="text-[12px] font-semibold text-text-primary">{f.label}</span>
          <Switch checked={!!value} onChange={(on) => onChange(on)} label={f.label} />
        </div>
        {f.help && <p className="m-0 text-[11px] leading-snug text-text-muted">{f.help}</p>}
      </div>
    );
  }
  const control =
    f.type === 'select' && f.style === 'cards' ? (
      <ChoiceCards f={f} value={value} onChange={onChange} />
    ) : f.type === 'select' && f.style === 'buttons' ? (
      <ChoiceButtons f={f} value={value} onChange={onChange} />
    ) : f.type === 'select' ? (
      <select id={id} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} className={`${inputCls} cursor-pointer`}>
        {(f.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.hint ? `${o.label} (${o.hint})` : o.label}
          </option>
        ))}
      </select>
    ) : f.type === 'range' ? (
      <input
        id={id}
        type="range"
        value={Number(value ?? f.min ?? 0)}
        min={f.min}
        max={f.max}
        step={f.step}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-5 accent-[var(--color-brand-500)] cursor-pointer"
      />
    ) : f.type === 'textarea' ? (
      <textarea id={id} value={String(value ?? '')} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} rows={4} className={`${inputCls} h-auto py-2 resize-y`} />
    ) : (
      <div className="relative">
        <input
          id={id}
          type={f.type === 'number' ? 'number' : 'text'}
          value={String(value ?? '')}
          min={f.min}
          max={f.max}
          placeholder={f.placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputCls} ${f.unit ? 'pr-9' : ''} ${problem ? '!border-accent-red' : ''}`}
        />
        {f.unit && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-text-muted pointer-events-none">{f.unit}</span>}
      </div>
    );
  return (
    <div className="space-y-1.5 min-w-0">
      <label htmlFor={id} className="flex items-center justify-between gap-2 text-[12px] font-semibold text-text-secondary">
        <span>{f.label}</span>
        {problem ? (
          <span className="text-[11px] font-semibold text-accent-red">{problem}</span>
        ) : (
          f.type === 'range' && (
            <span className="text-[12px] font-bold text-text-primary tabular-nums">
              {String(value ?? '')}
              {f.unit ?? ''}
            </span>
          )
        )}
      </label>
      {control}
      {f.help && <p className="m-0 text-[11px] leading-snug text-text-muted">{f.help}</p>}
    </div>
  );
}

function AskDialog() {
  const ask = usePluginUi((s) => s.ask);
  const [values, setValues] = useState<AskValues>({});
  const [tried, setTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (ask) {
      setValues(ask.values);
      setTried(false);
      setMoreOpen(false);
    }
  }, [ask]);
  useEscape(() => ask?.resolve(null), !!ask);
  if (!ask) return null;
  const { form } = ask;
  const problems = askProblems(form, values);
  const shown = form.fields.filter((f) => fieldShown(form, f, values));
  const main = shown.filter((f) => !f.more);
  const more = shown.filter((f) => f.more);
  const submit = () => {
    setTried(true);
    if (Object.keys(problems).length) {
      if (more.some((f) => problems[f.key])) setMoreOpen(true);
      return;
    }
    ask.resolve(finalValues(form, values));
  };
  // A form that says how to lay itself out gets that; an older one: short fields side by side.
  const laidOut = form.fields.some((f) => f.half || f.style || f.more || f.showIf);
  const half = (f: AskField) => (laidOut ? !!f.half : f.type === 'number' || (f.type === 'select' && form.fields.length > 2));
  const grid = (fields: AskField[]) => (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4">
      {fields.map((f) => (
        <div key={f.key} className={half(f) ? '' : 'col-span-2'}>
          <AskInput f={f} value={values[f.key]} onChange={(v) => setValues((x) => ({ ...x, [f.key]: v }))} problem={tried ? problems[f.key] : undefined} />
        </div>
      ))}
    </div>
  );
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="plugin-ask-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => ask.resolve(null)} />
      <form
        className="relative w-full max-w-[480px] bg-surface-1 border border-border rounded-[14px] shadow-2xl text-left animate-scale-in"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-start gap-3 p-5 pb-4">
          <PluginMark pluginId={ask.pluginId} size={36} />
          <div className="min-w-0 flex-1">
            <h2 id="plugin-ask-title" className="m-0 text-sm font-bold text-text-primary break-words line-clamp-2">
              {form.title}
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-text-muted">{ask.pluginName}</p>
          </div>
          <button type="button" onClick={() => ask.resolve(null)} aria-label="Cancel" className="p-1 -mt-0.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer">
            <X size={15} />
          </button>
        </div>
        {form.facts && (
          <div className="mx-5 mb-4 flex flex-wrap gap-1.5">
            {form.facts.map((t, i) => (
              <span key={i} title={t} className={`max-w-full truncate px-2 h-6 inline-flex items-center rounded-md bg-surface-2 border border-border text-[11px] ${i === 0 ? 'font-semibold text-text-primary' : 'text-text-secondary'}`}>
                {t}
              </span>
            ))}
          </div>
        )}
        <div className="px-5 pb-5 space-y-4 max-h-[62vh] overflow-y-auto">
          {form.message && <p className="m-0 text-xs leading-relaxed text-text-secondary whitespace-pre-line">{form.message}</p>}
          {grid(main)}
          {more.length > 0 && (
            <div className="rounded-lg border border-border">
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((o) => !o)}
                className="w-full flex items-center gap-1.5 h-9 px-3 bg-transparent border-none cursor-pointer text-[12px] font-semibold text-text-secondary hover:text-text-primary"
              >
                <ChevronRight size={13} className={`transition-transform ${moreOpen ? 'rotate-90' : ''}`} aria-hidden />
                More options
                {!moreOpen && <span className="ml-auto text-[11px] font-normal text-text-muted truncate">{more.map((f) => f.label).join(' · ')}</span>}
              </button>
              {moreOpen && <div className="px-3 pb-3 pt-1">{grid(more)}</div>}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border bg-surface-2/60 rounded-b-[14px]">
          <button type="button" className={btn} onClick={() => ask.resolve(null)}>
            Cancel
          </button>
          <button type="submit" className={primary} autoFocus={form.fields.length === 0}>
            {form.submit}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Progress while a command runs ────────────────────────────────────────

function RunCard({ run }: { run: PluginRun }) {
  const pct = run.total ? Math.round((run.done / run.total) * 100) : null;
  return (
    <div role="status" aria-live="polite" className="w-80 rounded-xl border border-border bg-surface-1 shadow-xl p-3 text-left animate-scale-in">
      <div className="flex items-center gap-2.5">
        <PluginMark pluginId={run.pluginId} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-text-primary">{run.title}</div>
          <div className="truncate text-[11px] text-text-muted">{run.text || run.pluginName}</div>
        </div>
        <button
          type="button"
          onClick={() => usePluginUi.getState().stopRun(run.id)}
          disabled={run.stopped}
          title="Stop"
          className="shrink-0 h-7 px-2 rounded-md border border-border bg-surface-1 hover:bg-accent-red/10 hover:border-accent-red/40 hover:text-accent-red text-[11px] font-semibold text-text-secondary inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <Square size={10} className="fill-current" /> Stop
        </button>
      </div>
      <div className="mt-2.5 h-1.5 rounded-full bg-surface-2 overflow-hidden">
        {pct === null ? (
          <div className="h-full w-1/3 rounded-full bg-brand-500/80 animate-[fp-indeterminate_1.2s_ease-in-out_infinite]" />
        ) : (
          <div className="h-full rounded-full bg-brand-500 transition-[width] duration-200" style={{ width: `${pct}%` }} />
        )}
      </div>
      {run.total > 0 && (
        <div className="mt-1.5 flex justify-between text-[10.5px] text-text-muted tabular-nums">
          <span>
            {run.done} of {run.total}
          </span>
          <span>{pct}%</span>
        </div>
      )}
    </div>
  );
}

function RunCards() {
  // A card once the command says how far it got (quick commands show none).
  const runs = usePluginUi((s) => s.runs).filter((r) => r.total > 0 || r.done > 0 || r.text);
  if (!runs.length) return null;
  return (
    <div className="fixed right-4 bottom-12 z-[90] flex flex-col gap-2 items-end pointer-events-auto">
      {runs.map((r) => (
        <RunCard key={r.id} run={r} />
      ))}
    </div>
  );
}

// ── The result at the end ─────────────────────────────────────────────────

const STATUS_ICON: Record<ResultStatus, { icon: typeof CircleCheck; cls: string }> = {
  ok: { icon: CircleCheck, cls: 'text-accent-green' },
  warn: { icon: TriangleAlert, cls: 'text-amber-500' },
  error: { icon: CircleAlert, cls: 'text-accent-red' },
};

function ResultDialog() {
  const result = usePluginUi((s) => s.result);
  const close = () => usePluginUi.getState().closeResult();
  useEscape(close, !!result);
  if (!result) return null;
  const status = STATUS_ICON[result.status ?? 'ok'];
  const StatusIcon = status.icon;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="plugin-result-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={close} />
      <div className="relative w-full max-w-lg bg-surface-1 border border-border rounded-[14px] shadow-2xl text-left animate-scale-in">
        <div className="flex items-start gap-3 p-5 pb-3">
          <PluginMark pluginId={result.pluginId} size={36} />
          <div className="min-w-0 flex-1">
            <h2 id="plugin-result-title" className="m-0 text-sm font-bold text-text-primary flex items-center gap-1.5">
              <StatusIcon size={15} className={`${status.cls} shrink-0`} aria-hidden />
              <span className="truncate">{result.title ?? result.heading}</span>
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-text-muted">{result.pluginName}</p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer">
            <X size={15} />
          </button>
        </div>
        <div className="px-5 pb-5 space-y-3.5">
          {result.message && <p className="m-0 text-[13px] leading-relaxed text-text-secondary whitespace-pre-line">{result.message}</p>}
          {!!result.stats?.length && (
            <dl className="m-0 grid grid-cols-2 sm:grid-cols-3 gap-2">
              {result.stats.map((s, i) => (
                <div key={i} className="rounded-lg bg-surface-2 px-3 py-2 min-w-0">
                  <dd className="m-0 text-base font-bold text-text-primary tabular-nums truncate">{s.value}</dd>
                  <dt className="text-[11px] text-text-muted truncate">{s.label}</dt>
                </div>
              ))}
            </dl>
          )}
          {!!result.details?.length && (
            <ul className="m-0 p-0 list-none max-h-56 overflow-y-auto rounded-lg border border-border divide-y divide-border">
              {result.details.map((d, i) => {
                const s = d.status ? STATUS_ICON[d.status] : null;
                const Icon = s?.icon;
                return (
                  <li key={i} className="flex items-start gap-2 px-3 py-1.5 text-xs text-text-primary">
                    {Icon ? <Icon size={12} className={`${s!.cls} shrink-0 mt-0.5`} aria-hidden /> : <span className="w-3 shrink-0" />}
                    <span className="min-w-0 break-words">{d.text}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border bg-surface-2/60 rounded-b-[14px]">
          {result.link && (
            <button type="button" className={btn} onClick={() => openUrl(result.link!.url).catch(() => {})} title={result.link.url}>
              {result.link.label} <ExternalLink size={12} />
            </button>
          )}
          <button type="button" className={primary} onClick={close} autoFocus>
            OK
          </button>
        </div>
      </div>
    </div>
  );
}

// ── A quick pick (FilePilotAPI.ui.pick) ─────────────────────────────────

function PickDialog() {
  const pick = usePluginUi((s) => s.pick);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setQ('');
    setAt(0);
  }, [pick]);
  useEscape(() => pick?.resolve(null), !!pick);
  if (!pick) return null;
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = pick.items.filter((i) => words.every((w) => `${i.title} ${i.sub ?? ''}`.toLowerCase().includes(w))).slice(0, 200);
  const choose = (i: number) => shown[i] && pick.resolve(shown[i].id);
  const move = (d: number) => {
    const n = Math.max(0, Math.min(shown.length - 1, at + d));
    setAt(n);
    listRef.current?.querySelectorAll('[role="option"]')[n]?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div className="fixed inset-0 z-[9998] flex justify-center pt-[12vh] bg-black/40" onMouseDown={(e) => e.target === e.currentTarget && pick.resolve(null)}>
      <div role="dialog" aria-label={pick.placeholder} className="w-[min(520px,calc(100vw-32px))] h-fit max-h-[60vh] flex flex-col rounded-xl border border-border-hover bg-surface-3 shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 px-3 h-11 border-b border-border">
          <Search size={15} className="text-text-muted shrink-0" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(at);
              }
            }}
            placeholder={pick.placeholder}
            aria-label={pick.placeholder}
            role="combobox"
            aria-expanded="true"
            aria-controls="plugin-pick-list"
            className="flex-1 min-w-0 bg-transparent border-none outline-none text-[13px] text-text-primary placeholder:text-text-muted"
          />
          <span className="text-[11px] text-text-muted shrink-0">{pick.pluginName}</span>
        </div>
        <div ref={listRef} id="plugin-pick-list" role="listbox" className="overflow-y-auto p-1.5">
          {shown.length === 0 && <div className="p-4 text-center text-xs text-text-muted">Nothing matches</div>}
          {shown.map((it, i) => (
            <button
              key={`${it.id}-${i}`}
              type="button"
              role="option"
              aria-selected={i === at}
              onMouseEnter={() => setAt(i)}
              onClick={() => choose(i)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border-none text-left cursor-pointer ${i === at ? 'bg-surface-4' : 'bg-transparent hover:bg-surface-hover'}`}
            >
              {it.icon && <PanelIcon name={it.icon} size={15} />}
              <span className="flex-1 min-w-0 flex flex-col">
                <span className="text-[12.5px] font-semibold text-text-primary truncate">{it.title}</span>
                {it.sub && <span className="text-[11px] text-text-muted truncate">{it.sub}</span>}
              </span>
              {i === at && <span className="text-[10.5px] text-text-muted">Enter</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PluginUiHost() {
  // Marks plugins put on files (registerDecorations): watched from here, once.
  useEffect(() => {
    void import('../../lib/pluginFileMarks').then((m) => m.startFileMarks());
  }, []);
  return (
    <>
      <RunCards />
      <AskDialog />
      <PickDialog />
      <NewPluginDialog />
      <ResultDialog />
    </>
  );
}
