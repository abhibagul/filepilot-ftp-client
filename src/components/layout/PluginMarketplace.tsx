import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Search,
  Download,
  RefreshCw,
  BadgeCheck,
  ExternalLink,
  Loader2,
  AlertTriangle,
  Settings2,
  Globe,
  FileText,
  FilePen,
  Terminal,
  CircleArrowUp,
  type LucideIcon,
} from 'lucide-react';
import { usePluginStore } from '../../stores/pluginStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { getSetting, saveSetting } from '../../lib/tauri-api';
import { PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';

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
  /** Extra abilities the plugin asks for (see PERMISSION_TEXT). */
  permissions?: string[];
  /** What it adds to FilePilot, in a few short lines ("Workflow step “Clear cache”"). */
  adds?: string[];
}

/** Short names for the permission chips on each card. */
const PERMISSION_CHIP: Record<Permission, { label: string; icon: LucideIcon }> = {
  network: { label: 'Internet', icon: Globe },
  'files:read': { label: 'Reads files', icon: FileText },
  'files:write': { label: 'Saves files', icon: FilePen },
  ssh: { label: 'SSH commands', icon: Terminal },
};

type Filter = 'all' | 'updates' | 'installed' | 'reviewed' | `tag:${string}`;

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
  const [filter, setFilter] = useState<Filter>('all');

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
    getVersion()
      .then((v) => {
        if (typeof v === 'string') setAppVersion(v);
      })
      .catch(() => {});
    getSetting('plugin_registry_url')
      .then((v) => setCustomUrl(v ?? ''))
      .catch(() => {});
  }, []);

  const installedVersion = (id: string) => installed.find((p) => p.manifest.id === id)?.manifest.version;

  const needsNewerApp = (p: CatalogPlugin) => !!p.min_app_version && compareVersions(p.min_app_version, appVersion) > 0;
  const hasUpdate = (p: CatalogPlugin) => {
    const v = installedVersion(p.id);
    return !!v && compareVersions(p.version, v) > 0;
  };
  const updatable = (catalog ?? []).filter((p) => hasUpdate(p) && !needsNewerApp(p));

  /** The tags used most in the catalogue, as filters. */
  const tags = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of catalog ?? []) for (const t of new Set(p.tags ?? [])) count.set(t, (count.get(t) ?? 0) + 1);
    return [...count.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([t]) => t);
  }, [catalog]);

  const visible = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (catalog ?? []).filter((p) => {
      if (filter === 'updates' && !hasUpdate(p)) return false;
      if (filter === 'installed' && !installedVersion(p.id)) return false;
      if (filter === 'reviewed' && !p.verified) return false;
      if (filter.startsWith('tag:') && !(p.tags ?? []).includes(filter.slice(4))) return false;
      const hay = [p.name, p.description, p.author, p.id, ...(p.tags ?? []), ...(p.adds ?? [])].filter(Boolean).join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, query, filter, installed]);

  const download = async (p: CatalogPlugin): Promise<boolean> => {
    setBusyId(p.id);
    try {
      await invoke('install_plugin_from_url', {
        url: p.download,
        sha256: p.sha256,
        pluginId: p.id,
        permissions: p.permissions ?? [],
      });
      return true;
    } catch (e) {
      toast(`Could not install ${p.name}: ${e}`, 'error', 10000);
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const install = async (p: CatalogPlugin) => {
    const current = installedVersion(p.id);
    const perms = (p.permissions ?? []) as Permission[];
    const ok = await confirm(
      current ? `Update ${p.name}?` : `Install ${p.name}?`,
      [
        `${p.name} ${p.version}${p.author ? ` by ${p.author}` : ''}.`,
        p.verified
          ? 'This plugin was reviewed by the FilePilot maintainers.'
          : 'This plugin has NOT been reviewed by the FilePilot maintainers.',
        ...(p.adds?.length ? [`It adds:\n${p.adds.map((a) => `• ${a}`).join('\n')}`] : []),
        perms.length
          ? `It asks to:\n${perms.map((x) => `• ${PERMISSION_TEXT[x]?.title ?? x}. ${PERMISSION_TEXT[x]?.detail ?? ''}`).join('\n')}`
          : 'It asks for nothing extra: no internet, no files, no server commands.',
        'It runs isolated from the rest of FilePilot and never sees your saved connections or passwords.',
      ].join('\n\n')
    );
    if (!ok) return;
    if (await download(p)) {
      await usePluginStore.getState().initializePlugins();
      toast(current ? `${p.name} updated to ${p.version}.` : `${p.name} installed.`, 'success');
    }
  };

  const updateAll = async () => {
    const list = updatable;
    // Updates that ask for more than the installed version must be reviewed one by one.
    const asksMore = list.filter((p) => {
      const had = installed.find((i) => i.manifest.id === p.id)?.manifest.permissions ?? [];
      return (p.permissions ?? []).some((x) => !had.includes(x));
    });
    if (asksMore.length) {
      toast(`${asksMore.map((p) => p.name).join(', ')} ask(s) for more than before: update them one at a time.`, 'info', 8000);
    }
    const plain = list.filter((p) => !asksMore.includes(p));
    if (!plain.length) return;
    const ok = await confirm(
      `Update ${plain.length} plugin(s)?`,
      plain.map((p) => `• ${p.name}: ${installedVersion(p.id)} → ${p.version}`).join('\n')
    );
    if (!ok) return;
    let done = 0;
    for (const p of plain) if (await download(p)) done++;
    await usePluginStore.getState().initializePlugins();
    if (done) toast(`${done} plugin(s) updated.`, 'success');
  };

  const filterButton = (value: Filter, label: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(filter === value && value !== 'all' ? 'all' : value)}
      className={`h-6 px-2 rounded-full text-[11px] border cursor-pointer ${
        filter === value
          ? 'bg-brand-500 border-brand-500 text-white font-semibold'
          : 'bg-surface-1 border-border text-text-secondary hover:text-text-primary hover:bg-surface-hover'
      }`}
    >
      {label}
    </button>
  );

  const saveSource = async () => {
    await saveSetting('plugin_registry_url', customUrl.trim());
    setShowSource(false);
    void load();
  };

  return (
    <section className="space-y-3" aria-labelledby="plugin-catalogue">
      <div className="flex items-center justify-between gap-3">
        <h4 id="plugin-catalogue" className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
          Plugin catalogue
        </h4>
        <div className="flex items-center gap-1">
          {updatable.length > 0 && (
            <button
              type="button"
              onClick={() => void updateAll()}
              disabled={busyId !== null}
              className="h-7 px-2.5 mr-1 rounded-md border border-brand-500/50 bg-brand-500/10 hover:bg-brand-500/20 text-[11px] font-semibold text-text-primary cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
            >
              <CircleArrowUp size={12} aria-hidden /> Update all ({updatable.length})
            </button>
          )}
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

      {catalog && catalog.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Show">
          {filterButton('all', 'All')}
          {(catalog ?? []).some(hasUpdate) && filterButton('updates', 'Updates')}
          {filterButton('installed', 'Installed')}
          {filterButton('reviewed', 'Reviewed')}
          {tags.map((t) => filterButton(`tag:${t}`, t))}
        </div>
      )}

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
        <p className="text-xs text-text-muted px-1" role="status">
          {catalog.length === 0 ? 'The catalogue is empty.' : 'No plugins match.'}
        </p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {visible.map((p) => {
            const current = installedVersion(p.id);
            const update = hasUpdate(p);
            const tooNew = needsNewerApp(p);
            const perms = (p.permissions ?? []).filter((x): x is Permission => x in PERMISSION_CHIP);
            const adds = p.adds ?? [];
            const titleId = `plugin-card-${p.id.replace(/[^A-Za-z0-9_-]/g, '-')}`;
            return (
              <article
                key={p.id}
                aria-labelledby={titleId}
                className="rounded-lg border border-border bg-surface-3 p-3 flex flex-col gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h5 id={titleId} className="text-xs font-semibold text-text-primary truncate m-0">
                      {p.name}
                    </h5>
                    <div className="text-[11px] text-text-muted truncate">
                      v{p.version}
                      {p.author ? ` · ${p.author}` : ''}
                      {current && update ? ` · you have ${current}` : ''}
                    </div>
                  </div>
                  {current && !update ? (
                    <span className="text-[11px] text-text-muted shrink-0">Installed</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => install(p)}
                      disabled={busyId !== null || tooNew}
                      aria-describedby={tooNew ? `${titleId}-needs` : undefined}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-[11px] font-semibold border-none cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {busyId === p.id ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <Download size={11} aria-hidden />}
                      {update ? `Update to ${p.version}` : 'Install'}
                      <span className="sr-only"> {p.name}</span>
                    </button>
                  )}
                </div>
                {p.description && <p className="text-[11px] text-text-secondary leading-relaxed line-clamp-3 m-0">{p.description}</p>}
                {adds.length > 0 && (
                  <ul className="m-0 pl-4 list-disc text-[11px] text-text-secondary space-y-0.5" aria-label="Adds">
                    {adds.slice(0, 4).map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                    {adds.length > 4 && <li className="list-none -ml-4 text-text-muted">and {adds.length - 4} more</li>}
                  </ul>
                )}
                {tooNew && (
                  <p id={`${titleId}-needs`} className="m-0 flex items-center gap-1 text-[11px] text-accent-amber">
                    <AlertTriangle size={11} aria-hidden /> Needs FilePilot {p.min_app_version} or newer (you have {appVersion}).
                  </p>
                )}
                <div className="flex items-center gap-1.5 flex-wrap mt-auto">
                  {p.verified && (
                    <span
                      title="The FilePilot maintainers read the code of this version"
                      className="inline-flex items-center gap-1 px-1.5 rounded bg-brand-500/10 text-[11px] font-semibold text-text-primary"
                    >
                      <BadgeCheck size={11} className="text-brand-400" aria-hidden /> Reviewed
                    </span>
                  )}
                  {perms.map((x) => {
                    const { label, icon: Icon } = PERMISSION_CHIP[x];
                    return (
                      <span
                        key={x}
                        title={`${PERMISSION_TEXT[x].title}. ${PERMISSION_TEXT[x].detail}`}
                        className="inline-flex items-center gap-1 px-1.5 rounded bg-surface-2 text-[11px] text-text-secondary"
                      >
                        <Icon size={10} aria-hidden /> {label}
                      </span>
                    );
                  })}
                  {(p.tags ?? []).slice(0, 3).map((t) => (
                    <span key={t} className="px-1.5 rounded border border-border text-[11px] text-text-muted">
                      {t}
                    </span>
                  ))}
                  {p.homepage?.startsWith('https://') && (
                    <button
                      type="button"
                      onClick={() => openUrl(p.homepage!).catch(() => {})}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer p-0"
                    >
                      Source <ExternalLink size={10} aria-hidden />
                      <span className="sr-only"> of {p.name}</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
