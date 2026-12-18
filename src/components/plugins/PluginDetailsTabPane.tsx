/**
 * A plugin's page in a tab, like an editor's extension page: a header with
 * its tile, state and actions; Overview (its README), Features, Permissions,
 * Changelog, Settings and Log; and a column of details. Works for plugins of
 * the catalogue not installed yet: their README and manifest come from their
 * release zip, checked against the catalogue before it is read.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  AlertTriangle,
  BadgeCheck,
  Check,
  CircleArrowUp,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp, pageKey } from '../../stores/pluginCatalogStore';
import { removePlugin } from '../../lib/pluginActions';
import { contributionAbilities, declaredPermissions, PERMISSION_TEXT } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { PluginLog, PluginSettingsForm, PluginTile, pluginIconName } from './PluginParts';
import { PluginFeatures, PluginPermissionsDetail } from './PluginFeatures';
import { Markdown } from './Markdown';

type Section = 'overview' | 'features' | 'permissions' | 'changelog' | 'settings' | 'log';

const btn =
  'h-8 px-3.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
const primaryBtn =
  'h-8 px-4 rounded-lg border-none bg-brand-500 hover:bg-brand-400 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm shadow-brand-500/30';
const pill = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold';

const showPanel = (pluginId: string, panelId: string) =>
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${pluginId}:${panelId}` }));

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="py-2 border-b border-border last:border-b-0">
      <dt className="text-[10px] font-bold uppercase tracking-wider text-text-muted">{label}</dt>
      <dd className="m-0 mt-0.5 text-[12px] text-text-primary break-words">{children}</dd>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title="Copy"
      onClick={() => {
        navigator.clipboard
          .writeText(id)
          .then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1200);
          })
          .catch(() => {});
      }}
      className="inline-flex items-center gap-1 font-mono text-[11px] text-text-primary bg-transparent border-none p-0 cursor-pointer hover:text-brand-500 text-left break-all"
    >
      {id} {done ? <Check size={11} className="text-accent-green shrink-0" /> : <Copy size={11} className="text-text-muted shrink-0" />}
    </button>
  );
}

function Loading({ what }: { what: string }) {
  return (
    <div className="space-y-3" aria-busy="true">
      <p className="flex items-center gap-2 text-[12px] text-text-muted m-0">
        <Loader2 size={13} className="animate-spin" /> Loading {what}…
      </p>
      {[90, 75, 82, 60].map((w, i) => (
        <div key={i} className="h-3 rounded bg-surface-2 animate-pulse" style={{ width: `${w}%` }} />
      ))}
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
  const [section, setSection] = useState<Section>('overview');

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
  const manifest = { ...fromCatalog, ...Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined && v !== null && v !== '')), id: pluginId } as Partial<PluginManifest> & { id: string };
  const panels = allPanels.filter((p) => p.pluginId === pluginId);
  const settingsCount = allSettings.filter((s) => s.pluginId === pluginId).length;
  const errors = (logs ?? []).filter((l) => l.level === 'error').length;
  const update = !!(entry && plugin && hasUpdate(entry));
  const tooNew = entry ? needsNewerApp(entry, appVersion) : false;
  const permissions: string[] = plugin ? declaredPermissions(plugin.manifest) : (entry?.permissions ?? manifest.permissions ?? []);
  const tags = entry?.tags ?? manifest.tags ?? [];
  const homepage = entry?.homepage ?? manifest.homepage;
  const minApp = entry?.min_app_version ?? manifest.min_app_version;
  const featureCount = manifest.contributes || manifest.panels || manifest.protocol
    ? contributionAbilities(manifest as PluginManifest).length + (manifest.settings?.length ?? 0)
    : (entry?.adds?.length ?? 0);

  const state = !plugin
    ? null
    : plugin.dev
      ? { label: 'Developing', cls: 'bg-teal-500/15 text-teal-500' }
      : error
        ? { label: 'Not running', cls: 'bg-accent-red/15 text-accent-red' }
        : plugin.enabled
          ? { label: 'Installed', cls: 'bg-accent-green/15 text-accent-green' }
          : { label: 'Off', cls: 'bg-surface-2 text-text-muted' };

  const sections: { id: Section; label: string; count?: number; alert?: boolean }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'features', label: 'Features', count: featureCount },
    { id: 'permissions', label: 'Permissions', count: permissions.length },
    ...(page?.changelog ? [{ id: 'changelog' as const, label: 'Changelog' }] : []),
    ...(plugin ? [{ id: 'settings' as const, label: 'Settings', count: settingsCount }] : []),
    ...(plugin ? [{ id: 'log' as const, label: 'Log', count: logs?.length ?? 0, alert: errors > 0 }] : []),
  ];
  const current = sections.some((s) => s.id === section) ? section : 'overview';

  return (
    <div className="flex-1 overflow-y-auto bg-surface-0 text-left">
      {/* Header */}
      <header className="border-b border-border bg-gradient-to-b from-surface-2/70 to-surface-0">
        <div className="max-w-6xl mx-auto px-8 pt-8">
          <div className="flex items-start gap-6">
            <PluginTile id={pluginId} icon={pluginIconName(manifest)} size={96} />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="m-0 text-2xl font-extrabold tracking-tight text-text-primary">{manifest.name ?? pluginId}</h1>
                {state && <span className={`${pill} ${state.cls}`}>{state.label}</span>}
                {update && (
                  <span className={`${pill} bg-brand-500/15 text-brand-400`}>
                    <CircleArrowUp size={11} /> {entry!.version} available
                  </span>
                )}
              </div>
              <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[12px] text-text-secondary">
                {manifest.author && <span className="font-semibold text-text-primary">{manifest.author}</span>}
                {manifest.version && <span className="font-mono text-text-muted">v{manifest.version}</span>}
                {entry &&
                  (entry.verified ? (
                    <span className="inline-flex items-center gap-1 text-brand-400 font-semibold" title="The FilePilot maintainers read the code of this version">
                      <BadgeCheck size={13} /> Reviewed by FilePilot
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-500 font-semibold" title="Only install plugins you trust">
                      <ShieldAlert size={13} /> Not reviewed
                    </span>
                  ))}
                <span className="text-text-muted">
                  {permissions.length === 0
                    ? 'No extra permissions'
                    : `May ${permissions.map((p) => PERMISSION_TEXT[p as keyof typeof PERMISSION_TEXT]?.title.toLowerCase() ?? p).join(' · ')}`}
                </span>
              </div>
              {manifest.description && <p className="m-0 text-[14px] leading-relaxed text-text-secondary max-w-3xl">{manifest.description}</p>}

              <div className="flex items-center gap-2 flex-wrap pt-2">
                {!plugin && entry && (
                  <button type="button" className={primaryBtn} disabled={busyId !== null || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry)}>
                    {busyId === entry.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Install
                  </button>
                )}
                {update && (
                  <button type="button" className={primaryBtn} disabled={busyId !== null || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry!)}>
                    {busyId === entry!.id ? <Loader2 size={13} className="animate-spin" /> : <CircleArrowUp size={13} />} Update to {entry!.version}
                  </button>
                )}
                {plugin && !plugin.dev && (
                  <label className="h-8 px-3 rounded-lg border border-border bg-surface-1 inline-flex items-center gap-2 text-xs font-semibold text-text-primary cursor-pointer">
                    <Switch checked={plugin.enabled} onChange={(on) => void usePluginStore.getState().togglePlugin(pluginId, on)} label={`${manifest.name} on`} />
                    {plugin.enabled ? 'On' : 'Off'}
                  </label>
                )}
                {plugin?.dev && (
                  <button type="button" className={btn} onClick={() => void usePluginStore.getState().initializePlugins()}>
                    <RefreshCw size={13} /> Reload
                  </button>
                )}
                {plugin && (
                  <button type="button" className={`${btn} hover:!text-accent-red hover:!border-accent-red/40`} onClick={() => void removePlugin(plugin.manifest, plugin.dev)}>
                    <Trash2 size={13} /> {plugin.dev ? 'Stop loading' : 'Remove'}
                  </button>
                )}
                {homepage?.startsWith('https://') && (
                  <button type="button" className={btn} onClick={() => openUrl(homepage).catch(() => {})}>
                    <ExternalLink size={13} /> Source
                  </button>
                )}
              </div>
              {tooNew && entry && (
                <p className="flex items-center gap-1.5 text-[12px] text-amber-500 m-0">
                  <AlertTriangle size={13} /> Needs FilePilot {entry.min_app_version} or newer (you have {appVersion}).
                </p>
              )}
              {error && (
                <p role="alert" className="flex items-start gap-2 text-[12px] text-text-primary bg-accent-red/10 border border-accent-red/25 rounded-lg px-3 py-2 m-0 max-w-3xl">
                  <AlertTriangle size={13} className="text-accent-red shrink-0 mt-0.5" /> Not running: {error}
                </p>
              )}
            </div>
          </div>

          <nav role="tablist" aria-label={manifest.name ?? pluginId} className="flex gap-1 mt-6 -mb-px overflow-x-auto">
            {sections.map((s) => (
              <button
                key={s.id}
                role="tab"
                type="button"
                aria-selected={current === s.id}
                onClick={() => setSection(s.id)}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2.5 text-[12px] font-semibold border-0 border-b-2 bg-transparent cursor-pointer ${
                  current === s.id ? 'border-brand-500 text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary'
                }`}
              >
                {s.label}
                {s.count !== undefined && s.count > 0 && (
                  <span className={`px-1.5 rounded-full text-[10px] ${s.alert ? 'bg-accent-red/15 text-accent-red' : 'bg-surface-2 text-text-secondary'}`}>{s.count}</span>
                )}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-8 py-7 grid gap-8 lg:grid-cols-[minmax(0,1fr)_260px]">
        <main className="min-w-0" role="tabpanel">
          {current === 'overview' &&
            (page?.readme ? (
              <Markdown text={page.readme} />
            ) : !page || page.loading ? (
              <Loading what="the README" />
            ) : (
              <div className="space-y-4">
                {page.error && (
                  <p className="flex items-start gap-2 text-[12px] text-text-muted m-0">
                    <AlertTriangle size={13} className="text-amber-500 shrink-0 mt-0.5" /> Could not load its README: {page.error}
                  </p>
                )}
                <p className="text-[14px] text-text-secondary m-0">{manifest.description || 'This plugin has no README.'}</p>
                {(entry?.adds ?? []).length > 0 && (
                  <ul className="m-0 pl-5 list-disc text-[13px] text-text-secondary space-y-1">
                    {entry!.adds!.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}

          {current === 'features' &&
            (manifest.contributes || manifest.protocol || manifest.panels || manifest.settings ? (
              <PluginFeatures manifest={manifest} panels={panels} onShowPanel={(id) => showPanel(pluginId, id)} />
            ) : page?.loading ? (
              <Loading what="what it adds" />
            ) : (
              <ul className="m-0 pl-5 list-disc text-[13px] text-text-secondary space-y-1">
                {(entry?.adds ?? []).map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            ))}

          {current === 'permissions' && <PluginPermissionsDetail permissions={permissions} />}

          {current === 'changelog' && page?.changelog && <Markdown text={page.changelog} />}

          {current === 'settings' &&
            plugin &&
            (plugin.enabled ? (
              <div className="rounded-xl border border-border bg-surface-1 p-5">
                <PluginSettingsForm pluginId={pluginId} />
              </div>
            ) : (
              <p className="text-[13px] text-text-muted m-0">Turn the plugin on to change its settings.</p>
            ))}

          {current === 'log' && plugin && <PluginLog pluginId={pluginId} startOpen />}
        </main>

        <aside className="space-y-4">
          <section className="rounded-xl border border-border bg-surface-1 px-4 py-2">
            <h2 className="m-0 pt-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary">Details</h2>
            <dl className="m-0">
              <Row label="Identifier">
                <CopyId id={pluginId} />
              </Row>
              {plugin && <Row label={plugin.dev ? 'Version (folder)' : 'Installed'}>v{plugin.manifest.version}</Row>}
              {entry && <Row label="In the catalogue">v{entry.version}</Row>}
              {manifest.author && <Row label="Author">{manifest.author}</Row>}
              {minApp && <Row label="Needs">FilePilot {minApp} or newer</Row>}
              {plugin?.dev && (
                <Row label="Loaded from">
                  <span className="font-mono text-[11px]">{plugin.dev}</span>
                </Row>
              )}
              {entry && <Row label="Review">{entry.verified ? 'Code of this version read by FilePilot’s maintainers' : 'Not reviewed'}</Row>}
              {homepage?.startsWith('https://') && (
                <Row label="Source">
                  <button
                    type="button"
                    onClick={() => openUrl(homepage).catch(() => {})}
                    className="inline-flex items-start gap-1 text-brand-400 hover:underline bg-transparent border-none p-0 cursor-pointer text-[12px] text-left break-all"
                  >
                    <FileCode2 size={12} className="shrink-0 mt-0.5" /> {homepage.replace(/^https:\/\/(www\.)?/, '')}
                  </button>
                </Row>
              )}
            </dl>
          </section>
          {tags.length > 0 && (
            <section className="rounded-xl border border-border bg-surface-1 px-4 py-3 space-y-2">
              <h2 className="m-0 text-[11px] font-bold uppercase tracking-wider text-text-secondary">Categories</h2>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((t) => (
                  <span key={t} className="px-2 py-0.5 rounded-full border border-border text-[11px] text-text-secondary">
                    {t}
                  </span>
                ))}
              </div>
            </section>
          )}
          <p className="text-[11px] leading-relaxed text-text-muted m-0 px-1">
            Plugins run in their own sandbox and never see your saved connections or passwords.
          </p>
        </aside>
      </div>
    </div>
  );
}
