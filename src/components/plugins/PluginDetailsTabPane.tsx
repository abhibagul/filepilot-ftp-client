/**
 * A plugin's page in a tab. At the top, a summary card: icon, name, review,
 * description, actions, and what it adds, may do and needs. Below it, a
 * section menu (like Settings) and one section at a time: Overview (its
 * README), Features, Permissions, Settings, Activity, What's new, Details.
 * Scrolled past the card, a compact header with the name and actions stays
 * at the top.
 *
 * Plugins of the catalogue not installed yet get the same page: their README
 * and manifest come from their release zip, checked against the catalogue
 * (SHA-256) and read in memory.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  CircleArrowUp,
  Copy,
  Download,
  ExternalLink,
  Info,
  List,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Bug,
  type LucideIcon,
} from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp, pageKey, updateLabel } from '../../stores/pluginCatalogStore';
import { removePlugin } from '../../lib/pluginActions';
import { declaredPermissions, type Permission } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { PluginSettingsForm, PluginTile, pluginIconName } from './PluginParts';
import { allowedPrograms, forgetProgram } from '../../lib/pluginPrograms';
import { FeatureGroups, PermissionList, featureCount, featureSummary, listCls } from './PluginFeatures';
import { Markdown } from './Markdown';
import { PluginInspector } from './PluginInspector';
import { useSetupState } from '../../lib/pluginSettings';
import { usePluginDetailsSection, type DetailsSection } from '../../stores/pluginDetailsSection';

type SectionId = DetailsSection;

const showPanel = (pluginId: string, panelId: string) =>
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${pluginId}:${panelId}` }));

/** "abhibagul/filepilot-plugins" for a GitHub address, else the host and path. */
function sourceName(url: string): string {
  const gh = url.match(/^https:\/\/github\.com\/([^/]+\/[^/#?]+)/);
  return gh ? gh[1] : url.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '');
}

/** The README without its first heading: the page already shows the name. */
function withoutTitle(md: string): string {
  return md.replace(/^\s*#\s+[^\n]*\n+/, '');
}

/** What a permission lets it do, in two or three words. */
const MAY: Record<Permission, string> = {
  network: 'Use the internet',
  'files:read': 'Read files it is given',
  'files:write': 'Save files next to them',
  ssh: 'Run SSH commands',
  uploads: 'Know what you change on servers',
  programs: 'Open programs you allow',
  proxy: 'Route your connections',
  git: 'Read Git history',
  database: 'Open databases',
  sockets: 'Connect to services',
};

const btn =
  'h-8 px-3 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
const iconBtn = `${btn} !px-0 w-8 justify-center`;
const primary =
  'h-8 px-4 rounded-md border-none bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
const card = 'rounded-2xl border border-border bg-surface-3';

function Loading() {
  return (
    <p className="m-0 flex items-center gap-1.5 text-xs text-text-muted">
      <Loader2 size={12} className="animate-spin" /> Loading…
    </p>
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
      className="inline-flex items-center gap-1.5 max-w-full font-mono text-[11px] text-text-primary bg-transparent border-none p-0 cursor-pointer hover:text-brand-400"
    >
      <span className="truncate">{text}</span>
      {done ? <Check size={11} className="text-accent-green shrink-0" /> : <Copy size={11} className="text-text-muted shrink-0" />}
    </button>
  );
}

/** What the plugin logged, like the system message log. */
function ActivityLog({ pluginId }: { pluginId: string }) {
  const lines = usePluginStore((s) => s.logs[pluginId]) ?? [];
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines.length]);
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="flex items-center justify-between px-4 h-9 border-b border-border text-[11px] font-semibold uppercase tracking-wider text-text-muted">
        <span>Plugin log</span>
        {lines.length > 0 && (
          <button
            type="button"
            onClick={() => usePluginStore.getState().clearLog(pluginId)}
            className="text-[11px] font-semibold uppercase tracking-wider text-text-muted hover:text-text-primary bg-transparent border-none p-0 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>
      <div ref={box} className="max-h-[420px] overflow-y-auto px-4 py-3 font-mono text-[11px] leading-relaxed">
        {lines.length === 0 ? (
          <span className="italic text-text-muted">Nothing logged yet. What the plugin does, and why something failed, shows here.</span>
        ) : (
          lines.slice(-300).map((l, i) => (
            <div key={i} className={l.level === 'error' ? 'text-accent-red' : l.level === 'warn' ? 'text-amber-400' : 'text-text-secondary'}>
              <span className="text-text-muted">{new Date(l.at).toLocaleTimeString()}</span> {l.message}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** The programs the person allowed this plugin to open, each with Remove. */
function AllowedPrograms({ pluginId }: { pluginId: string }) {
  const [list, setList] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    void allowedPrograms(pluginId).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [pluginId]);
  if (!list) return null;
  return (
    <div className="pt-4 mt-4 border-t border-border space-y-2">
      <div className="text-xs font-medium text-text-primary">Programs it may open</div>
      {list.length === 0 ? (
        <p className="m-0 text-[11px] text-text-muted">None yet. FilePilot asks you the first time it wants to open a program.</p>
      ) : (
        <ul className="m-0 p-0 list-none space-y-1">
          {list.map((path) => (
            <li key={path} className="flex items-center gap-2 text-[11px]">
              <span className="min-w-0 flex-1 truncate font-mono text-text-secondary" title={path}>
                {path}
              </span>
              <button
                type="button"
                onClick={() => void forgetProgram(pluginId, path).then(() => setList(list.filter((p) => p !== path)))}
                className="shrink-0 text-[11px] font-semibold text-text-muted hover:text-accent-red bg-transparent border-none p-0 cursor-pointer"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PluginDetailsTabPane({ pluginId }: { pluginId: string }) {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId));
  const error = usePluginStore((s) => (plugin?.enabled ? s.loadErrors[pluginId] : undefined));
  // Lists are selected whole and filtered here: a new array from a selector re-renders forever.
  const allPanels = usePluginStore((s) => s.registeredPanels);
  const allSettings = usePluginStore((s) => s.registeredSettings);
  const logs = usePluginStore((s) => s.logs[pluginId]);
  const catalog = usePluginCatalogStore((s) => s.catalog);
  const entry = catalog?.find((c) => c.id === pluginId);
  const busyId = usePluginCatalogStore((s) => s.busyId);
  const appVersion = usePluginCatalogStore((s) => s.appVersion);
  const pages = usePluginCatalogStore((s) => s.pages);
  const [section, setSection] = useState<SectionId>(() => usePluginDetailsSection.getState().wanted[pluginId] ?? 'overview');
  // A section asked for from elsewhere (the install dialog's "Set it up"): shown once.
  const wantedSection = usePluginDetailsSection((s) => s.wanted[pluginId]);
  useEffect(() => {
    if (!wantedSection) return;
    setSection(wantedSection);
    usePluginDetailsSection.getState().done(pluginId);
  }, [wantedSection, pluginId]);
  const missing = useSetupState((s) => s.missing[pluginId]);
  useEffect(() => {
    if (plugin?.enabled && missing === undefined) void useSetupState.getState().check(pluginId, allSettings);
  }, [plugin?.enabled, missing, allSettings, pluginId]);
  const [compact, setCompact] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);

  const key = pageKey(pluginId);
  const page = pages[key];
  useEffect(() => {
    void usePluginCatalogStore.getState().load();
  }, []);
  // Installed: from its folder. Not installed: once the catalogue says where its zip is.
  useEffect(() => {
    if (plugin || entry) void usePluginCatalogStore.getState().loadPage(pluginId);
  }, [key, pluginId, !!plugin, !!entry]); // eslint-disable-line react-hooks/exhaustive-deps

  // The compact header shows once the summary card has scrolled out of view.
  useEffect(() => {
    const root = scroller.current;
    const target = hero.current;
    if (!root || !target || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setCompact(!e.isIntersecting), { root, rootMargin: '-56px 0px 0px 0px' });
    io.observe(target);
    return () => io.disconnect();
  }, [!!plugin, !!entry]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!plugin && !entry) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 bg-surface-2 text-xs text-text-muted text-center">
        {catalog === null ? <Loader2 size={16} className="animate-spin" /> : 'This plugin is not installed any more, and the catalogue does not list it.'}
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

  const name = manifest.name ?? pluginId;
  const picture = plugin?.icon ?? page?.icon ?? entry?.icon;
  const panels = allPanels.filter((p) => p.pluginId === pluginId);
  const hasSettings = allSettings.some((s) => s.pluginId === pluginId);
  const update = !!(entry && plugin && hasUpdate(entry));
  const tooNew = entry ? needsNewerApp(entry, appVersion) : false;
  const permissions: string[] = plugin ? declaredPermissions(plugin.manifest) : (entry?.permissions ?? manifest.permissions ?? []);
  const perms = declaredPermissions({ permissions });
  const homepage = manifest.homepage?.startsWith('https://') ? manifest.homepage : undefined;
  const minApp = entry?.min_app_version ?? manifest.min_app_version;
  const busy = busyId !== null;
  const errors = (logs ?? []).filter((l) => l.level === 'error').length;
  const adds = knowsContents ? featureSummary(manifest, panels).join(', ') : `${(entry?.adds ?? []).length} things`;

  const sections: { id: SectionId; label: string; icon: LucideIcon; count?: number; alert?: boolean; hint: string }[] = [
    { id: 'overview', label: 'Overview', icon: BookOpen, hint: `What ${name} does, and how to set it up.` },
    { id: 'features', label: 'Features', icon: List, count: knowsContents ? featureCount(manifest, panels) : entry?.adds?.length, hint: 'What it adds to FilePilot.' },
    { id: 'permissions', label: 'Permissions', icon: ShieldCheck, count: perms.length, hint: 'What it may do, and what it never can.' },
    ...(plugin && hasSettings ? [{ id: 'settings' as const, label: 'Settings', icon: Settings2, hint: 'Saved as you type.' }] : []),
    ...(plugin ? [{ id: 'activity' as const, label: 'Activity', icon: Activity, count: errors || undefined, alert: errors > 0, hint: 'What it did, newest last.' }] : []),
    ...(plugin?.enabled ? [{ id: 'inspector' as const, label: 'Inspector', icon: Bug, hint: 'Every call it makes to FilePilot, and what FilePilot asks of it, with how long each took.' }] : []),
    ...(page?.changelog ? [{ id: 'changes' as const, label: 'What’s new', icon: Sparkles, hint: 'Changes in each version.' }] : []),
    { id: 'details', label: 'Details', icon: Info, hint: 'Where it comes from.' },
  ];
  const current = sections.find((s) => s.id === section) ?? sections[0];
  const pick = (id: SectionId) => {
    setSection(id);
    // Back to the section's top, under the compact header.
    const root = scroller.current;
    const h = hero.current;
    if (root && h && root.scrollTop > h.offsetTop + h.offsetHeight) root.scrollTo({ top: h.offsetTop + h.offsetHeight - 8 });
  };

  const review = entry ? (
    entry.verified ? (
      <span className="inline-flex items-center gap-1 text-brand-400" title="The FilePilot maintainers read the code of this version">
        <ShieldCheck size={12} /> Reviewed
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 text-amber-400">
        <ShieldAlert size={12} /> Not reviewed
      </span>
    )
  ) : null;

  const actions = (
    <div className="flex items-center gap-2 shrink-0">
      {!plugin && entry && (
        <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry)}>
          {busyId === entry.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Install
        </button>
      )}
      {update && (
        <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry!)}>
          {busyId === entry!.id ? <Loader2 size={13} className="animate-spin" /> : <CircleArrowUp size={13} />} {updateLabel(entry!)}
        </button>
      )}
      {plugin && !plugin.dev && (
        <label className={`${btn} cursor-pointer`} title={plugin.enabled ? 'Turn off' : 'Turn on'}>
          <Switch checked={plugin.enabled} onChange={(on) => void usePluginStore.getState().togglePlugin(pluginId, on)} label={`${name} on`} />
          {plugin.enabled ? 'On' : 'Off'}
        </label>
      )}
      {plugin?.dev && (
        <button type="button" className={btn} onClick={() => void usePluginStore.getState().initializePlugins()}>
          <RefreshCw size={13} /> Reload
        </button>
      )}
      {homepage && (
        <button type="button" className={iconBtn} onClick={() => openUrl(homepage).catch(() => {})} title={`Source: ${homepage}`} aria-label="Source">
          <ExternalLink size={13} />
        </button>
      )}
      {plugin && (
        <button
          type="button"
          className={`${iconBtn} hover:!text-accent-red`}
          onClick={() => void removePlugin(plugin.manifest, plugin.dev)}
          title={plugin.dev ? 'Stop loading this folder' : 'Remove'}
          aria-label={plugin.dev ? 'Stop loading this folder' : 'Remove'}
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );

  const facts: [string, string][] = [
    ['Adds', adds || 'Nothing listed'],
    ['May', perms.length ? perms.map((p) => MAY[p]).join(', ') : 'Nothing extra'],
    ['Version', [manifest.version, minApp && `FilePilot ${minApp}+`].filter(Boolean).join(' · ') || '—'],
  ];

  const details: [string, ReactNode][] = [
    ['ID', <CopyText key="id" text={pluginId} />],
    ...(plugin ? [[plugin.dev ? 'Folder version' : 'Installed', `v${plugin.manifest.version}`] as [string, ReactNode]] : []),
    ...(entry ? [['In the catalogue', `v${entry.version}`] as [string, ReactNode]] : []),
    ...(manifest.author ? [['Author', manifest.author] as [string, ReactNode]] : []),
    ...(minApp ? [['Needs', `FilePilot ${minApp} or newer`] as [string, ReactNode]] : []),
    ...(entry ? [['Review', entry.verified ? 'FilePilot’s maintainers read the code of this version' : 'Not reviewed'] as [string, ReactNode]] : []),
    ...(manifest.tags?.length
      ? [
          [
            'Categories',
            <span key="tags" className="flex flex-wrap gap-1">
              {manifest.tags.map((t) => (
                <span key={t} className="px-1.5 rounded bg-surface-2 text-[11px] text-text-secondary">
                  {t}
                </span>
              ))}
            </span>,
          ] as [string, ReactNode],
        ]
      : []),
    ...(plugin?.dev ? [['Loaded from', <span key="dev" className="font-mono text-[11px] break-all">{plugin.dev}</span>] as [string, ReactNode]] : []),
    ...(homepage
      ? [
          [
            'Source',
            <button
              key="src"
              type="button"
              onClick={() => openUrl(homepage).catch(() => {})}
              title={homepage}
              className="inline-flex items-center gap-1 max-w-full text-left text-xs text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer"
            >
              <span className="truncate">{sourceName(homepage)}</span> <ExternalLink size={11} className="shrink-0" />
            </button>,
          ] as [string, ReactNode],
        ]
      : []),
  ];

  // The tabs' colour: its tab runs on into the page.
  return (
    <div ref={scroller} className="@container flex-1 min-h-0 overflow-y-auto bg-surface-2 text-left">
      {/* Compact header, once the summary card has scrolled away (it takes no room) */}
      <div className="sticky top-0 z-20 h-0">
        <div
          aria-hidden={!compact}
          className={`absolute inset-x-0 top-0 border-b border-border bg-surface-2/95 backdrop-blur transition-all duration-150 ${
            compact ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2 pointer-events-none'
          }`}
        >
          <div className="max-w-[1120px] mx-auto px-6 h-14 flex items-center gap-3">
            <PluginTile icon={pluginIconName(manifest)} image={picture} size={32} muted={!!plugin && !plugin.enabled} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] text-text-muted">
                <span className="text-sm font-semibold text-text-primary truncate">{name}</span>
                <span className="shrink-0">{[manifest.author, manifest.version && `v${manifest.version}`].filter(Boolean).join(' · ')}</span>
                <span className="shrink-0">{review}</span>
              </div>
              {manifest.description && <p className="m-0 truncate text-xs text-text-secondary">{manifest.description}</p>}
            </div>
            {compact && actions}
          </div>
        </div>
      </div>

      <div className="max-w-[1120px] mx-auto px-6 pt-6 pb-10">
        {/* Summary card */}
        <div ref={hero} className={`${card} overflow-hidden`}>
          <div className="p-5 flex items-start gap-4">
            <PluginTile icon={pluginIconName(manifest)} image={picture} size={52} muted={!!plugin && !plugin.enabled} />
            <div className="min-w-0 flex-1">
              <h1 className="m-0 text-lg font-semibold text-text-primary leading-tight">{name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                {manifest.author && <span>{manifest.author}</span>}
                {manifest.author && review && <span>·</span>}
                {review}
                {plugin?.dev && <span className="text-teal-400">· Developing</span>}
                {plugin && !plugin.dev && !plugin.enabled && <span>· Off</span>}
              </div>
              {manifest.description && <p className="m-0 mt-2.5 text-[13px] leading-relaxed text-text-secondary max-w-2xl">{manifest.description}</p>}
            </div>
            {actions}
          </div>
          <dl className="m-0 grid grid-cols-1 @2xl:grid-cols-3 border-t border-border bg-surface-2">
            {facts.map(([k, v], i) => (
              <div key={k} className={`px-5 py-3 min-w-0 ${i > 0 ? 'border-t @2xl:border-t-0 @2xl:border-l border-border' : ''}`}>
                <dt className="text-[11px] text-text-muted">{k}</dt>
                <dd className="m-0 mt-0.5 text-[13px] font-semibold text-text-primary truncate" title={v}>
                  {v}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        {plugin?.enabled && !error && !!missing?.length && (
          <div role="status" className="mt-4 flex items-center gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-text-primary">
            <Settings2 size={14} className="text-amber-500 shrink-0" />
            <span className="flex-1 min-w-0">
              <b>Finish setting up {name}.</b> {missing.length === 1 ? `${missing[0]} is needed.` : `Needed: ${missing.join(', ')}.`}
            </span>
            {current.id !== 'settings' && (
              <button type="button" className={btn} onClick={() => pick('settings')}>
                Open settings
              </button>
            )}
          </div>
        )}

        {(error || tooNew) && (
          <p role="alert" className="mt-4 mb-0 flex items-start gap-2 rounded-lg border border-accent-red/30 bg-accent-red/10 px-3 py-2 text-xs text-text-primary">
            <AlertTriangle size={13} className="text-accent-red shrink-0 mt-0.5" />
            {error ? `Not running: ${error}` : `Needs FilePilot ${entry!.min_app_version} or newer; you have ${appVersion}.`}
          </p>
        )}

        {/* Section menu and the section */}
        <div className="mt-6 flex flex-col @3xl:flex-row gap-6 @3xl:items-start">
          <nav aria-label={`${name} sections`} className="@3xl:w-48 shrink-0 @3xl:sticky @3xl:top-[72px]">
            <ul className="m-0 p-0 list-none flex @3xl:flex-col gap-0.5 overflow-x-auto">
              {sections.map((s) => {
                const on = s.id === current.id;
                return (
                  <li key={s.id} className="shrink-0">
                    <button
                      type="button"
                      onClick={() => pick(s.id)}
                      aria-current={on ? 'page' : undefined}
                      className={`w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-xs border-none cursor-pointer text-left ${
                        on ? 'bg-brand-500/12 text-text-primary font-semibold' : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                      }`}
                    >
                      <s.icon size={14} className={on ? 'text-brand-400' : 'text-text-muted'} aria-hidden />
                      <span className="flex-1 whitespace-nowrap">{s.label}</span>
                      {s.count !== undefined && s.count > 0 && (
                        <span className={`text-[11px] ${s.alert ? 'text-accent-red font-semibold' : 'text-text-muted'}`}>{s.count}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <section className="min-w-0 flex-1 space-y-4" aria-label={current.label}>
            <div>
              <h2 className="m-0 text-[15px] font-semibold text-text-primary">{current.label}</h2>
              <p className="m-0 mt-0.5 text-xs text-text-secondary">{current.hint}</p>
            </div>

            {current.id === 'overview' && (
              <div className={`${card} px-5 py-4`}>
                {page?.readme ? (
                  <Markdown text={withoutTitle(page.readme)} />
                ) : !page || page.loading ? (
                  <Loading />
                ) : (
                  <div className="space-y-2">
                    <p className="m-0 text-[13px] text-text-secondary">{manifest.description || 'This plugin has no README.'}</p>
                    {page.error && <p className="m-0 text-[11px] text-text-muted">Its README could not be loaded: {page.error}</p>}
                  </div>
                )}
              </div>
            )}

            {current.id === 'features' &&
              (knowsContents ? (
                <FeatureGroups manifest={manifest} panels={panels} onShowPanel={(id: string) => showPanel(pluginId, id)} />
              ) : !page || page.loading ? (
                <Loading />
              ) : (
                <ul className={listCls}>
                  {(entry?.adds ?? []).map((a) => (
                    <li key={a} className="px-3 h-9 flex items-center bg-surface-1 text-xs text-text-primary">
                      {a}
                    </li>
                  ))}
                </ul>
              ))}

            {current.id === 'permissions' && (
              <div className={`${card} p-5`}>
                <PermissionList permissions={permissions} bare />
                {permissions.includes('programs') && <AllowedPrograms pluginId={pluginId} />}
              </div>
            )}

            {current.id === 'settings' && plugin && (
              <div className={`${card} p-5`}>
                {plugin.enabled ? <PluginSettingsForm pluginId={pluginId} /> : <p className="m-0 text-xs text-text-muted">Turn the plugin on to change its settings.</p>}
              </div>
            )}

            {current.id === 'activity' && plugin && <ActivityLog pluginId={pluginId} />}

            {current.id === 'inspector' && plugin?.enabled && <PluginInspector pluginId={pluginId} pluginName={name} />}

            {current.id === 'changes' && page?.changelog && (
              <div className={`${card} px-5 py-4`}>
                <Markdown text={withoutTitle(page.changelog)} />
              </div>
            )}

            {current.id === 'details' && (
              <dl className={`${card} m-0 p-5 grid grid-cols-[130px_minmax(0,1fr)] gap-x-4 gap-y-3 items-baseline`}>
                {details.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-xs text-text-muted">{label}</dt>
                    <dd className="m-0 min-w-0 text-xs text-text-primary break-words">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
