/**
 * The Plugins view of the sidebar, like an editor's extensions view: search,
 * installed plugins, the catalogue, and a menu for installing from a folder
 * and building your own. A plugin opens in a details tab.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  BookOpen,
  ChevronRight,
  CircleArrowUp,
  Code2,
  Download,
  FilePlus2,
  FolderOpen,
  LayoutPanelLeft,
  Link2,
  Loader2,
  MoreHorizontal,
  Power,
  Puzzle,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { usePluginStore, type PluginDetails } from '../../stores/pluginStore';
import { usePluginCatalogStore, hasUpdate, needsNewerApp, updatable, updateLabel, type CatalogPlugin } from '../../stores/pluginCatalogStore';
import { useDocsView } from '../layout/PluginDocsTabPane';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useModalStore } from '../../stores/modalStore';
import { getSetting, saveSetting } from '../../lib/tauri-api';
import { installFromFolder, loadDevFolder, newPlugin, removePlugin } from '../../lib/pluginActions';
import { ContextMenu, type MenuItem } from '../layout/sidebar/ContextMenu';
import { PluginTile, pluginIconName } from './PluginParts';
import { useSetupState } from '../../lib/pluginSettings';

const openDetails = (id: string, name: string) => useFileSystemStore.getState().addPluginDetailsTab(id, name);

const matches = (terms: string[], ...fields: (string | undefined)[]) => {
  const hay = fields.filter(Boolean).join(' ').toLowerCase();
  return terms.every((t) => hay.includes(t));
};

async function changeCatalogue() {
  const current = (await getSetting('plugin_registry_url').catch(() => null)) ?? '';
  const url = await useModalStore
    .getState()
    .prompt('Plugin catalogue', 'A registry.json on GitHub or any https server. Leave empty for the official catalogue.', current);
  if (url === null) return;
  await saveSetting('plugin_registry_url', url.trim());
  await usePluginCatalogStore.getState().load(true);
}

/** The view's header buttons: refresh the catalogue, and more. */
export function PluginsViewActions() {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const loading = usePluginCatalogStore((s) => s.loading);
  const catalog = usePluginCatalogStore((s) => s.catalog);
  const appVersion = usePluginCatalogStore((s) => s.appVersion);
  const autoUpdate = usePluginCatalogStore((s) => s.autoUpdate);
  usePluginStore((s) => s.plugins); // updates depend on what is installed
  const updates = updatable(catalog, appVersion).length;
  const cls = 'p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer';
  const items: MenuItem[] = [
    { kind: 'item', label: 'Install from a folder…', icon: <FolderOpen size={13} />, onSelect: () => void installFromFolder() },
    ...(updates
      ? [{ kind: 'item' as const, label: `Update all (${updates})`, icon: <CircleArrowUp size={13} />, onSelect: () => void usePluginCatalogStore.getState().updateAll() }]
      : []),
    {
      kind: 'item',
      label: 'Update plugins automatically',
      icon: <CircleArrowUp size={13} />,
      checked: autoUpdate,
      hint: 'Installs new versions by itself; those asking for more permissions still wait for you',
      onSelect: () => void usePluginCatalogStore.getState().setAutoUpdate(!autoUpdate),
    },
    { kind: 'separator' },
    { kind: 'header', label: 'Build your own' },
    { kind: 'item', label: 'New plugin…', icon: <FilePlus2 size={13} />, onSelect: () => void newPlugin() },
    { kind: 'item', label: 'Load a plugin folder…', icon: <Code2 size={13} />, hint: 'Runs it from its folder and reloads it when you save', onSelect: () => void loadDevFolder() },
    {
      kind: 'item',
      label: 'Plugin guide',
      icon: <BookOpen size={13} />,
      onSelect: () => {
        useDocsView.setState({ view: 'guide' });
        useFileSystemStore.getState().addPluginDocsTab();
      },
    },
    {
      kind: 'item',
      label: 'Plugin kit',
      icon: <LayoutPanelLeft size={13} />,
      hint: 'Every part and API, live, with its code',
      onSelect: () => {
        useDocsView.setState({ view: 'kit' });
        useFileSystemStore.getState().addPluginDocsTab();
      },
    },
    { kind: 'separator' },
    { kind: 'item', label: 'Plugin catalogue…', icon: <Link2 size={13} />, hint: 'Use another catalogue, e.g. your company’s', onSelect: () => void changeCatalogue() },
  ];
  return (
    <>
      <button type="button" onClick={() => void usePluginCatalogStore.getState().load(true)} className={cls} title="Refresh the catalogue" aria-label="Refresh the catalogue">
        <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 4 });
        }}
        className={cls}
        title="More actions"
        aria-label="More plugin actions"
        aria-haspopup="menu"
      >
        <MoreHorizontal size={14} />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

