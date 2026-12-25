import { dialogOpen } from '../../lib/shortcuts';
import { settle } from '../../lib/motion';
import { useShallow } from 'zustand/react/shallow';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Plus,
  Settings,
  Moon,
  Sun,
  Keyboard,
  ChevronRight,
  Shield,
  CloudLightning,
  Workflow,
  Server,
  Puzzle,
  Lock,
  LockOpen,
  PanelLeftClose,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useWindowFrame } from './TitleBar';
import { useThemeStore } from '../../stores/themeStore';
import type { PinnedItem } from '../../stores/bookmarkStore';
import { frontAnyFileTab, useFileSystemStore } from '../../stores/fileSystemStore';
import { useSecurityStore } from '../../stores/securityStore';
import type { ConnectionProfile } from '../../types/connection';
import { exportEncryptedProfiles, importEncryptedProfiles } from '../../lib/tauri-api';
import * as api from '../../lib/tauri-api';
import { useMacroStore } from '../../stores/macroStore';
import { usePluginStore } from '../../stores/pluginStore';
import { useToastStore } from '../../stores/toastStore';
import { openProfile } from '../../lib/openProfile';
import { useVaultSync } from './sidebar/useVaultSync';
import { SavedConnections } from './sidebar/SavedConnections';
import { ProfileItem } from './sidebar/ProfileItem';
import { ActivityButton } from './sidebar/ActivityButton';
import { WorkflowsPanel, newWorkflow } from '../workflows/WorkflowsPanel';
import { useWorkflowStore } from '../../stores/workflowStore';
import { PluginsView, PluginsViewActions } from '../plugins/PluginsView';
import { SidebarPluginPanel } from '../plugins/FolderViews';
import { PanelIcon, safeIcon } from '../plugins/PluginParts';
import { usePluginCatalogStore, updatable } from '../../stores/pluginCatalogStore';
import { ExternalLink } from 'lucide-react';

interface SidebarProps {
  onConnect: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onMigrate: () => void;
}

/** A built-in section, or a plugin's panel ("panel:<plugin id>:<panel id>"). */
type Section = 'connections' | 'workflows' | 'plugins' | `panel:${string}`;

const panelSection = (pluginId: string, panelId: string): Section => `panel:${pluginId}:${panelId}`;

const SECTIONS: { id: Section; label: string; icon: React.ReactNode }[] = [
  { id: 'connections', label: 'Connections', icon: <Server size={17} /> },
  { id: 'workflows', label: 'Workflows', icon: <Workflow size={17} /> },
  { id: 'plugins', label: 'Plugins', icon: <Puzzle size={17} /> },
];

const LAYOUT_KEY = 'filepilot_sidebar';

/** The panel's width: dragged by its edge, like an editor's side bar. */
const MIN_WIDTH = 200;
const MAX_WIDTH = 560;
const defaultWidth = () => (typeof window !== 'undefined' && window.innerWidth >= 1280 ? 240 : 208);

interface Layout {
  section: Section;
  open: boolean;
  width: number;
}

function savedLayout(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
    const wanted = v.section === 'macros' ? 'workflows' : v.section;
    // Plugin panels register after start-up: keep the choice until then.
    const known = SECTIONS.some((s) => s.id === wanted) || (typeof wanted === 'string' && wanted.startsWith('panel:'));
    const width = typeof v.width === 'number' ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, v.width)) : defaultWidth();
    return { section: known ? wanted : 'connections', open: v.open !== false, width };
  } catch {
    return { section: 'connections', open: true, width: defaultWidth() };
  }
}

