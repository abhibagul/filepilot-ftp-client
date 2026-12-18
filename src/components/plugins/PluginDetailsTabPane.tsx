/**
 * A plugin's page in a tab, in FilePilot's own quiet style: a header with
 * its icon, name and actions, then one column of sections (What it adds,
 * Settings, Permissions, Readme, Activity, What's new, Details).
 *
 * Plugins of the catalogue not installed yet get the same page: their README
 * and manifest come from their release zip, checked against the catalogue
 * (SHA-256) and read in memory.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { AlertTriangle, BadgeCheck, Check, ChevronDown, CircleArrowUp, Copy, Download, ExternalLink, Loader2, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp, pageKey } from '../../stores/pluginCatalogStore';
import { removePlugin } from '../../lib/pluginActions';
import { declaredPermissions } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { PluginSettingsForm, PluginTile, pluginIconName } from './PluginParts';
import { FeatureList, PermissionList, featureCount, listCls } from './PluginFeatures';
import { Markdown } from './Markdown';

const showPanel = (pluginId: string, panelId: string) =>
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${pluginId}:${panelId}` }));

const btn =
  'h-8 px-3 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
const primary =
  'h-8 px-4 rounded-md border-none bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';

/** A section under a small uppercase heading, as in Settings. */
function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2 px-1">
        <h2 className="m-0 flex-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Long text folds, with "Show all". */
