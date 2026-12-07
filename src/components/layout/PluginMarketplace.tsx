import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Search, Download, RefreshCw, BadgeCheck, ExternalLink, Loader2, AlertTriangle, Settings2, Globe } from 'lucide-react';
import { usePluginStore } from '../../stores/pluginStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { getSetting, saveSetting } from '../../lib/tauri-api';
import { PERMISSION_LABELS, type PluginPermission } from '../../lib/pluginHost';

/** One entry of the catalogue (registry.json in the plugins repository). */
interface CatalogPlugin {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  download: string;
  sha256: string;
  tags?: string[];
  /** Reviewed by the FilePilot maintainers. */
  verified?: boolean;
  min_app_version?: string;
  /** Extra abilities the plugin asks for (see PERMISSION_LABELS). */
  permissions?: string[];
}

/** Compare dotted versions ("1.10.0" > "1.9.2"). */
function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}


export function PluginMarketplace() {
  const installed = usePluginStore((s) => s.plugins);
  const confirm = useModalStore((s) => s.confirm);
  const toast = useToastStore((s) => s.addToast);
  const [catalog, setCatalog] = useState<CatalogPlugin[] | null>(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [appVersion, setAppVersion] = useState('0.0.0');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<{ url: string; plugins: CatalogPlugin[] }>('fetch_plugin_registry');
      setCatalog(res.plugins);
      setSource(res.url);
    } catch (e) {
      setError(String(e));
      setCatalog(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    getVersion().then(setAppVersion).catch(() => {});
    getSetting('plugin_registry_url')
      .then((v) => setCustomUrl(v ?? ''))
      .catch(() => {});
  }, []);

  const installedVersion = (id: string) => installed.find((p) => p.manifest.id === id)?.manifest.version;

  const visible = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (catalog ?? []).filter((p) => {
      const hay = [p.name, p.description, p.author, p.id, ...(p.tags ?? [])].filter(Boolean).join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [catalog, query]);

  const updates = (catalog ?? []).filter((p) => {
    const v = installedVersion(p.id);
    return v && compareVersions(p.version, v) > 0;
  }).length;

  const install = async (p: CatalogPlugin) => {
    const current = installedVersion(p.id);
    const ok = await confirm(
      current ? `Update ${p.name}?` : `Install ${p.name}?`,
      [
        `${p.name} ${p.version}${p.author ? ` by ${p.author}` : ''}.`,
        p.verified
          ? 'This plugin was reviewed by the FilePilot maintainers.'
          : 'This plugin has NOT been reviewed by the FilePilot maintainers.',
        'It runs isolated from the rest of FilePilot: it cannot see your saved connections, passwords or files, only what you open through it.',
        `It asks for: ${
          (p.permissions ?? []).length
            ? (p.permissions ?? []).map((x) => PERMISSION_LABELS[x as PluginPermission] ?? x).join(', ')
            : 'nothing extra (no internet access)'
        }.`,
      ].join('\n\n')
    );
    if (!ok) return;
    setBusyId(p.id);
    try {
      await invoke('install_plugin_from_url', {
        url: p.download,
        sha256: p.sha256,
        pluginId: p.id,
        permissions: p.permissions ?? [],
      });
      await usePluginStore.getState().initializePlugins();
      toast(current ? `${p.name} updated to ${p.version}.` : `${p.name} installed.`, 'success');
    } catch (e) {
      toast(`Could not install ${p.name}: ${e}`, 'error', 10000);
    } finally {
      setBusyId(null);
    }
  };

  const saveSource = async () => {
    await saveSetting('plugin_registry_url', customUrl.trim());
    setShowSource(false);
    void load();
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-extrabold text-text-primary uppercase tracking-wider px-1">
          Plugin catalogue{updates > 0 && <span className="ml-2 normal-case font-semibold text-brand-400">{updates} update(s) available</span>}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
            title="Catalogue source"
            aria-label="Catalogue source"
          >
            <Settings2 size={13} />
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
            title="Refresh"
            aria-label="Refresh the catalogue"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {showSource && (
        <div className="rounded-lg border border-border bg-surface-2 p-3 space-y-2">
          <label className="block text-[11px] text-text-secondary">
            Catalogue URL (a registry.json on GitHub or any https server). Leave empty for the official catalogue.
          </label>
          <div className="flex gap-2">
            <input
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://raw.githubusercontent.com/<owner>/<repo>/main/registry.json"
              className="flex-1 h-8 px-2.5 bg-surface-1 border border-border rounded-md text-xs font-mono text-text-primary focus:outline-none focus:border-brand-500"
            />
            <button
              type="button"
              onClick={saveSource}
              className="h-8 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer"
            >
              Use
            </button>
          </div>
          {source && <p className="text-[11px] text-text-muted font-mono break-all">Now: {source}</p>}
        </div>
      )}

      <div className="relative">
        <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search plugins"
          aria-label="Search plugins"
          className="w-full h-8 pl-7 pr-2.5 bg-surface-1 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
        />
      </div>

      {error ? (
        <div className="flex items-start gap-2 rounded-md border border-accent-amber/40 bg-accent-amber/10 p-3 text-xs text-text-primary">
          <AlertTriangle size={14} className="text-accent-amber shrink-0 mt-0.5" />
          <span className="break-words">{error}</span>
        </div>
      ) : catalog === null ? (
        <div className="flex items-center justify-center py-6 text-xs text-text-muted">
          <Loader2 size={14} className="animate-spin mr-1.5" /> Loading the catalogue…
        </div>
      ) : visible.length === 0 ? (
        <p className="text-xs text-text-muted px-1">{catalog.length === 0 ? 'The catalogue is empty.' : 'No plugins match.'}</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {visible.map((p) => {
            const current = installedVersion(p.id);
            const hasUpdate = !!current && compareVersions(p.version, current) > 0;
            const tooNew = !!p.min_app_version && compareVersions(p.min_app_version, appVersion) > 0;
            return (
              <div key={p.id} className="rounded-lg border border-border bg-surface-3 p-3 flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-text-primary truncate">{p.name}</span>
                      {p.verified && (
                        <span title="Reviewed by the FilePilot maintainers" className="text-brand-400 inline-flex">
                          <BadgeCheck size={13} />
                        </span>
                      )}
                      {(p.permissions ?? []).includes('network') && (
                        <span title="This plugin can connect to the internet" className="text-text-muted inline-flex">
                          <Globe size={12} />
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-text-muted truncate">
                      v{p.version}
                      {p.author ? ` · ${p.author}` : ''}
                    </div>
                  </div>
                  {current && !hasUpdate ? (
                    <span className="text-[11px] text-text-muted shrink-0">Installed</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => install(p)}
                      disabled={busyId !== null || tooNew}
                      title={tooNew ? `Needs FilePilot ${p.min_app_version} or newer` : undefined}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-[11px] font-semibold border-none cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {busyId === p.id ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      {hasUpdate ? `Update to ${p.version}` : 'Install'}
                    </button>
                  )}
                </div>
                {p.description && <p className="text-[11px] text-text-secondary leading-relaxed line-clamp-3">{p.description}</p>}
                <div className="flex items-center gap-1.5 flex-wrap mt-auto">
                  {(p.tags ?? []).slice(0, 4).map((t) => (
                    <span key={t} className="px-1.5 rounded bg-surface-2 text-[11px] text-text-muted">
                      {t}
                    </span>
                  ))}
                  {p.homepage?.startsWith('https://') && (
                    <button
                      type="button"
                      onClick={() => openUrl(p.homepage!).catch(() => {})}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer p-0"
                    >
                      Source <ExternalLink size={10} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