export function Sidebar({ onConnect, onSettings, onShortcuts, onMigrate }: SidebarProps) {
  const profiles = useConnectionStore((s) => s.profiles);
  const customFrame = useWindowFrame((s) => s.custom);
  const sessions = useConnectionStore((s) => s.sessions);
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const activeProfileId = useConnectionStore((s) => s.activeProfileId);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const isMasterSet = useSecurityStore((s) => s.isMasterSet);
  const isUnlocked = useSecurityStore((s) => s.isUnlocked);
  const lock = useSecurityStore((s) => s.lock);
  const workflowCount = useWorkflowStore((s) => s.workflows.length);
  const loadScripts = useMacroStore((s) => s.loadScripts);
  const allPanels = usePluginStore((s) => s.registeredPanels);
  const panelMeta = usePluginStore((s) => s.panelMeta);
  // Panels a plugin opens only in tabs (manifest "tabOnly") get no button.
  const panels = allPanels.filter((p) => !p.tabOnly);
  const plugins = usePluginStore((s) => s.plugins);
  const pluginUpdates = usePluginCatalogStore((s) => updatable(s.catalog, s.appVersion).length);
  const { navigateLocal, navigateRemote, setActivePane } = useFileSystemStore(useShallow((s) => ({ navigateLocal: s.navigateLocal, navigateRemote: s.navigateRemote, setActivePane: s.setActivePane })));

  const [{ section, open, width }, setLayout] = useState(savedLayout);
  const [resizing, setResizing] = useState(false);
  const setSection = useCallback((next: Section, forceOpen = false) => {
    setLayout((prev) => {
      // Clicking the open section again hides the panel.
      const layout = { ...prev, section: next, open: forceOpen ? true : prev.section === next ? !prev.open : true };
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
      return layout;
    });
  }, []);
  const togglePanel = useCallback(() => {
    setLayout((prev) => {
      const layout = { ...prev, open: !prev.open };
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
      return layout;
    });
  }, []);

  // Ctrl+B shows or hides the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName) || t.closest('.monaco-editor, .xterm'))) return;
        if (dialogOpen()) return;
        e.preventDefault();
        togglePanel();
      }
    };
    const onShow = (e: Event) => {
      const s = (e as CustomEvent).detail as Section | undefined;
      if (s && (SECTIONS.some((x) => x.id === s) || s.startsWith('panel:'))) setSection(s, true);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('show-sidebar-section', onShow);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('show-sidebar-section', onShow);
    };
  }, [togglePanel, setSection]);

  useEffect(() => {
    loadScripts();
  }, [loadScripts]);

  const [vaults, setVaults] = useState<{ id: string; name: string; url: string; token: string; suspended?: boolean }[]>([]);
  const [expandedVaults, setExpandedVaults] = useState<Record<string, boolean>>({});

  const loadVaults = async () => {
    try {
      const vts = await api.getSetting('corporate_vaults');
      if (vts) {
        const parsed = JSON.parse(vts);
        setVaults(parsed);
        // Auto-expand new vaults
        setExpandedVaults((prev) => {
          const next = { ...prev };
          parsed.forEach((v: any) => {
            if (next[v.id] === undefined) next[v.id] = true;
          });
          return next;
        });
      } else {
        setVaults([]);
      }
    } catch (_) {}
  };

  useEffect(() => {
    loadVaults();
  }, [profiles]);

  useVaultSync(vaults, loadVaults, setExpandedVaults);

  const handleExportBackup = async () => {
    try {
      if (await exportEncryptedProfiles()) useToastStore.getState().addToast('Encrypted profile backup exported.', 'success');
    } catch (e: any) {
      useToastStore.getState().addToast('Backup export failed: ' + e, 'error', 8000);
    }
  };

  const handleImportBackup = async () => {
    try {
      if (await importEncryptedProfiles()) {
        useToastStore.getState().addToast('Encrypted profile backup imported.', 'success');
        await loadProfiles();
      }
    } catch (e: any) {
      useToastStore.getState().addToast('Backup import failed: ' + e, 'error', 8000);
    }
  };

  /** Show a folder of this computer in the left pane. */
  const openLocal = async (path: string) => {
    // Never in a plugin page or other tool tab: a files tab comes forward.
    frontAnyFileTab('local');
    const fs = useFileSystemStore.getState();
    setActivePane('local');
    if (fs.leftConnectionId) await fs.setLeftConnectionId(null);
    navigateLocal(path);
  };

  const handlePinClick = async (pin: PinnedItem) => {
    const toast = useToastStore.getState().addToast;
    if (pin.isLocal) {
      // Local bookmarks open on the local disk, even if the left pane is
      // currently showing a server.
      await openLocal(pin.path);
      return;
    }
    if (activeConnection && (activeConnection.connection_id === pin.connectionId || activeConnection.host === pin.host)) {
      const conn = activeConnection.connection_id;
      frontAnyFileTab(conn);
      const fs = useFileSystemStore.getState();
      // A new files tab: show the server in it.
      if (fs.tabs.find((t) => t.id === fs.activeTabId)?.connectionId !== conn) fs.updateTabConnection(conn, activeConnection.host);
      setActivePane('remote');
      navigateRemote(conn, pin.path);
      return;
    }
    const profile = profiles.find((p) => p.id === pin.connectionId) || profiles.find((p) => p.host === pin.host);
    if (!profile) {
      toast('The saved connection for this bookmark no longer exists.', 'warning', 6000);
      return;
    }
    toast(`Opening "${profile.name}"…`, 'info', 3000);
    try {
      await openProfile(profile, pin.path);
    } catch (err) {
      toast('Failed to connect: ' + err, 'error', 10000);
    }
  };

  /** Drag the panel's right edge to resize it. */
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startWidth = width;
    const move = (ev: PointerEvent) => {
      const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + ev.clientX - startX));
      setLayout((prev) => ({ ...prev, width: w }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      setResizing(false);
      setLayout((prev) => {
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(prev));
        return prev;
      });
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const resizeBy = (delta: number) =>
    setLayout((prev) => {
      const layout = { ...prev, width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, prev.width + delta)) };
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
      return layout;
    });

  const openCount = Object.keys(sessions).length;
  // Another section: its content fades in.
  const sectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => settle(sectionRef.current, 0.3, 150), [section]);
  const panelOpen = section.startsWith('panel:') ? panels.find((p) => panelSection(p.pluginId, p.id) === section) : undefined;
  const pluginName = (id: string) => plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id;
  const current = panelOpen
    ? { id: section, label: panelOpen.title, icon: null }
    : (SECTIONS.find((s) => s.id === section) ?? SECTIONS.find((s) => s.id === 'plugins')!);

  const headerAction = (() => {
    const cls =
      'p-1 rounded-md text-text-muted hover:text-brand-500 hover:bg-surface-hover border-none bg-transparent cursor-pointer';
    if (section === 'connections')
      return (
        <button type="button" onClick={onConnect} className={cls} title="New connection" aria-label="New connection">
          <Plus size={14} />
        </button>
      );
    if (section === 'workflows')
      return (
        <button type="button" onClick={newWorkflow} className={cls} title="New workflow" aria-label="New workflow">
          <Plus size={14} />
        </button>
      );
    if (section === 'plugins') return <PluginsViewActions />;
    if (panelOpen)
      return (
        <button
          type="button"
          onClick={() => useFileSystemStore.getState().addPluginPanelTab(panelOpen.pluginId, panelOpen.id, panelOpen.title)}
          className={cls}
          title="Open in a tab"
          aria-label={`Open ${panelOpen.title} in a tab`}
        >
          <ExternalLink size={13} />
        </button>
      );
    return null;
  })();

  return (
    <div className="flex h-full shrink-0 select-none text-xs">
      {/* Activity bar */}
      <nav aria-label="Sidebar" data-region="Sidebar" className="flex flex-col items-center gap-1 w-12 py-2 bg-surface-2 border-r border-border shrink-0">
        {/* The logo is in the title bar when the app draws its own. */}
        {!customFrame && (
          <img src="/filepilotico.png" alt="" className="w-7 h-7 object-contain mb-1" title={`FilePilot v${__APP_VERSION__}`} />
        )}
        <ActivityButton label="New connection" hint="Quick Connect (Ctrl+N)" icon={<Plus size={18} />} onClick={onConnect} tone="primary" />
        <div className="w-6 my-1 border-t border-border" />
        {SECTIONS.map((s) => (
          <ActivityButton
            key={s.id}
            label={s.label}
            hint={section === s.id && open ? 'Click to hide (Ctrl+B)' : undefined}
            icon={s.icon}
            active={open && section === s.id}
            onClick={() => setSection(s.id)}
            ariaControls="sidebar-panel"
            badge={s.id === 'workflows' ? workflowCount : s.id === 'plugins' && pluginUpdates ? pluginUpdates : undefined}
            dot={s.id === 'connections' && openCount > 0 ? 'var(--color-accent-green)' : undefined}
          />
        ))}
        {/* Each plugin panel has its own button, like an editor's extension views. */}
        {panels.length > 0 && <div className="w-6 my-1 border-t border-border" />}
        {panels.map((p) => {
          const id = panelSection(p.pluginId, p.id);
          // FilePilotAPI.panel(id).setBadge / setTitle.
          const meta = panelMeta[`${p.pluginId}:${p.id}`];
          return (
            <ActivityButton
              key={id}
              label={meta?.title || p.title}
              hint={section === id && open ? `${pluginName(p.pluginId)} · click to hide` : `From ${pluginName(p.pluginId)}`}
              icon={<PluginPanelMark pluginId={p.pluginId} icon={p.icon} />}
              active={open && section === id}
              onClick={() => setSection(id)}
              ariaControls="sidebar-panel"
              badge={meta?.badge}
              badgeTone={meta?.tone}
            />
          );
        })}
        <div className="w-6 my-1 border-t border-border" />
        <ActivityButton label="Migration wizard" hint="Copy or move a whole folder" icon={<CloudLightning size={17} />} onClick={onMigrate} />

        <div className="flex-1" />
        {isMasterSet && (
          <ActivityButton
            label={isUnlocked ? 'Saved passwords unlocked' : 'Saved passwords locked'}
            hint={isUnlocked ? 'Click to lock now' : 'Unlocks with your master password when needed'}
            icon={isUnlocked ? <LockOpen size={16} /> : <Lock size={16} />}
            dot={isUnlocked ? 'var(--color-accent-green)' : 'var(--color-accent-red)'}
            onClick={() => {
              if (!isUnlocked) return;
              lock();
              useToastStore.getState().addToast('Saved passwords locked.', 'success');
            }}
          />
        )}
        <ActivityButton
          label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          icon={theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          onClick={toggleTheme}
        />
        <ActivityButton label="Keyboard shortcuts" hint="?" icon={<Keyboard size={16} />} onClick={onShortcuts} />
        <ActivityButton label="Settings" icon={<Settings size={16} />} onClick={onSettings} />
      </nav>

      {/* Panel */}
      {open && (
        <aside
          id="sidebar-panel"
          data-exit="collapse-x"
          aria-label={current.label}
          data-region="Sidebar panel"
          style={{ width }}
          className="relative flex flex-col shrink-0 bg-surface-1 border-r border-border min-h-0 fp-expand-x"
        >
          {/* The resize handle on the right edge (arrow keys work too). */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the side panel"
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH}
            aria-valuenow={width}
            tabIndex={0}
            onPointerDown={startResize}
            onDoubleClick={() => resizeBy(defaultWidth() - width)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') resizeBy(-16);
              if (e.key === 'ArrowRight') resizeBy(16);
            }}
            title="Drag to resize (double-click: default width)"
            // Green on hover, while dragged, and when reached by keyboard (as every divider).
            className={`absolute top-0 -right-[3px] w-[5px] h-full z-10 cursor-col-resize focus:outline-none transition-colors duration-100 ${
              resizing ? 'bg-brand-500/55' : 'hover:bg-brand-500/40 focus-visible:bg-brand-500/40'
            }`}
          />
          <div className="flex items-center gap-1 h-10 px-3 border-b border-border shrink-0">
            <h2 className="flex-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary truncate">{current.label}</h2>
            {headerAction}
            <button
              type="button"
              onClick={togglePanel}
              title="Hide panel (Ctrl+B)"
              aria-label="Hide panel"
              className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
            >
              <PanelLeftClose size={14} />
            </button>
          </div>
          <div ref={sectionRef} className={`flex-1 min-h-0 ${panelOpen ? 'flex flex-col overflow-hidden' : 'overflow-y-auto px-2 py-2'}`}>
            {section === 'connections' && (
              <div className="space-y-4">
                <SavedConnections
                  onConnect={onConnect}
                  onPinClick={handlePinClick}
                  onImportBackup={handleImportBackup}
                  onExportBackup={handleExportBackup}
                />
                <VaultConnections
                  vaults={vaults}
                  profiles={profiles}
                  expanded={expandedVaults}
                  setExpanded={setExpandedVaults}
                  activeProfileId={activeProfileId}
                  onPinClick={handlePinClick}
                />
              </div>
            )}
            {section === 'workflows' && <WorkflowsPanel />}
            {(section === 'plugins' || (section.startsWith('panel:') && !panelOpen)) && <PluginsView />}
            {panelOpen && <SidebarPluginPanel key={section} pluginId={panelOpen.pluginId} panelId={panelOpen.id} />}
          </div>
        </aside>
      )}
    </div>
  );
}