function Folding({ children, height = 320 }: { children: ReactNode; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > height + 40);
  }, [children, height]);
  return (
    <div>
      <div
        ref={ref}
        style={
          !open && long
            ? { maxHeight: height, overflow: 'hidden', maskImage: 'linear-gradient(to bottom, black 75%, transparent)', WebkitMaskImage: 'linear-gradient(to bottom, black 75%, transparent)' }
            : undefined
        }
      >
        {children}
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer"
        >
          <ChevronDown size={12} className={open ? 'rotate-180' : ''} /> {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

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
      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-text-primary bg-transparent border-none p-0 cursor-pointer hover:text-brand-400"
    >
      {text} {done ? <Check size={11} className="text-accent-green" /> : <Copy size={11} className="text-text-muted" />}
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
    <Section
      title="Activity"
      aside={
        lines.length > 0 && (
          <button
            type="button"
            onClick={() => usePluginStore.getState().clearLog(pluginId)}
            className="text-[11px] font-semibold uppercase tracking-wider text-text-muted hover:text-text-primary bg-transparent border-none p-0 cursor-pointer"
          >
            Clear
          </button>
        )
      }
    >
      <div ref={box} className="max-h-48 overflow-y-auto rounded-lg border border-border bg-surface-1 px-3 py-2 font-mono text-[11px] leading-relaxed">
        {lines.length === 0 ? (
          <span className="italic text-text-muted">Nothing logged yet.</span>
        ) : (
          lines.slice(-200).map((l, i) => (
            <div key={i} className={l.level === 'error' ? 'text-accent-red' : l.level === 'warn' ? 'text-amber-400' : 'text-text-secondary'}>
              <span className="text-text-muted">{new Date(l.at).toLocaleTimeString()}</span> {l.message}
            </div>
          ))
        )}
      </div>
    </Section>
  );
}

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
      <div className="flex-1 flex flex-col items-center justify-center gap-2 p-8 bg-surface-0 text-xs text-text-muted text-center">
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

  const panels = allPanels.filter((p) => p.pluginId === pluginId);
  const hasSettings = allSettings.some((s) => s.pluginId === pluginId);
  const update = !!(entry && plugin && hasUpdate(entry));
  const tooNew = entry ? needsNewerApp(entry, appVersion) : false;
  const permissions: string[] = plugin ? declaredPermissions(plugin.manifest) : (entry?.permissions ?? manifest.permissions ?? []);
  const homepage = manifest.homepage?.startsWith('https://') ? manifest.homepage : undefined;
  const minApp = entry?.min_app_version ?? manifest.min_app_version;
  const busy = busyId !== null;

  const details: [string, ReactNode][] = [
    ['Identifier', <CopyText key="id" text={pluginId} />],
    ...(plugin ? [[plugin.dev ? 'Version (folder)' : 'Installed', `v${plugin.manifest.version}`] as [string, ReactNode]] : []),
    ...(entry ? [['In the catalogue', `v${entry.version}`] as [string, ReactNode]] : []),
    ...(manifest.author ? [['Author', manifest.author] as [string, ReactNode]] : []),
    ...(minApp ? [['Needs', `FilePilot ${minApp} or newer`] as [string, ReactNode]] : []),
    ...(manifest.tags?.length ? [['Categories', manifest.tags.join(', ')] as [string, ReactNode]] : []),
    ...(plugin?.dev ? [['Loaded from', <span key="dev" className="font-mono text-[11px] break-all">{plugin.dev}</span>] as [string, ReactNode]] : []),
    ...(homepage
      ? [
          [
            'Source',
            <button
              key="src"
              type="button"
              onClick={() => openUrl(homepage).catch(() => {})}
              className="text-left break-all text-xs text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer"
            >
              {homepage.replace(/^https:\/\/(www\.)?/, '')}
            </button>,
          ] as [string, ReactNode],
        ]
      : []),
  ];

  return (
    <div className="flex-1 overflow-y-auto bg-surface-0 text-left">
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-6">
        {/* Header */}
        <header className="space-y-3">
          <div className="flex items-start gap-3">
            <PluginTile icon={pluginIconName(manifest)} size={44} muted={!!plugin && !plugin.enabled} />
            <div className="min-w-0 flex-1">
              <h1 className="m-0 text-sm font-semibold text-text-primary">{manifest.name ?? pluginId}</h1>
              <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-text-muted">
                {manifest.author && <span>{manifest.author}</span>}
                {manifest.version && <span>· v{manifest.version}</span>}
                {entry &&
                  (entry.verified ? (
                    <span className="inline-flex items-center gap-1 text-brand-400" title="The FilePilot maintainers read the code of this version">
                      · <BadgeCheck size={11} /> Reviewed
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-400">
                      · <ShieldAlert size={11} /> Not reviewed
                    </span>
                  ))}
                {plugin?.dev && <span className="text-teal-400">· Developing</span>}
                {plugin && !plugin.dev && !plugin.enabled && <span>· Off</span>}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!plugin && entry && (
                <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry)}>
                  {busyId === entry.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Install
                </button>
              )}
              {update && (
                <button type="button" className={primary} disabled={busy || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry!)}>
                  {busyId === entry!.id ? <Loader2 size={13} className="animate-spin" /> : <CircleArrowUp size={13} />} Update to {entry!.version}
                </button>
              )}
              {plugin && !plugin.dev && (
                <Switch checked={plugin.enabled} onChange={(on) => void usePluginStore.getState().togglePlugin(pluginId, on)} label={`${manifest.name} on`} />
              )}
              {plugin?.dev && (
                <button type="button" className={btn} onClick={() => void usePluginStore.getState().initializePlugins()}>
                  <RefreshCw size={13} /> Reload
                </button>
              )}
              {homepage && (
                <button type="button" className={btn} onClick={() => openUrl(homepage).catch(() => {})} title={homepage}>
                  <ExternalLink size={13} /> Source
                </button>
              )}
              {plugin && (
                <button
                  type="button"
                  className={`${btn} !px-2 hover:!text-accent-red`}
                  onClick={() => void removePlugin(plugin.manifest, plugin.dev)}
                  title={plugin.dev ? 'Stop loading this folder' : 'Remove'}
                  aria-label={plugin.dev ? 'Stop loading this folder' : 'Remove'}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
          {manifest.description && <p className="m-0 text-xs leading-relaxed text-text-secondary">{manifest.description}</p>}
          {(error || tooNew) && (
            <p role="alert" className="m-0 flex items-start gap-2 rounded-md border border-accent-red/30 bg-accent-red/10 px-3 py-2 text-xs text-text-primary">
              <AlertTriangle size={13} className="text-accent-red shrink-0 mt-0.5" />
              {error ? `Not running: ${error}` : `Needs FilePilot ${entry!.min_app_version} or newer; you have ${appVersion}.`}
            </p>
          )}
        </header>

        <Section title={knowsContents ? `What it adds (${featureCount(manifest, panels)})` : 'What it adds'}>
          {knowsContents ? (
            <FeatureList manifest={manifest} panels={panels} onShowPanel={(id) => showPanel(pluginId, id)} />
          ) : !page || page.loading ? (
            <Loading />
          ) : (
            <ul className={listCls}>
              {(entry?.adds ?? []).map((a) => (
                <li key={a} className="px-3 py-2 bg-surface-1 text-xs text-text-primary">
                  {a}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {plugin && hasSettings && (
          <Section title="Settings">
            <div className="rounded-lg border border-border bg-surface-1 p-3">
              {plugin.enabled ? <PluginSettingsForm pluginId={pluginId} /> : <p className="m-0 text-xs text-text-muted">Turn the plugin on to change its settings.</p>}
            </div>
          </Section>
        )}

        <Section title="Permissions">
          <PermissionList permissions={permissions} />
        </Section>

        {(page?.readme || !page || page.loading) && (
          <Section title="Readme">
            <div className="rounded-lg border border-border bg-surface-1 px-4 py-3">
              {page?.readme ? (
                <Folding>
                  <Markdown text={page.readme} />
                </Folding>
              ) : (
                <Loading />
              )}
            </div>
          </Section>
        )}

        {plugin && <ActivityLog pluginId={pluginId} />}

        {page?.changelog && (
          <Section title="What’s new">
            <div className="rounded-lg border border-border bg-surface-1 px-4 py-3">
              <Folding height={180}>
                <Markdown text={page.changelog} />
              </Folding>
            </div>
          </Section>
        )}

        <Section title="Details">
          <dl className={`${listCls} !m-0`}>
            {details.map(([label, value]) => (
              <div key={label} className="flex items-start gap-3 px-3 py-2 bg-surface-1">
                <dt className="w-32 shrink-0 text-[11px] text-text-muted">{label}</dt>
                <dd className="m-0 min-w-0 flex-1 text-xs text-text-primary">{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </div>
  );
}
