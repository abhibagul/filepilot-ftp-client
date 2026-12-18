/**
 * A plugin's page in a tab, opened from the Plugins view: what it is, adds
 * and may do, its panels, settings and log, and turning it on or off,
 * updating or removing it. Works for plugins of the catalogue not installed
 * yet, too.
 */
import { useEffect, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { AlertTriangle, BadgeCheck, CircleArrowUp, Download, ExternalLink, Loader2, Puzzle, RefreshCw, Trash2 } from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp } from '../../stores/pluginCatalogStore';
import { removePlugin } from '../../lib/pluginActions';
import { PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { PanelIcon, PluginLog, PluginPermissions, PluginSettingsForm } from './PluginParts';

type Section = 'details' | 'settings' | 'log';

const button =
  'h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50';
const primary =
  'h-8 px-3 rounded-lg border-none bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50';

/** Show a plugin panel in the sidebar. */
const showPanel = (pluginId: string, panelId: string) =>
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${pluginId}:${panelId}` }));

export function PluginDetailsTabPane({ pluginId }: { pluginId: string }) {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId));
  const error = usePluginStore((s) => (plugin?.enabled ? s.loadErrors[pluginId] : undefined));
  // Select the list, filter outside: a new array from a selector re-renders forever.
  const allPanels = usePluginStore((s) => s.registeredPanels);
  const panels = allPanels.filter((p) => p.pluginId === pluginId);
  const entry = usePluginCatalogStore((s) => s.catalog?.find((c) => c.id === pluginId));
  const busyId = usePluginCatalogStore((s) => s.busyId);
  const appVersion = usePluginCatalogStore((s) => s.appVersion);
  const [section, setSection] = useState<Section>('details');

  useEffect(() => {
    void usePluginCatalogStore.getState().load();
  }, []);

  const m: Partial<PluginManifest> & { id: string } = plugin?.manifest ?? { id: pluginId, name: entry?.name, version: entry?.version, author: entry?.author, description: entry?.description };
  if (!plugin && !entry) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-surface-0 text-text-muted text-[12px] text-center">
        This plugin is not installed any more.
      </div>
    );
  }

  const update = entry && plugin && hasUpdate(entry);
  const tooNew = entry ? needsNewerApp(entry, appVersion) : false;
  const sections: [Section, string][] = plugin
    ? [
        ['details', 'Details'],
        ['settings', 'Settings'],
        ['log', 'Log'],
      ]
    : [['details', 'Details']];

  return (
    <div className="flex-1 overflow-y-auto bg-surface-0 text-left">
      <div className="max-w-3xl mx-auto px-6 py-6 space-y-5">
        {/* Header */}
        <div className="flex items-start gap-4">
          <span className="w-14 h-14 rounded-xl bg-teal-500/15 text-teal-500 flex items-center justify-center shrink-0" aria-hidden>
            <Puzzle size={28} />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-bold text-text-primary m-0">{m.name}</h1>
              {m.version && <span className="text-[11px] bg-surface-2 text-text-secondary px-2 py-0.5 rounded-full font-mono">v{m.version}</span>}
              {entry?.verified && (
                <span title="The FilePilot maintainers read the code of this version" className="inline-flex items-center gap-1 text-[11px] font-semibold text-text-primary">
                  <BadgeCheck size={12} className="text-brand-400" /> Reviewed
                </span>
              )}
              {plugin?.dev && <span className="text-[11px] bg-teal-500/15 text-text-primary px-2 py-0.5 rounded-full font-semibold">Developing</span>}
              {plugin && !plugin.enabled && <span className="text-[11px] bg-surface-2 text-text-muted px-2 py-0.5 rounded-full font-semibold">Off</span>}
            </div>
            <p className="text-[12px] text-text-muted m-0">
              {m.author ? `${m.author} · ` : ''}
              <span className="font-mono">{plugin?.dev ?? m.id}</span>
            </p>
            {m.description && <p className="text-[13px] text-text-secondary m-0 pt-1">{m.description}</p>}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 flex-wrap">
          {!plugin && entry && (
            <button type="button" className={primary} disabled={busyId !== null || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry)}>
              {busyId === entry.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Install
            </button>
          )}
          {update && (
            <button type="button" className={primary} disabled={busyId !== null || tooNew} onClick={() => void usePluginCatalogStore.getState().install(entry!)}>
              {busyId === entry!.id ? <Loader2 size={13} className="animate-spin" /> : <CircleArrowUp size={13} />} Update to {entry!.version}
            </button>
          )}
          {plugin && !plugin.dev && (
            <label className="h-8 px-3 rounded-lg border border-border bg-surface-1 flex items-center gap-2 text-xs font-semibold text-text-primary">
              <Switch checked={plugin.enabled} onChange={(on) => void usePluginStore.getState().togglePlugin(pluginId, on)} label={`${m.name} on`} />
              {plugin.enabled ? 'On' : 'Off'}
            </label>
          )}
          {plugin?.dev && (
            <button type="button" className={button} onClick={() => void usePluginStore.getState().initializePlugins()}>
              <RefreshCw size={13} /> Reload
            </button>
          )}
          {plugin && (
            <button type="button" className={`${button} hover:!text-accent-red`} onClick={() => void removePlugin(plugin.manifest, plugin.dev)}>
              <Trash2 size={13} /> {plugin.dev ? 'Stop loading this folder' : 'Remove'}
            </button>
          )}
          {entry?.homepage?.startsWith('https://') && (
            <button type="button" className={button} onClick={() => openUrl(entry.homepage!).catch(() => {})}>
              <ExternalLink size={13} /> Source
            </button>
          )}
        </div>

        {tooNew && entry && (
          <p className="flex items-center gap-1.5 text-[12px] text-accent-amber m-0">
            <AlertTriangle size={13} /> Needs FilePilot {entry.min_app_version} or newer (you have {appVersion}).
          </p>
        )}
        {error && (
          <p role="alert" className="text-[12px] text-text-primary bg-accent-red/10 border border-accent-red/25 rounded-lg px-3 py-2 m-0">
            Not running: {error}
          </p>
        )}

        {/* Sections */}
        {sections.length > 1 && (
          <div role="tablist" aria-label={`${m.name}`} className="flex gap-1 border-b border-border">
            {sections.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={section === id}
                onClick={() => setSection(id)}
                className={`px-3 py-2 -mb-px text-xs font-semibold border-0 border-b-2 bg-transparent cursor-pointer ${
                  section === id ? 'border-brand-500 text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {section === 'details' && (
          <div className="space-y-5">
            {plugin ? (
              <PluginPermissions manifest={plugin.manifest} detailed />
            ) : (
              entry && (
                <div className="space-y-3">
                  {(entry.adds ?? []).length > 0 && (
                    <div>
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1">Adds</span>
                      <ul className="m-0 pl-4 list-disc text-[12px] text-text-secondary space-y-0.5">
                        {entry.adds!.map((a) => (
                          <li key={a}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1">May</span>
                    {(entry.permissions ?? []).length === 0 ? (
                      <p className="text-[12px] text-text-secondary m-0">Nothing extra: no internet, no files, no server commands.</p>
                    ) : (
                      <ul className="m-0 p-0 list-none space-y-1">
                        {(entry.permissions as Permission[]).map((p) => (
                          <li key={p} className="text-[12px] text-text-primary">
                            {PERMISSION_TEXT[p]?.title ?? p}
                            <span className="block text-text-muted">{PERMISSION_TEXT[p]?.detail}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <p className="text-[12px] text-text-muted m-0">
                    {entry.verified ? 'The FilePilot maintainers reviewed this version.' : 'Not reviewed by the FilePilot maintainers: only install plugins you trust.'} It runs in its own
                    sandbox and never sees your saved connections or passwords.
                  </p>
                </div>
              )
            )}

            {panels.length > 0 && (
              <div>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1.5">Panels</span>
                <div className="flex flex-wrap gap-2">
                  {panels.map((p) => (
                    <button key={p.id} type="button" className={button} onClick={() => showPanel(p.pluginId, p.id)} title="Show it in the sidebar">
                      <PanelIcon name={p.icon} size={13} /> {p.title}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-text-muted mt-1.5 m-0">Each panel also has its own button in the sidebar’s activity bar.</p>
              </div>
            )}
          </div>
        )}

        {section === 'settings' && plugin && (
          plugin.enabled ? <PluginSettingsForm pluginId={pluginId} /> : <p className="text-[12px] text-text-muted">Turn the plugin on to change its settings.</p>
        )}

        {section === 'log' && plugin && <PluginLog pluginId={pluginId} startOpen />}
      </div>
    </div>
  );
}
