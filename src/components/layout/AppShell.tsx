import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { FolderViewWatcher, TextDiffHost } from '../plugins/FolderViews';
import { settle } from '../../lib/motion';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { installServerLinks, OPEN_URL_EVENT } from '../../lib/serverLinks';
import type { ServerUrl } from '../../lib/serverUrl';
import { Sidebar } from './Sidebar';
import { Toolbar } from './Toolbar';
import { TabBar } from './TabBar';
import { StatusBar } from './StatusBar';
import { DualPaneView } from '../../views/DualPaneView';
import { ConnectionModal } from '../connection/ConnectionModal';
import { SplitPane } from './SplitPane';
import { TransferPanel } from '../transfer/TransferPanel';
import { Tour } from './Tour';
import { MasterPasswordModal } from '../connection/MasterPasswordModal';
import { useSecurityStore } from '../../stores/securityStore';
// Loaded when first opened, not with the app.
const SettingsModal = lazy(() => import('./SettingsModal').then((m) => ({ default: m.SettingsModal })));
import { ShortcutsModal } from './ShortcutsModal';
import { SearchModal } from '../file-browser/SearchModal';
import { useFileSystemStore, isToolTab, toolInFront, type FileSystemTab } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import type { ConnectionProfile } from '../../types/connection';
import { toggleDevtools } from '../../lib/tauri-api';
import { CommandPalette } from './CommandPalette';
import { PluginShortcuts } from '../plugins/PluginShortcuts';
import { useAlertStore } from '../../stores/alertStore';
import { AlertContainer } from './AlertContainer';
import { ToastContainer } from './ToastContainer';
import { McpApprovalDialog } from './McpApprovalDialog';
const MigrationWizardModal = lazy(() => import('./MigrationWizardModal').then((m) => ({ default: m.MigrationWizardModal })));
import { MacroEditorTabPane } from './MacroEditorTabPane';
import { MacroDocsTabPane } from './MacroDocsTabPane';
import { PluginPanelTabPane } from './PluginPanelTabPane';
import { PluginDocsTabPane } from './PluginDocsTabPane';
import { PluginDetailsTabPane } from '../plugins/PluginDetailsTabPane';
import { PluginInstallHost } from '../plugins/PluginInstallDialog';
import { PluginUiHost } from '../plugins/PluginUiHost';
import { SshMacroEditorTabPane } from './SshMacroEditorTabPane';

import { useThemeStore } from '../../stores/themeStore';
import { UpdateBanner } from './UpdateBanner';
import { TitleBar, WindowOutline } from './TitleBar';
import { WorkflowEditorTabPane, runByHand } from '../workflows/WorkflowEditorTabPane';
import { NewWorkflowDialog } from '../workflows/NewWorkflowDialog';
import { shortcutFromEvent } from '../workflows/TriggerEditor';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useA11yPrefs } from '../../lib/a11yPrefs';
import { dialogOpen, isTypingTarget } from '../../lib/shortcuts';
import { fileListCommand, focusFileList } from '../../lib/fileActions';

// alert() from plugins and macro scripts shows the app's own dialog instead of
// the browser one. (App code uses typed toasts; the type here is a guess from
// the wording, which is fine for third-party messages.)
if (typeof window !== 'undefined') {
  window.alert = (message: any) => {
    const msg = String(message);
    let type: 'info' | 'success' | 'warning' | 'error' = 'info';
    const lower = msg.toLowerCase();
    if (lower.includes('fail') || lower.includes('error') || lower.includes('invalid') || lower.includes('denied')) {
      type = 'error';
    } else if (
      lower.includes('success') ||
      lower.includes('complete') ||
      lower.includes('imported') ||
      lower.includes('exported') ||
      lower.includes('created') ||
      lower.includes('test successful') ||
      lower.includes('unlocked')
    ) {
      type = 'success';
    } else if (lower.includes('warn') || lower.includes('please') || lower.includes('select') || lower.includes('choose') || lower.includes('compressing') || lower.includes('extracting')) {
      type = 'warning';
    }
    useAlertStore.getState().addAlert(msg, type);
  };
}

