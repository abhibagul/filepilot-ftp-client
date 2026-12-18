/**
 * A plugin's page in a tab: a banner in the plugin's colour with what it is
 * and what you can do with it, then everything about it on one page, in
 * cards: About (its README), What it adds, Activity (its log); and beside
 * them Install, Settings, Permissions, Details and What's new.
 *
 * Plugins of the catalogue not installed yet get the same page: their README
 * and manifest come from their release zip, checked against the catalogue
 * (SHA-256) and read in memory.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Activity,
  AlertTriangle,
  BadgeCheck,
  BookOpen,
  Check,
  ChevronDown,
  CircleArrowUp,
  Copy,
  Download,
  ExternalLink,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp, pageKey } from '../../stores/pluginCatalogStore';
import { removePlugin } from '../../lib/pluginActions';
import { declaredPermissions } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { PluginSettingsForm, PluginTile, hueOf, pluginIconName } from './PluginParts';
import { FeatureGrid, PermissionList, featureCount } from './PluginFeatures';
import { Markdown } from './Markdown';

const showPanel = (pluginId: string, panelId: string) =>
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${pluginId}:${panelId}` }));

// ── Pieces ────────────────────────────────────────────────────────────────

function Card({
  icon: Icon,
  title,
  badge,
  action,
  children,
  className = '',
}: {
  icon: LucideIcon;
  title: string;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-border bg-surface-1 shadow-sm ${className}`}>
      <header className="flex items-center gap-2 px-4 pt-3.5 pb-2.5">
        <Icon size={14} className="text-text-muted shrink-0" aria-hidden />
        <h2 className="m-0 flex-1 text-[12px] font-bold text-text-primary">{title}</h2>
        {badge}
        {action}
      </header>
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

const countBadge = (n: number, tone: 'plain' | 'alert' = 'plain') =>
  n > 0 ? (
    <span className={`px-1.5 rounded-full text-[10px] font-bold ${tone === 'alert' ? 'bg-accent-red/15 text-accent-red' : 'bg-surface-2 text-text-secondary'}`}>{n}</span>
  ) : null;

/** Long text folds after a while, with "Show all". */
function Folding({ children, height = 380 }: { children: ReactNode; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > height + 40);
  }, [children, height]);
  return (
    <div className="relative">
      <div ref={ref} style={!open && long ? { maxHeight: height, overflow: 'hidden' } : undefined}>
        {children}
      </div>
      {long && !open && <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-surface-1 to-transparent pointer-events-none" />}
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="relative mt-2 inline-flex items-center gap-1 text-[12px] font-semibold text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer"
        >
          <ChevronDown size={13} className={open ? 'rotate-180' : ''} /> {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-2.5" aria-busy="true" aria-label="Loading">
      {[92, 78, 85, 60, 70].map((w, i) => (
        <div key={i} className="h-3 rounded bg-surface-2 animate-pulse" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title="Copy"
      onClick={() =>
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1200);
          })
          .catch(() => {})
      }
      className="inline-flex items-center gap-1.5 max-w-full font-mono text-[11px] text-text-primary bg-transparent border-none p-0 cursor-pointer hover:text-brand-400 text-left"
    >
      <span className="truncate">{text}</span>
      {done ? <Check size={11} className="text-accent-green shrink-0" /> : <Copy size={11} className="text-text-muted shrink-0" />}
    </button>
  );
}

/** What the plugin logged, newest last. */
function ActivityCard({ pluginId }: { pluginId: string }) {
  const lines = usePluginStore((s) => s.logs[pluginId]) ?? [];
  const errors = lines.filter((l) => l.level === 'error').length;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines.length]);
  return (
    <Card
      icon={Activity}
      title="Activity"
      badge={errors ? countBadge(errors, 'alert') : countBadge(lines.length)}
      action={
        lines.length > 0 && (
          <button
            type="button"
            onClick={() => usePluginStore.getState().clearLog(pluginId)}
            className="text-[11px] font-semibold text-text-muted hover:text-text-primary bg-transparent border-none p-0 cursor-pointer"
          >
            Clear
          </button>
        )
      }
    >
      {lines.length === 0 ? (
        <p className="m-0 text-[12px] text-text-muted">Nothing yet. What the plugin does, and why something failed, shows here.</p>
      ) : (
        <div ref={box} className="max-h-56 overflow-y-auto rounded-lg bg-surface-0 border border-border py-1.5 font-mono text-[11px]">
          {lines.slice(-200).map((l, i) => (
            <div key={i} className="flex gap-2.5 px-3 py-0.5 hover:bg-surface-hover">
              <span className="text-text-muted shrink-0">{new Date(l.at).toLocaleTimeString()}</span>
              <span
                className={`shrink-0 w-1.5 h-1.5 mt-[5px] rounded-full ${l.level === 'error' ? 'bg-accent-red' : l.level === 'warn' ? 'bg-amber-500' : 'bg-text-muted/50'}`}
                aria-label={l.level}
              />
              <span className={`min-w-0 break-words ${l.level === 'error' ? 'text-accent-red' : 'text-text-secondary'}`}>{l.message}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Fact({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'col-span-2' : ''}`}>
      <dt className="text-[10px] font-bold uppercase tracking-wider text-text-muted">{label}</dt>
      <dd className="m-0 mt-0.5 text-[12px] text-text-primary truncate">{children}</dd>
    </div>
  );
}

// ── The page ──────────────────────────────────────────────────────────────

export function PluginDetailsTabPane({ pluginId }: { pluginId: string }) {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId));
  const error = usePluginStore((s) => (plugin?.enabled ? s.loadErrors[pluginId] : undefined));
  // Lists are selected whole and filtered here: a new array from a selector re-renders forever.
  const allPanels = usePluginStore((s) => s.registeredPanels);
  const allSettings = usePluginStore((s) => s.registeredSettings);
  const catalog = usePluginCatalogStore((s) => s.catalog);
  const entry = catalog?.find((c) => c.id === pluginId);
  const busyId = usePluginCatalogStore((s) => s.busyId);
  const appVersion = usePluginCatalogStore((s) => s.appVersion);
  const pages = usePluginCatalogStore((s) => s.pages);

  const key = pageKey(pluginId);
  const page = pages[key];
  useEffect(() => {
    void usePluginCatalogStore.getState().load();
  }, []);
  // Installed: from its folder. Not installed: once the catalogue says where its zip is.
  useEffect(() => {
    if (plugin || entry) void usePluginCatalogStore.getState().loadPage(pluginId);
  }, [key, pluginId, !!plugin, !!entry]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!plugin && !entry) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 bg-surface-0 text-text-muted text-[13px] text-center">
        {catalog === null ? <Loader2 size={18} className="animate-spin" /> : <PluginTile id={pluginId} size={48} muted />}
        {catalog === null ? 'Loading…' : 'This plugin is not installed any more, and the catalogue does not list it.'}
      </div>
    );
  }

  // The manifest (installed, or from the release zip) over the catalogue entry: what one lacks, the other may say.
  const fromCatalog: Partial<PluginManifest> = entry
    ? { name: entry.name, version: entry.version, author: entry.author, description: entry.description, permissions: entry.permissions, homepage: entry.homepage, tags: entry.tags }
    : {};
  const own = plugin?.manifest ?? page?.manifest ?? {};
  const manifest = {
    ...fromCatalog,
    ...Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined && v !== null && v !== '')),
    id: pluginId,
  } as Partial<PluginManifest> & { id: string };
  const knowsContents = !!(plugin || page?.manifest);

  const panels = allPanels.filter((p) => p.pluginId === pluginId);
  const settingsCount = allSettings.filter((s) => s.pluginId === pluginId).length;
  const update = !!(entry && plugin && hasUpdate(entry));
  const tooNew = entry ? needsNewerApp(entry, appVersion) : false;
  const permissions: string[] = plugin ? declaredPermissions(plugin.manifest) : (entry?.permissions ?? manifest.permissions ?? []);
  const tags = manifest.tags ?? [];
  const homepage = manifest.homepage?.startsWith('https://') ? manifest.homepage : undefined;
  const minApp = entry?.min_app_version ?? manifest.min_app_version;
  const hue = hueOf(pluginId);
  const busy = busyId !== null;

  const state = !plugin
    ? { label: 'Not installed', dot: 'bg-text-muted' }
    : plugin.dev
      ? { label: 'Developing', dot: 'bg-teal-400' }
      : error
        ? { label: 'Not running', dot: 'bg-accent-red' }
        : plugin.enabled
          ? { label: 'On', dot: 'bg-accent-green' }
          : { label: 'Off', dot: 'bg-text-muted' };

  const ghost =
    'h-9 px-3 rounded-xl border border-border bg-surface-1/70 backdrop-blur hover:bg-surface-hover text-[12px] font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
  const primary =
    'h-9 px-4 rounded-xl border-none bg-brand-500 hover:bg-brand-400 text-white text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-md shadow-brand-500/25';

  return (
    <div className="flex-1 overflow-y-auto bg-surface-0 text-left">
      {/* Banner, in the plugin's colour */}
      <section className="relative overflow-hidden border-b border-border">
        <div
          aria-hidden
          className="absolute inset-0"
          style={{
            background: `radial-gradient(900px 320px at 8% -20%, hsl(${hue} 70% 50% / 0.26), transparent 70%), radial-gradient(700px 280px at 95% -10%, hsl(${(hue + 50) % 360} 70% 45% / 0.14), transparent 70%)`,
          }}
        />
        <div
          aria-hidden
          className="absolute inset-0 text-text-primary opacity-[0.06]"
          style={{ backgroundImage: 'radial-gradient(currentColor 1px, transparent 1px)', backgroundSize: '18px 18px' }}
        />
        <div className="relative max-w-[1320px] mx-auto px-6 pt-8 pb-14 flex flex-wrap items-start gap-x-6 gap-y-5">
          <div style={{ filter: `drop-shadow(0 10px 24px hsl(${hue} 70% 40% / 0.35))` }}>
            <PluginTile id={pluginId} icon={pluginIconName(manifest)} size={84} />
          </div>
          <div className="min-w-[260px] flex-1 space-y-2">
            <div className="flex items-center gap-2 text-[11px] font-semibold text-text-secondary">
              <span className={`w-2 h-2 rounded-full ${state.dot}`} aria-hidden />
              {state.label}
              {update && (
                <span className="inline-flex items-center gap-1 ml-1 px-2 py-0.5 rounded-full bg-brand-500/15 text-brand-400">
                  <CircleArrowUp size={11} /> Version {entry!.version} is out
                </span>
              )}
            </div>
            <h1 className="m-0 text-[28px] leading-tight font-extrabold tracking-tight text-text-primary">{manifest.name ?? pluginId}</h1>
            {manifest.description && <p className="m-0 text-[14px] leading-relaxed text-text-secondary max-w-2xl">{manifest.description}</p>}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {manifest.author && (
                <span className="inline-flex items-center gap-1.5 h-6 pl-0.5 pr-2.5 rounded-full bg-surface-1/80 border border-border text-[11px] font-semibold text-text-primary">
                  <span
                    className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-white"
                    style={{ background: `hsl(${hue} 55% 45%)` }}
                    aria-hidden
                  >
                    {manifest.author.trim().charAt(0).toUpperCase()}
                  </span>
                  {manifest.author}
                </span>
              )}
              {manifest.version && (
                <span className="inline-flex items-center h-6 px-2.5 rounded-full bg-surface-1/80 border border-border font-mono text-[11px] text-text-secondary">
                  v{manifest.version}
                </span>
              )}
              {entry &&
                (entry.verified ? (
                  <span
                    title="The FilePilot maintainers read the code of this version"
                    className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full bg-brand-500/12 border border-brand-500/30 text-[11px] font-semibold text-brand-400"
                  >
                    <BadgeCheck size={12} /> Reviewed
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-[11px] font-semibold text-amber-400">
                    <ShieldAlert size={12} /> Not reviewed
                  </span>
                ))}
              {tags.map((t) => (
                <span key={t} className="inline-flex items-center h-6 px-2.5 rounded-full border border-border text-[11px] text-text-muted">
                  #{t}
                </span>
              ))}
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {!plugin && entry && (
              <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry)}>
                {busyId === entry.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Install
              </button>
            )}
            {update && (
              <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry!)}>
                {busyId === entry!.id ? <Loader2 size={14} className="animate-spin" /> : <CircleArrowUp size={14} />} Update
              </button>
            )}
            {plugin && !plugin.dev && (
              <label className={`${ghost} !gap-2`} title={plugin.enabled ? 'Turn off' : 'Turn on'}>
                <Switch checked={plugin.enabled} onChange={(on) => void usePluginStore.getState().togglePlugin(pluginId, on)} label={`${manifest.name} on`} />
                {plugin.enabled ? 'On' : 'Off'}
              </label>
            )}
            {plugin?.dev && (
              <button type="button" className={ghost} onClick={() => void usePluginStore.getState().initializePlugins()}>
                <RefreshCw size={13} /> Reload
              </button>
            )}
            {homepage && (
              <button type="button" className={ghost} onClick={() => openUrl(homepage).catch(() => {})} title={homepage}>
                <ExternalLink size={13} /> Source
              </button>
            )}
            {plugin && (
              <button
                type="button"
                className={`${ghost} hover:!text-accent-red hover:!border-accent-red/40`}
                onClick={() => void removePlugin(plugin.manifest, plugin.dev)}
                title={plugin.dev ? 'Stop loading this folder' : 'Remove'}
                aria-label={plugin.dev ? 'Stop loading this folder' : 'Remove'}
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Cards */}
      <div className="relative -mt-7 max-w-[1320px] mx-auto px-6 pb-10 grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] items-start">
        <div className="space-y-5 min-w-0">
          {(error || tooNew) && (
            <div role="alert" className="flex items-start gap-2.5 rounded-2xl border border-accent-red/30 bg-surface-1 px-4 py-3 shadow-sm">
              <AlertTriangle size={15} className="text-accent-red shrink-0 mt-0.5" />
              <p className="m-0 text-[12.5px] text-text-primary">
                {error ? `Not running: ${error}` : `Needs FilePilot ${entry!.min_app_version} or newer; you have ${appVersion}.`}
              </p>
            </div>
          )}

          <Card icon={BookOpen} title="About">
            {page?.readme ? (
              <Folding>
                <Markdown text={page.readme} />
              </Folding>
            ) : !page || page.loading ? (
              <Skeleton />
            ) : (
              <div className="space-y-2">
                <p className="m-0 text-[13px] text-text-secondary">{manifest.description || 'This plugin has no description.'}</p>
                {page.error && (
                  <p className="m-0 flex items-center gap-1.5 text-[11px] text-text-muted">
                    <AlertTriangle size={11} className="text-amber-400" /> Its README could not be loaded: {page.error}
                  </p>
                )}
              </div>
            )}
          </Card>

          <Card icon={Layers} title="What it adds" badge={knowsContents ? countBadge(featureCount(manifest, panels)) : undefined}>
            {knowsContents ? (
              <FeatureGrid manifest={manifest} panels={panels} onShowPanel={(id) => showPanel(pluginId, id)} />
            ) : page?.loading || !page ? (
              <Skeleton />
            ) : (
              <ul className="m-0 pl-5 list-disc text-[12.5px] text-text-secondary space-y-1">
                {(entry?.adds ?? []).map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            )}
          </Card>

          {plugin && <ActivityCard pluginId={pluginId} />}
        </div>

        <div className="space-y-5">
          {!plugin && entry && (
            <section
              className="rounded-2xl p-[1px] shadow-sm"
              style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 50% / 0.6), hsl(${(hue + 50) % 360} 70% 45% / 0.25))` }}
            >
              <div className="rounded-[15px] bg-surface-1 p-4 space-y-3">
                <div className="flex items-center gap-2 text-[12px] font-bold text-text-primary">
                  <Sparkles size={14} className="text-brand-400" /> Get {manifest.name}
                </div>
                <button
                  type="button"
                  className={`${primary} w-full justify-center`}
                  disabled={busy || tooNew}
                  onClick={() => void usePluginCatalogStore.getState().install(entry)}
                >
                  {busyId === entry.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Install
                </button>
                <p className="m-0 text-[11.5px] leading-relaxed text-text-muted">
                  {entry.verified
                    ? 'Reviewed: FilePilot’s maintainers read the code of this version.'
                    : 'Not reviewed by FilePilot’s maintainers: install it only if you trust its author.'}{' '}
                  You see what it may do before it is installed.
                </p>
              </div>
            </section>
          )}

          {plugin && (
            <Card icon={Settings2} title="Settings" badge={countBadge(settingsCount)}>
              {plugin.enabled ? (
                <PluginSettingsForm pluginId={pluginId} stacked />
              ) : (
                <p className="m-0 text-[12px] text-text-muted">Turn the plugin on to change its settings.</p>
              )}
            </Card>
          )}

          <Card icon={ShieldCheck} title="Permissions" badge={countBadge(permissions.length)}>
            <PermissionList permissions={permissions} />
          </Card>

          <Card icon={Info} title="Details">
            <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3">
              <Fact label="Identifier" wide>
                <CopyText text={pluginId} />
              </Fact>
              {plugin ? (
                <Fact label={plugin.dev ? 'Version (folder)' : 'Installed'}>v{plugin.manifest.version}</Fact>
              ) : (
                manifest.version && <Fact label="Version">v{manifest.version}</Fact>
              )}
              {entry && plugin && <Fact label="Latest">v{entry.version}</Fact>}
              {minApp && <Fact label="Needs">FilePilot {minApp}+</Fact>}
              {manifest.author && <Fact label="Author">{manifest.author}</Fact>}
              {plugin?.dev && (
                <Fact label="Loaded from" wide>
                  <span className="font-mono text-[11px]" title={plugin.dev}>
                    {plugin.dev}
                  </span>
                </Fact>
              )}
              {homepage && (
                <Fact label="Source" wide>
                  <button
                    type="button"
                    onClick={() => openUrl(homepage).catch(() => {})}
                    title={homepage}
                    className="max-w-full truncate text-left text-[12px] text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer"
                  >
                    {homepage.replace(/^https:\/\/(www\.)?/, '')}
                  </button>
                </Fact>
              )}
            </dl>
          </Card>

          {page?.changelog && (
            <Card icon={Sparkles} title="What’s new">
              <Folding height={220}>
                <Markdown text={page.changelog} className="!text-[12px]" />
              </Folding>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