/** Connections synced from company vaults, by vault. */
function VaultConnections({
  vaults,
  profiles,
  expanded,
  setExpanded,
  activeProfileId,
  onPinClick,
}: {
  vaults: { id: string; name: string; suspended?: boolean }[];
  profiles: ConnectionProfile[];
  expanded: Record<string, boolean>;
  setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  activeProfileId: string | null;
  onPinClick: (pin: PinnedItem) => void;
}) {
  if (vaults.length === 0) return null;
  const byVault: Record<string, ConnectionProfile[]> = Object.fromEntries(vaults.map((v) => [v.id, []]));
  for (const p of profiles) {
    if (!p.tags?.includes('enterprise')) continue;
    const vaultId = p.tags.find((t) => t.startsWith('vault:'))?.substring(6);
    if (vaultId && byVault[vaultId]) byVault[vaultId].push(p);
  }
  return (
    <div className="space-y-1 border-t border-border pt-3">
      <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted px-2 block text-left">Company vaults</span>
      <div className="space-y-2 mt-1">
        {vaults.map((v) => {
          const items = byVault[v.id] || [];
          const isExpanded = expanded[v.id] !== false;
          return (
            <div key={v.id} className="space-y-1 pl-1 text-left">
              <button
                onClick={() => setExpanded((prev) => ({ ...prev, [v.id]: !isExpanded }))}
                aria-expanded={isExpanded}
                className="flex items-center justify-between w-full px-2 py-1 hover:bg-surface-hover rounded-lg text-left text-text-secondary cursor-pointer border-none bg-transparent transition-colors"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Shield size={11} className="text-brand-500 shrink-0" />
                  <span className="font-bold text-[11px] uppercase tracking-wider truncate">{v.name}</span>
                  <span className="text-[11px] bg-brand-500/10 text-brand-500 px-1.5 py-0.5 rounded-full shrink-0 font-bold">{items.length}</span>
                </div>
                <ChevronRight size={11} className={`shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`} />
              </button>
              {isExpanded && (
                <div className="pl-2.5 space-y-0.5">
                  {items.length === 0 ? (
                    <p className="text-[11px] text-text-muted italic px-2 py-1 text-left">No profiles in this vault.</p>
                  ) : (
                    items.map((profile) => (
                      <ProfileItem
                        key={profile.id}
                        profile={profile}
                        isActive={activeProfileId === profile.id}
                        onPinClick={onPinClick}
                        isSuspended={!!v.suspended}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A plugin panel's button: the plugin's own picture when it has one, else the panel's icon. */
function PluginPanelMark({ pluginId, icon }: { pluginId: string; icon?: string }) {
  const picture = usePluginStore((s) => safeIcon(s.plugins.find((p) => p.manifest.id === pluginId)?.icon));
  if (!picture) return <PanelIcon name={icon} />;
  return <img src={picture} alt="" aria-hidden draggable={false} className="w-[20px] h-[20px] rounded-[5px] object-contain" />;
}