/** The content of a tool tab (workflow, plugin page, guide, …). */
function toolPane(tab: FileSystemTab) {
  switch (tab.type) {
    case 'macro-editor':
      return <MacroEditorTabPane key={tab.id} tab={tab} />;
    case 'macro-docs':
      return <MacroDocsTabPane key={tab.id} />;
    case 'plugin-panel':
      return <PluginPanelTabPane key={tab.id} tab={tab} />;
    case 'plugin-details':
      return <PluginDetailsTabPane key={tab.id} pluginId={tab.pluginId ?? ''} />;
    case 'plugin-docs':
      return <PluginDocsTabPane key={tab.id} />;
    case 'ssh-macro-editor':
      return <SshMacroEditorTabPane key={tab.id} tab={tab} />;
    case 'workflow-editor':
      return <WorkflowEditorTabPane key={tab.id} tab={tab} />;
    default:
      return null;
  }
}

export function AppShell() {
  const theme = useThemeStore((s) => s.theme);
  const [showConnectionModal, setShowConnectionModal] = useState(false);
  const [connectionUrl, setConnectionUrl] = useState<ServerUrl | null>(null);
  // sftp:// and ftp:// links opened from elsewhere.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let live = true;
    void installServerLinks().then((u) => (live ? (stop = u) : u()));
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  const [editingProfile, setEditingProfile] = useState<ConnectionProfile | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<string>('general');
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showMigrationModal, setShowMigrationModal] = useState(false);
  const [showNewWorkflow, setShowNewWorkflow] = useState<{ recipe?: string } | null>(null);

  // "New workflow" from the sidebar, the palette and the guide (maybe at a recipe).
  useEffect(() => {
    const open = (e: Event) => setShowNewWorkflow((e as CustomEvent<{ recipe?: string } | undefined>).detail ?? {});
    window.addEventListener('open-new-workflow', open);
    return () => window.removeEventListener('open-new-workflow', open);
  }, []);

  // Workflows' own shortcuts (Ctrl+Alt+… set in their "When").
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target) || dialogOpen()) return;
      const shortcut = shortcutFromEvent(e);
      if (!shortcut) return;
      const wf = useWorkflowStore
        .getState()
        .workflows.find((w) => w.enabled && w.trigger.type === 'manual' && w.trigger.shortcut === shortcut);
      if (!wf) return;
      e.preventDefault();
      void runByHand(wf.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [bottomExpanded, setBottomExpandedState] = useState(
    () => localStorage.getItem('filepilot_bottom_panel_collapsed') !== 'true'
  );
  const setBottomExpanded = (v: boolean) => {
    setBottomExpandedState(v);
    localStorage.setItem('filepilot_bottom_panel_collapsed', v ? 'false' : 'true');
  };
  
  const checkStatus = useSecurityStore((s) => s.checkStatus);
  const isMasterSet = useSecurityStore((s) => s.isMasterSet);
  const isUnlocked = useSecurityStore((s) => s.isUnlocked);
  const checking = useSecurityStore((s) => s.checking);

  // File system store bindings for keybindings
  const activePane = useFileSystemStore((s) => s.activePane);
  const activeTab = useFileSystemStore((s) => s.tabs.find(t => t.id === s.activeTabId));
  // Another tab in front: its page fades in rather than snapping.
  const tabBodyRef = useRef<HTMLDivElement>(null);
  const frontTabId = activeTab?.id;
  useEffect(() => settle(tabBodyRef.current, 0.3, 150), [frontTabId]);
  const refreshLocal = useFileSystemStore((s) => s.refreshLocal);
  const refreshRemote = useFileSystemStore((s) => s.refreshRemote);
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  
  const searchOpen = useFileSystemStore((s) => s.searchOpen);
  const setSearchOpen = useFileSystemStore((s) => s.setSearchOpen);
  const showMessageLog = useFileSystemStore((s) => s.showMessageLog);
  const showTransferPanel = useFileSystemStore((s) => s.showTransferPanel);

  const showLocalPreview = useFileSystemStore((s) => s.showLocalPreview);
  const showRemotePreview = useFileSystemStore((s) => s.showRemotePreview);
  const setShowLocalPreview = useFileSystemStore((s) => s.setShowLocalPreview);
  const setShowRemotePreview = useFileSystemStore((s) => s.setShowRemotePreview);

  const setCommandPaletteOpen = useFileSystemStore((s) => s.setCommandPaletteOpen);
  const setFilePaletteOpen = useFileSystemStore((s) => s.setFilePaletteOpen);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  // Auto-route to a file-browser tab when a remote connection succeeds
  useEffect(() => {
    if (activeConnection) {
      const store = useFileSystemStore.getState();
      const currentTab = store.tabs.find(t => t.id === store.activeTabId);
      
      // If no active tab or if the active tab is macro editor/docs, switch to/create a file browser tab
      if (!currentTab || currentTab.type === 'macro-editor' || currentTab.type === 'macro-docs') {
        const fileTab = store.tabs.find(t => !t.type || t.type === 'file-browser');
        if (fileTab) {
          store.setActiveTabId(fileTab.id);
        } else {
          store.addTab(activeConnection.host || 'Remote Session', activeConnection.connection_id);
        }
      }
    }
  }, [activeConnection]);

  // Listen to window events from the Command Palette
  useEffect(() => {
    const onOpenConn = () => {
      setEditingProfile(null);
      setConnectionUrl(null);
      setShowConnectionModal(true);
    };
    // A server link for a server not saved yet: the form, filled in.
    const onOpenUrl = (e: Event) => {
      setEditingProfile(null);
      setConnectionUrl((e as CustomEvent<ServerUrl>).detail);
      setShowConnectionModal(true);
    };
    // Edit a saved connection: detail = profile id.
    const onEditProfile = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const profile = useConnectionStore.getState().profiles.find((p) => p.id === id);
      if (!profile) return;
      setEditingProfile(profile);
      setShowConnectionModal(true);
    };
    const onOpenSettings = (e: Event) => {
      const customEvent = e as CustomEvent;
      const initialTab = customEvent.detail?.tab || 'general';
      // Plugins moved to the sidebar.
      if (initialTab === 'plugins') {
        window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: 'plugins' }));
        return;
      }
      setSettingsInitialTab(initialTab);
      setShowSettingsModal(true);
    };
    const onOpenShortcuts = () => setShowShortcutsModal(true);
    const onOpenMigration = () => setShowMigrationModal(true);

    window.addEventListener('open-connection-modal', onOpenConn);
    window.addEventListener(OPEN_URL_EVENT, onOpenUrl);
    window.addEventListener('edit-connection-profile', onEditProfile);
    window.addEventListener('open-settings-modal', onOpenSettings);
    window.addEventListener('open-shortcuts-modal', onOpenShortcuts);
    window.addEventListener('open-migration-modal', onOpenMigration);

    return () => {
      window.removeEventListener('open-connection-modal', onOpenConn);
      window.removeEventListener(OPEN_URL_EVENT, onOpenUrl);
      window.removeEventListener('edit-connection-profile', onEditProfile);
      window.removeEventListener('open-settings-modal', onOpenSettings);
      window.removeEventListener('open-shortcuts-modal', onOpenShortcuts);
      window.removeEventListener('open-migration-modal', onOpenMigration);
    };
  }, []);

  // Bind global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;

      const key = e.key.toLowerCase();
      const refreshActive = () => {
        if (activePane === 'local') refreshLocal();
        else if (activeConnection) refreshRemote(activeConnection.connection_id);
      };

      // DevTools toggle shortcut (Ctrl+Shift+D) — works everywhere
      if (isCtrl && e.shiftKey && key === 'd') {
        e.preventDefault();
        toggleDevtools().catch(console.error);
        return;
      }

      // Bigger / smaller / normal size: anywhere, also while typing.
      if (isCtrl && !e.altKey && ['=', '+', '-', '_', '0'].includes(e.key)) {
        e.preventDefault();
        const prefs = useA11yPrefs.getState();
        if (e.key === '0') prefs.setZoom(1);
        else if (e.key === '-' || e.key === '_') prefs.zoomOut();
        else prefs.zoomIn();
        return;
      }

      // F5 and Ctrl+R would reload the whole app in the web view: they
      // refresh the file list instead (a file list handles them itself).
      // A plugin page, workflow or guide in front: file shortcuts have no
      // folder to act on (only the hidden one of that tab). They still keep
      // the web view's own meaning (print, find, reload) away.
      const noFiles = toolInFront();

      if (e.key === 'F5' || (isCtrl && key === 'r')) {
        e.preventDefault();
        if (!noFiles && !isTypingTarget(e.target) && !dialogOpen()) refreshActive();
        return;
      }

      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      // A dialog is open: only Escape, and ? / F1 to close the shortcuts list.
      if (dialogOpen() && e.key !== 'Escape') {
        if (e.key === '?' || e.key === 'F1') {
          e.preventDefault();
          setShowShortcutsModal(false);
        }
        return;
      }


      if ((isCtrl && e.shiftKey && e.key.toLowerCase() === 'p') || (isCtrl && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if (isCtrl && e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (noFiles) return;
        if (activePane === 'local') {
          setShowLocalPreview(!showLocalPreview);
        } else {
          setShowRemotePreview(!showRemotePreview);
        }
      } else if (isCtrl && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (!noFiles) setFilePaletteOpen(true);
      } else if (isCtrl && key === 'n' && e.shiftKey) {
        e.preventDefault();
        if (!noFiles) fileListCommand(activePane, 'new-folder');
      } else if (isCtrl && key === 'n') {
        e.preventDefault();
        setEditingProfile(null);
        setShowConnectionModal(true);
      } else if (isCtrl && (key === 's' || e.key === ',')) {
        e.preventDefault();
        setShowSettingsModal(true);
      } else if (isCtrl && key === 'f') {
        e.preventDefault();
        if (!noFiles) setSearchOpen(true);
      } else if (isCtrl && !e.shiftKey && !e.altKey && (e.key === '1' || e.key === '2')) {
        // Left / right file list (when the tab shows files).
        e.preventDefault();
        focusFileList(e.key === '1' ? 'local' : 'remote');
      } else if (isCtrl && (key === 'j' || e.key === '`')) {
        e.preventDefault();
        const fs = useFileSystemStore.getState();
        if (fs.showMessageLog || fs.showTransferPanel) {
          if (fs.showMessageLog) fs.toggleMessageLog();
          if (fs.showTransferPanel) fs.toggleTransferPanel();
        } else {
          fs.toggleTransferPanel();
        }
      } else if (e.key === '?' || e.key === 'F1') {
        e.preventDefault();
        setShowShortcutsModal((prev) => !prev);
      } else if (e.key === 'Escape') {
        setShowConnectionModal(false);
        setShowSettingsModal(false);
        setShowShortcutsModal(false);
        setShowMigrationModal(false);
        setSearchOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activePane,
    activeConnection,
    showLocalPreview,
    showRemotePreview,
    setSearchOpen,
    setShowLocalPreview,
    setShowRemotePreview,
    refreshLocal,
    refreshRemote,
    setCommandPaletteOpen,
    setFilePaletteOpen,
  ]);

  return (
    <div className={`flex flex-col h-screen w-screen overflow-hidden bg-surface-0 theme-${theme}`}>
      <TitleBar />
      <UpdateBanner />
      <div className="flex flex-1 min-h-0">
      <Sidebar
        onConnect={() => {
          setEditingProfile(null);
          setShowConnectionModal(true);
        }}
        onSettings={() => setShowSettingsModal(true)}
        onShortcuts={() => setShowShortcutsModal(true)}
        onMigrate={() => setShowMigrationModal(true)}
      />

      {/* Main content area */}
      <main className="flex flex-col flex-1 min-w-0 bg-surface-0">
        <h1 className="sr-only">FilePilot</h1>
        <Toolbar />

        {/* TabBar and Workspace Wrapper (Edge-to-Edge) */}
        <div className="flex-1 flex flex-col min-h-0 bg-surface-0 overflow-hidden">
          {/* TabBar: sits directly at the top inside the sheet */}
          <TabBar />
          {/* A page that fails to draw shows why, in its place (the tabs stay usable). */}
          <ErrorBoundary what="This tab" resetKey={activeTab?.id}>
          <div ref={tabBodyRef} className="flex-1 flex flex-col min-h-0">
          {(() => {
            // A tool: its own page, full size.
            if (activeTab && isToolTab(activeTab)) return toolPane(activeTab);
            const files = (() => {
              const showBottom = showMessageLog || showTransferPanel;
              if (showBottom && bottomExpanded) {
                // The bottom panel keeps its own height (remembered); the
                // file panes get the rest of the window.
                return (
                  <SplitPane direction="vertical" anchor="end" initialSize={240} minSize={120} storageKey="filepilot_bottom_panel_height">
                    <DualPaneView />
                    <TransferPanel expanded onExpandedChange={setBottomExpanded} />
                  </SplitPane>
                );
              }
              if (showBottom) {
                // Collapsed: only the panel's header bar remains.
                return (
                  <div className="flex-1 flex flex-col min-h-0">
                    <div className="flex-1 min-h-0"><DualPaneView /></div>
                    <TransferPanel expanded={false} onExpandedChange={setBottomExpanded} />
                  </div>
                );
              }
              return <DualPaneView />;
            })();
            return files;
          })()}
          </div>
          </ErrorBoundary>
        </div>

        {/* Status bar */}
        <StatusBar />
        <FolderViewWatcher />
        <TextDiffHost />
      </main>

      {/* Connection modal */}
      {showConnectionModal && (
        <ConnectionModal
          key={editingProfile?.id ?? (connectionUrl ? `url:${connectionUrl.host}` : 'new')}
          editProfile={editingProfile}
          fromUrl={connectionUrl}
          onClose={() => {
            setShowConnectionModal(false);
            setEditingProfile(null);
            setConnectionUrl(null);
          }}
        />
      )}

      {/* Onboarding info flow */}
      {/* The first-run tour (replaces the old welcome slides). */}
      <Tour />

      {/* Master Password unlock prompt on startup */}
      {isMasterSet && !isUnlocked && !checking && (
        <MasterPasswordModal
          isOpen={true}
          onClose={() => {}} // Non-dismissible
          mode="unlock"
        />
      )}

      {/* Settings modal */}
      {showSettingsModal && (
        <Suspense fallback={null}>
          <SettingsModal onClose={() => setShowSettingsModal(false)} initialTab={settingsInitialTab as any} />
        </Suspense>
      )}

      {/* Keyboard Shortcuts modal */}
      {showShortcutsModal && (
        <ShortcutsModal onClose={() => setShowShortcutsModal(false)} />
      )}

      {/* Search Modal */}
      {searchOpen && (
        <SearchModal isOpen={searchOpen} onClose={() => setSearchOpen(false)} />
      )}

      {/* Command Palette Overlay */}
      <CommandPalette />
      <PluginShortcuts />

      {/* Migration Wizard Modal */}
      {showNewWorkflow && <NewWorkflowDialog recipeId={showNewWorkflow.recipe} onClose={() => setShowNewWorkflow(null)} />}
      {showMigrationModal && (
        <Suspense fallback={null}>
          <MigrationWizardModal onClose={() => setShowMigrationModal(false)} />
        </Suspense>
      )}

      {/* Alert Modals Overlay */}
      <AlertContainer />
      <McpApprovalDialog />
      <PluginInstallHost />
      <PluginUiHost />
      <ToastContainer />
      <WindowOutline />
      </div>
    </div>
  );
}
