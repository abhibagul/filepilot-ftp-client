import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { SHORTCUT_GROUPS, type Shortcut, type ShortcutGroup } from '../../../lib/shortcuts';
import { shortcutKeys } from '../../../lib/pluginShortcuts';
import { usePluginShortcuts } from '../../plugins/PluginShortcuts';
import { settingsCard } from './PreferencesCards';

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((k, i) => (
        <kbd
          key={i}
          className="min-w-[22px] text-center px-1.5 py-0.5 rounded-md bg-surface-1 border border-border border-b-2 text-[11px] font-semibold font-mono text-text-primary"
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function spoken(keys: string[]) {
  return keys.join(' plus ');
}

/** Every keyboard shortcut, with a search box. */
export function ShortcutList({ autoFocusSearch = false, headingLevel = 4 }: { autoFocusSearch?: boolean; headingLevel?: 3 | 4 }) {
  const Heading = headingLevel === 3 ? 'h3' : 'h4';
  const [query, setQuery] = useState('');
  // Plugins' shortcuts that work, after FilePilot's own.
  const pluginShortcuts = usePluginShortcuts();
  const all = useMemo<ShortcutGroup[]>(() => {
    const live = pluginShortcuts.filter((s) => s.combo && !s.taken);
    if (!live.length) return SHORTCUT_GROUPS;
    return [...SHORTCUT_GROUPS, { title: 'Plugins', items: live.map((s) => ({ keys: shortcutKeys(s.combo as string), desc: `${s.kind === 'panel' ? `Show ${s.title}` : s.title} (${s.pluginName})` })) }];
  }, [pluginShortcuts]);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    const match = (s: Shortcut) =>
      s.desc.toLowerCase().includes(q) || [...s.keys, ...(s.alt ?? [])].join(' ').toLowerCase().includes(q);
    return all.map((g) => ({ ...g, items: g.items.filter(match) })).filter((g) => g.items.length > 0);
  }, [query, all]);

  return (
    <div className="space-y-5">
      <label className="relative block">
        <span className="sr-only">Find a shortcut</span>
        <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a shortcut, e.g. “rename” or “F2”"
          autoFocus={autoFocusSearch}
          className="w-full h-9 pl-8 pr-3 rounded-xl bg-surface-1 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
        />
      </label>

      {groups.length === 0 && <p className="text-[11px] text-text-muted px-1">No shortcut matches “{query}”.</p>}

      {groups.map((g) => (
        <section key={g.title} className="space-y-2" aria-labelledby={`keys-${slug(g.title)}`}>
          <Heading id={`keys-${slug(g.title)}`} className="text-[11px] font-bold uppercase tracking-wider text-text-muted px-1">
            {g.title}
          </Heading>
          <ul className={`${settingsCard} !space-y-0 !p-0 divide-y divide-border`}>
            {g.items.map((s) => (
              <li key={s.desc} className="flex items-center justify-between gap-4 px-4 py-2.5">
                <span className="text-xs text-text-primary">{s.desc}</span>
                <span className="sr-only">{spoken(s.keys) + (s.alt ? `, or ${spoken(s.alt)}` : '')}</span>
                <span className="flex items-center gap-2 shrink-0" aria-hidden>
                  <Keys keys={s.keys} />
                  {s.alt && (
                    <>
                      <span className="text-[10px] text-text-muted" aria-hidden>
                        or
                      </span>
                      <Keys keys={s.alt} />
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function KeyboardTab() {
  return (
    <div className="space-y-6 text-left">
      <div className={`${settingsCard} text-[11px] text-text-secondary leading-relaxed`}>
        <p>
          Everything in FilePilot works with the keyboard. <Keys keys={['Tab']} /> moves between controls,{' '}
          <Keys keys={['F6']} /> between the parts of the window, and the arrow keys inside lists, tabs and menus.{' '}
          <Keys keys={['Shift', 'F10']} /> opens the menu you would get with a right-click.
        </p>
      </div>
      <ShortcutList />
    </div>
  );
}