function Group({ title, count, open, onToggle, children }: { title: string; count: number; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section className="text-left">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex items-center gap-1 w-full px-1 py-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer"
      >
        <ChevronRight size={12} className={`transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
        <span className="flex-1 text-left">{title}</span>
        <span className="text-[10px] font-semibold text-text-muted">{count}</span>
      </button>
      {open && <div className="space-y-0.5">{children}</div>}
    </section>
  );
}

function InstalledRow({ plugin, catalogEntry, onMenu }: { plugin: PluginDetails; catalogEntry?: CatalogPlugin; onMenu: (e: React.MouseEvent) => void }) {
  const m = plugin.manifest;
  const error = usePluginStore((s) => (plugin.enabled ? s.loadErrors[m.id] : undefined));
  const update = catalogEntry && hasUpdate(catalogEntry);
  const setup = usePluginStore((s) => s.registeredSettings);
  const missing = useSetupState((s) => s.missing[m.id]);
  useEffect(() => {
    if (plugin.enabled && missing === undefined) void useSetupState.getState().check(m.id, setup);
  }, [plugin.enabled, missing, setup, m.id]);
  const needsSetup = plugin.enabled && !error && !!missing?.length;
  return (
    <button
      type="button"
      onClick={() => openDetails(m.id, m.name)}
      onContextMenu={onMenu}
      title={error ? `Not running: ${error}` : m.description}
      className={`group flex items-center gap-2.5 w-full px-2 py-1.5 rounded-md text-left border-none bg-transparent hover:bg-surface-hover cursor-pointer ${plugin.enabled ? '' : 'opacity-60'}`}
    >
      <PluginTile icon={pluginIconName(m)} image={plugin.icon ?? catalogEntry?.icon} size={28} muted={!plugin.enabled} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-text-primary">{m.name}</span>
          {plugin.dev && <span className="shrink-0 text-[9px] font-bold uppercase px-1 rounded bg-teal-500/15 text-text-primary">Dev</span>}
        </span>
        <span className={`block truncate text-[11px] ${needsSetup ? 'text-amber-500' : 'text-text-muted'}`}>
          {!plugin.enabled ? 'Off' : needsSetup ? 'Finish setting up' : m.description || `v${m.version}`}
        </span>
      </span>
      {error && <AlertTriangle size={13} className="shrink-0 text-accent-red" aria-label="Not running" />}
      {update && <CircleArrowUp size={13} className="shrink-0 text-brand-500" aria-label={updateLabel(catalogEntry!)} />}
    </button>
  );
}

function AvailableRow({ p }: { p: CatalogPlugin }) {
  const busyId = usePluginCatalogStore((s) => s.busyId);
  const appVersion = usePluginCatalogStore((s) => s.appVersion);
  const tooNew = needsNewerApp(p, appVersion);
  return (
    <div className="group flex items-center gap-2 w-full px-2 py-1.5 rounded-md hover:bg-surface-hover">
      <button type="button" onClick={() => openDetails(p.id, p.name)} className="flex items-center gap-2.5 min-w-0 flex-1 text-left border-none bg-transparent p-0 cursor-pointer">
        <PluginTile image={p.icon} size={28} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate text-xs font-semibold text-text-primary">{p.name}</span>
            {p.verified && <BadgeCheck size={11} className="shrink-0 text-brand-400" aria-label="Reviewed" />}
          </span>
          <span className="block truncate text-[11px] text-text-muted">{p.description || p.author || `v${p.version}`}</span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => void usePluginCatalogStore.getState().install(p)}
        disabled={busyId !== null || tooNew}
        title={tooNew ? `Needs FilePilot ${p.min_app_version} or newer` : `Install ${p.name}`}
        aria-label={`Install ${p.name}`}
        // An icon only: the narrow side panel needs the room for the name.
        className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-md border border-brand-500/60 bg-transparent hover:bg-brand-500/10 text-brand-600 dark:text-brand-300 cursor-pointer disabled:opacity-50"
      >
        {busyId === p.id ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
      </button>
    </div>
  );
}

export function PluginsView() {
  const plugins = usePluginStore((s) => s.plugins);
  const loadErrors = usePluginStore((s) => s.loadErrors);
  const { catalog, error, loading, appVersion } = usePluginCatalogStore();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState({ installed: true, available: true });
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  // The catalogue is fetched the first time the view opens.
  useEffect(() => {
    void usePluginCatalogStore.getState().load();
  }, []);

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const installedIds = new Set(plugins.map((p) => p.manifest.id));
  const shownInstalled = plugins.filter((p) => matches(terms, p.manifest.name, p.manifest.description, p.manifest.id, p.manifest.author));
  const available = useMemo(
    () =>
      (catalog ?? []).filter(
        (p) => !installedIds.has(p.id) && matches(terms, p.name, p.description, p.author, p.id, ...(p.tags ?? []), ...(p.adds ?? [])),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, query, plugins],
  );
  const updates = updatable(catalog, appVersion);
  const devErrors = Object.entries(loadErrors).filter(([k]) => k.startsWith('dev:'));

  const rowMenu = (plugin: PluginDetails) => (e: React.MouseEvent) => {
    e.preventDefault();
    const m = plugin.manifest;
    const items: MenuItem[] = [
      { kind: 'item', label: 'Details', icon: <Puzzle size={13} />, onSelect: () => openDetails(m.id, m.name) },
      ...(plugin.dev
        ? [{ kind: 'item' as const, label: 'Reload', icon: <RefreshCw size={13} />, onSelect: () => void usePluginStore.getState().initializePlugins() }]
        : [
            {
              kind: 'item' as const,
              label: plugin.enabled ? 'Turn off' : 'Turn on',
              icon: <Power size={13} />,
              onSelect: () => void usePluginStore.getState().togglePlugin(m.id, !plugin.enabled),
            },
          ]),
      { kind: 'separator' },
      {
        kind: 'item',
        label: plugin.dev ? 'Stop loading this folder' : 'Remove',
        icon: <Trash2 size={13} />,
        danger: !plugin.dev,
        onSelect: () => void removePlugin(m, plugin.dev),
      },
    ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="space-y-2 text-left">
      <div className="relative">
        <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search plugins"
          aria-label="Search plugins"
          className="w-full h-7 pl-6 pr-2 bg-surface-0 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
        />
      </div>

      {updates.length > 0 && (
        <button
          type="button"
          onClick={() => void usePluginCatalogStore.getState().updateAll()}
          className="flex items-center gap-1.5 w-full px-2 py-1.5 rounded-md border border-brand-500/40 bg-brand-500/10 hover:bg-brand-500/20 text-[11px] font-semibold text-text-primary cursor-pointer"
        >
          <CircleArrowUp size={12} className="text-brand-500" /> Update {updates.length} plugin{updates.length === 1 ? '' : 's'}
        </button>
      )}

      {devErrors.map(([k, message]) => (
        <p key={k} role="alert" className="text-[11px] text-text-primary bg-accent-red/10 border border-accent-red/25 rounded-md px-2 py-1.5 break-words">
          {k.slice(4)}: {message}{' '}
          <button type="button" onClick={() => void usePluginStore.getState().removeDevPlugin(k.slice(4))} className="underline bg-transparent border-none p-0 cursor-pointer text-[11px] text-text-primary">
            Stop loading it
          </button>
        </p>
      ))}

      <Group title="Installed" count={shownInstalled.length} open={open.installed} onToggle={() => setOpen((o) => ({ ...o, installed: !o.installed }))}>
        {plugins.length === 0 ? (
          <p className="px-2 py-1 text-[11px] text-text-muted">None yet. Install one below, or from a folder (⋯).</p>
        ) : shownInstalled.length === 0 ? (
          <p className="px-2 py-1 text-[11px] text-text-muted">No installed plugin matches.</p>
        ) : (
          shownInstalled.map((p) => (
            <InstalledRow
              key={`${p.manifest.id}${p.dev ?? ''}`}
              plugin={p}
              catalogEntry={catalog?.find((c) => c.id === p.manifest.id)}
              onMenu={rowMenu(p)}
            />
          ))
        )}
      </Group>

      <Group title="Available" count={available.length} open={open.available} onToggle={() => setOpen((o) => ({ ...o, available: !o.available }))}>
        {error ? (
          <p className="flex items-start gap-1.5 px-2 py-1 text-[11px] text-text-primary">
            <AlertTriangle size={12} className="text-accent-amber shrink-0 mt-0.5" /> <span className="break-words">{error}</span>
          </p>
        ) : catalog === null ? (
          <p className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-text-muted">
            {loading && <Loader2 size={12} className="animate-spin" />} Loading the catalogue…
          </p>
        ) : available.length === 0 ? (
          <p className="px-2 py-1 text-[11px] text-text-muted">{terms.length ? 'No plugin in the catalogue matches.' : 'You have every plugin of the catalogue.'}</p>
        ) : (
          available.map((p) => <AvailableRow key={p.id} p={p} />)
        )}
      </Group>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
