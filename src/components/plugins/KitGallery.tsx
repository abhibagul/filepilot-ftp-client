/**
 * The plugin kit's gallery (in the plugin guide's tab): each part and API on a page of its own, with a live
 * example to play with, switches for its options, what onAction gets, the code to copy and its attributes.
 */
import { useMemo, useState } from 'react';
import { Copy, FilePlus2, Search, MousePointerClick } from 'lucide-react';
import { KIT, KIT_GROUPS, type KitEntry } from './kitExamples';
import { KitPreview } from './KitPreview';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { askPerson, pickOne } from '../../lib/pluginUi';
import { showPluginToast } from '../../stores/pluginStore';
import { openNewPlugin } from './NewPluginDialog';
import { ThemeDesigner } from './ThemeDesigner';

const tryIt = async (run: NonNullable<KitEntry['tryIt']>[number]['run']) => {
  const say = (t: string) => useToastStore.getState().addToast(t, 'info', 4000);
  if (run === 'confirm') {
    const r = await useModalStore.getState().confirmWithCheckbox('Remove status.example.com?', 'Its 30 days of history go too.', { danger: true, confirmLabel: 'Remove', checkbox: { label: 'Remove its alerts as well', neutral: false }, source: 'Plugin kit' });
    say(`ui.confirm gave ${JSON.stringify(r)}`);
  } else if (run === 'toast') {
    showPluginToast('filepilot.kit', { title: 'mail.example.com is down', text: 'No answer for 4 minutes.', tone: 'error', actions: [{ id: 'open', label: 'Open it' }, { id: 'mute', label: 'Mute an hour' }] }, (id) => say(`ui.toast gave ${JSON.stringify(id)}`));
  } else if (run === 'pick') {
    const id = await pickOne('filepilot.kit', 'Plugin kit', {
      placeholder: 'Choose a server',
      items: [
        { id: 'web', title: 'prod-web', sub: 'deploy@203.0.113.7 · production', icon: 'Server' },
        { id: 'db', title: 'prod-db', sub: 'admin@203.0.113.9 · production', icon: 'Database' },
        { id: 'assets', title: 'prod-assets', sub: 'S3 · eu-west-1', icon: 'Cloud' },
      ],
    }).catch(() => null);
    say(`ui.pick gave ${JSON.stringify(id)}`);
  } else {
    const v = await askPerson('filepilot.kit', 'Plugin kit', { title: 'New check', fields: [{ key: 'url', label: 'Address', type: 'text', placeholder: 'https://status.example.com', required: true }, { key: 'every', label: 'Every', type: 'select', options: ['1 minute', '5 minutes', '1 hour'] }] }).catch(() => null);
    say(`ui.form gave ${JSON.stringify(v)}`);
  }
};

/** `start`: the page to open at (a part's or API's id). */
export function KitGallery({ start }: { start?: string } = {}) {
  const [id, setId] = useState(start && KIT.some((e) => e.id === start) ? start : KIT[0].id);
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Record<string, Record<string, boolean>>>({});
  const [width, setWidth] = useState<'side' | 'tab'>('tab');
  const [said, setSaid] = useState('');
  const entry = KIT.find((e) => e.id === id) ?? KIT[0];
  const o = useMemo(() => ({ ...Object.fromEntries((entry.options ?? []).map((x) => [x.key, !!x.on])), ...(opts[entry.id] ?? {}) }), [entry, opts]);
  const html = entry.html?.(o);
  const data = useMemo(() => entry.data?.(o), [entry, o]);
  const code = entry.js(o);
  const words = q.trim().toLowerCase();
  const shown = KIT.filter((e) => !words || `${e.title} ${e.text} ${e.group}`.toLowerCase().includes(words));

  const copy = () =>
    navigator.clipboard?.writeText(code).then(
      () => useToastStore.getState().addToast('Copied the code', 'success', 1500),
      () => {},
    );

  return (
    <div className="flex min-h-0 flex-1 rounded-xl border border-border bg-surface-1 overflow-hidden">
      <aside className="w-56 shrink-0 border-r border-border bg-surface-2 flex flex-col min-h-0">
        <div className="p-2.5 border-b border-border">
          <label className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-border bg-surface-1 text-text-muted">
            <Search size={13} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a part or API" aria-label="Find a part or API" className="flex-1 min-w-0 bg-transparent border-none outline-none text-xs text-text-primary" />
          </label>
        </div>
        <nav aria-label="Parts and APIs" className="flex-1 overflow-y-auto p-1.5">
          {KIT_GROUPS.map((g) => {
            const items = shown.filter((e) => e.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="mb-1">
                <p className="m-0 px-2.5 pt-2.5 pb-1 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">{g}</p>
                {items.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    aria-current={e.id === entry.id}
                    onClick={() => {
                      setId(e.id);
                      setSaid('');
                    }}
                    className={`w-full flex items-center justify-between gap-2 h-7 px-2.5 rounded-md border-none text-left text-[12.5px] cursor-pointer ${e.id === entry.id ? 'bg-surface-4 text-text-primary font-semibold' : 'bg-transparent text-text-secondary hover:bg-surface-hover'}`}
                  >
                    <span className="truncate">{e.title}</span>
                    {e.isNew && <span className="text-[9.5px] font-bold text-brand-500">NEW</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto p-5 space-y-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex-1 min-w-[240px] space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="m-0 text-[17px] font-bold text-text-primary">{entry.title}</h2>
              {entry.isNew && <span className="px-2 py-0.5 rounded-full bg-brand-500/15 text-brand-500 text-[10.5px] font-bold">FilePilot 0.9.1</span>}
            </div>
            <p className="m-0 text-[12.5px] text-text-secondary leading-relaxed max-w-3xl">{entry.text}</p>
          </div>
          <button type="button" onClick={copy} hidden={!!entry.custom} className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer">
            <Copy size={13} /> Copy the code
          </button>
          <button type="button" onClick={() => openNewPlugin('panel')} className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border-none bg-brand-500 hover:bg-brand-400 text-xs font-semibold text-white cursor-pointer">
            <FilePlus2 size={13} /> New plugin…
          </button>
        </div>

        {entry.custom === 'theme' && <ThemeDesigner />}

        {(html || entry.tryIt) && (
          <div className="flex flex-wrap gap-3 items-start">
            <div className="flex-1 min-w-[280px] space-y-2">
              <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">{html ? 'Live' : 'Try it'}</p>
              {html && (
                <div style={{ maxWidth: width === 'side' ? 300 : undefined }}>
                  <KitPreview html={html} data={data} height={entry.height} onAction={setSaid} />
                </div>
              )}
              {entry.tryIt && (
                <div className="flex flex-wrap gap-2">
                  {entry.tryIt.map((t) => (
                    <button key={t.label} type="button" onClick={() => void tryIt(t.run)} className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer">
                      <MousePointerClick size={13} /> {t.label}
                    </button>
                  ))}
                </div>
              )}
              {html && (
                <div className="font-mono text-[10.5px] text-text-secondary bg-surface-2 border border-border rounded-md px-2.5 py-1.5 break-all min-h-[28px]">
                  {said || 'Click, type or choose in the example: what onAction gets shows here.'}
                </div>
              )}
            </div>
            {html && (
              <div className="w-52 shrink-0 rounded-lg border border-border bg-surface-2 p-3 space-y-2.5">
                <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">Options</p>
                {(entry.options ?? []).map((x) => (
                  <label key={x.key} className="flex items-center justify-between gap-2 text-xs text-text-primary cursor-pointer">
                    {x.label}
                    <input type="checkbox" checked={!!o[x.key]} onChange={(e) => setOpts((s) => ({ ...s, [entry.id]: { ...(s[entry.id] ?? {}), [x.key]: e.target.checked } }))} className="accent-brand-500" />
                  </label>
                ))}
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold text-text-secondary">Width</span>
                  <div role="radiogroup" aria-label="Width" className="flex p-0.5 rounded-md border border-border bg-surface-1">
                    {(['side', 'tab'] as const).map((w) => (
                      <button key={w} type="button" role="radio" aria-checked={width === w} onClick={() => setWidth(w)} className={`flex-1 h-6 rounded border-none text-[11px] font-semibold cursor-pointer ${width === w ? 'bg-surface-hover text-text-primary' : 'bg-transparent text-text-muted'}`}>
                        {w === 'side' ? 'Side bar' : 'Tab'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {!entry.custom && (
        <div className="grid gap-4 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="space-y-1.5 min-w-0">
            <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">Code</p>
            <pre className="m-0 p-3 rounded-lg border border-border bg-surface-2 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre-wrap break-words">{code}</pre>
          </div>
          {entry.attrs && (
            <div className="space-y-1.5 min-w-0">
              <p className="m-0 text-[10.5px] font-bold uppercase tracking-wide text-text-muted">{entry.group === 'APIs' ? 'Calls' : 'Attributes'}</p>
              <table className="w-full border-collapse text-[11.5px]">
                <tbody>
                  {entry.attrs.map(([a, b]) => (
                    <tr key={a} className="border-b border-border align-top">
                      <td className="py-1.5 pr-3 font-mono text-[10.5px] text-brand-500 break-words">{a}</td>
                      <td className="py-1.5 text-text-secondary">{b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}
      </main>
    </div>
  );
}
