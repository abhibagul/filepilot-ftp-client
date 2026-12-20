import { installQuitGuard } from './lib/quitGuard';
import { installBackground } from './lib/background';
import { installTaskbarProgress } from './lib/taskbarProgress';
import { startPluginUpdates } from './stores/pluginCatalogStore';
import { installPluginUploads } from './lib/pluginUploads';
import { WINDOW_SHOWN_EVENT } from './components/ui/BrandMark';
import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { initDefaultLocalPath, useFileSystemStore } from './stores/fileSystemStore';
import { useConnectionStore } from './stores/connectionStore';
import { useTransferStore } from './stores/transferStore';
import { usePluginStore } from './stores/pluginStore';
import { useMacroStore } from './stores/macroStore';
import { startAutomations } from './stores/automationStore';
import { activateWorkflows } from './lib/workflows/activate';
import { AppShell } from './components/layout/AppShell';
import type { TransferProgress } from './types/transfer';
import * as api from './lib/tauri-api';
import './index.css';

import { CustomModalContainer } from './components/layout/CustomModalContainer';
import { PasswordPromptDialog } from './components/connection/PasswordPromptDialog';
import { SshKeySetupDialog } from './components/connection/SshKeySetupDialog';
import { ConnectionTestDialog } from './components/layout/sidebar/ConnectionTestDialog';
import { installProductionGuard } from './lib/productionGuard';
import { restoreSession } from './lib/sessionRestore';
import { watchRefusedUploads } from './lib/sudoUpload';
import { SudoDialog } from './components/layout/SudoDialog';
import { BinDialog } from './components/file-browser/BinDialog';
import { ChangedDialog } from './components/file-browser/ChangedDialog';
import { PasteConflictHost } from './components/file-browser/PasteConflictHost';
import { useSafetyStore } from './lib/safety';
import { installUndoKey } from './lib/undo';
import { installHistoryKeys } from './lib/folderHistory';
import { startTourOnce } from './components/layout/Tour';

installProductionGuard();

let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
/** Servers that finished transfers since the last refresh. */
const finishedOn = new Set<string>();

/** Re-list this computer and the servers transfers finished on (tabs behind list again when shown). */
const refreshAfterTransfers = () => {
  if (refreshTimeout) clearTimeout(refreshTimeout);
  refreshTimeout = null;
  const { refreshLocal, refreshRemote } = useFileSystemStore.getState();
  refreshLocal().catch(console.error);
  const ids = new Set(finishedOn);
  finishedOn.clear();
  const focused = useConnectionStore.getState().activeConnection?.connection_id;
  if (focused) ids.add(focused);
  for (const id of ids) {
    if (useConnectionStore.getState().sessions[id]) refreshRemote(id).catch(console.error);
  }
};

const triggerDebouncedRefresh = () => {
  if (refreshTimeout) clearTimeout(refreshTimeout);
  refreshTimeout = setTimeout(refreshAfterTransfers, 2000);
};

export default function App() {
  const navigateLocal = useFileSystemStore((s) => s.navigateLocal);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const updateTransfer = useTransferStore((s) => s.updateTransfer);
  const setOnlineStatus = useTransferStore((s) => s.setOnlineStatus);
  const processOfflineQueue = useTransferStore((s) => s.processOfflineQueue);

  // Uploads refused for lack of permission on an SSH server: offer to finish them with sudo.
  useEffect(() => watchRefusedUploads(), []);
  // The safety switches (bin, undo, previews…).
  useEffect(() => void useSafetyStore.getState().load().catch(() => {}), []);
  // Ctrl+Z: undo the last rename or delete.
  useEffect(() => installUndoKey(), []);
  // Alt+← / Alt+→ and the mouse's back and forward buttons in the file panes.
  useEffect(() => installHistoryKeys(), []);
  // Closing with transfers running or unsaved edits asks first.
  useEffect(() => installQuitGuard(), []);
  // Running in the background: the tray and its settings.
  useEffect(() => void installBackground(), []);
  // Transfers fill the taskbar button, as an installer's does.
  useEffect(() => installTaskbarProgress(), []);
  // Plugin updates: looked for soon after start and every few hours.
  useEffect(() => startPluginUpdates(), []);
  // Plugins with the "uploads" permission hear about finished uploads.
  useEffect(() => installPluginUploads(), []);
  // The first-run tour, once.
  useEffect(() => startTourOnce(), []);

  useEffect(() => {
    // Initialize Plugin system
    usePluginStore.getState().initializePlugins();

    // Start in the user's home folder.
    initDefaultLocalPath().then((home) => navigateLocal(home));

    // Load saved profiles and scripts, then reopen the last session's tabs.
    useMacroStore.getState().loadScripts();
    loadProfiles()
      .then(() => restoreSession())
      .catch(() => {});

    // Load scripts, then start the automations (they run "app started" rules
    // once; starting twice in React dev StrictMode is ignored).
    useMacroStore.getState().loadScripts();
    const startupTimer = setTimeout(() => {
      startAutomations();
      // Macros, automations and scheduled jobs become workflows (once).
      void activateWorkflows();
    }, 1000);

    // The page has drawn: the app swaps the splash for this window as soon as
    // starting up has finished.
    const splashTimer = setTimeout(async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('close_splashscreen');
        // The window is on screen now: the title bar's mark plays its intro.
        window.setTimeout(() => window.dispatchEvent(new Event(WINDOW_SHOWN_EVENT)), 250);
      } catch (err) {
        console.error('Failed to transition from splashscreen to main window:', err);
      }
    }, 100);

    // Listen for transfer progress events from Rust backend
    // Progress arrives many times a second per transfer: applied in batches,
    // up to ten times a second, so the window redraws once per batch.
    const onProgress = (payload: TransferProgress) => {
      updateTransfer(payload);

      const status = payload.status;
      const isFinished = status === 'completed' || status === 'failed';

      // Auto-refresh file lists upon successful transfer completion!
      if (status === 'completed') {
        if (payload.connection_id) finishedOn.add(payload.connection_id);
        const activeTransfers = useTransferStore.getState().transfers;
        if (activeTransfers.size === 0) {
          // The queue is empty: refresh now rather than after the pause.
          refreshAfterTransfers();
        } else {
          // Otherwise, schedule debounced refresh
          triggerDebouncedRefresh();
        }
      }

      if (isFinished) {
        // Attribute the transfer to the server it ran on (not to whichever
        // connection happens to be focused now).
        const connId = payload.connection_id || null;
        const activeProfileId = connId ? useConnectionStore.getState().sessions[connId]?.profileId ?? null : null;
        if (activeProfileId) {
          const profiles = useConnectionStore.getState().profiles;
          const profile = profiles.find(p => p.id === activeProfileId);
          if (profile && profile.tags) {
            const vaultTag = profile.tags.find((t: string) => t.startsWith('vault:'));
            if (vaultTag) {
              const vaultId = vaultTag.substring(6);
              api.getSetting('corporate_vaults').then(vts => {
                if (vts) {
                  const vaults = JSON.parse(vts);
                  const vault = vaults.find((v: any) => v.id === vaultId);
                  if (vault) {
                    try {
                      const origin = new URL(vault.url).origin;
                      fetch(`${origin}/v1/audit/log`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          token: vault.token,
                          connectionId: connId,
                          filePath: `${payload.source_path} ➔ ${payload.dest_path}`,
                          fileSize: payload.total_bytes || 0,
                          action: payload.is_upload ? 'upload' : 'download',
                          status: status === 'completed' ? 'success' : 'failed',
                          errorMessage: payload.error || null
                        })
                      }).catch(err => console.error('[Vault Audit Log Error]', err));

                      // If successful upload, read the local file and save a file version backup
                      if (status === 'completed' && payload.is_upload) {
                        api.readFileContent('local', payload.source_path).then(content => {
                          fetch(`${origin}/v1/files/version`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              token: vault.token,
                              connectionId: activeProfileId,
                              profileName: profile.name,
                              filePath: payload.dest_path,
                              content
                            })
                          }).catch(err => console.error('[Vault Version Save Error]', err));
                        }).catch(err => {
                          console.debug('[Version control] Skipping backup (likely binary or unreadable):', err);
                        });
                      }
                    } catch (urlErr) {
                      console.error('[Vault URL Parse Error]', urlErr);
                    }
                  }
                }
              }).catch(err => console.error('[Vault Settings Read Error]', err));
            }
          }
        }
      }
    };
    let pendingProgress: TransferProgress[] = [];
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    const flushProgress = () => {
      progressTimer = null;
      const batch = pendingProgress;
      pendingProgress = [];
      for (const p of batch) onProgress(p);
    };
    const unlisten = listen<TransferProgress>('transfer-progress', (event) => {
      const p = event.payload;
      // Of several updates of one running transfer only the newest matters;
      // queued, finished and failed ones are all kept.
      const last = pendingProgress[pendingProgress.length - 1];
      if (p.status === 'inprogress' && last && last.id === p.id && last.status === 'inprogress') pendingProgress[pendingProgress.length - 1] = p;
      else pendingProgress.push(p);
      if (!progressTimer) progressTimer = setTimeout(flushProgress, 100);
    });

    // OS file drops are handled by the file panes (see lib/osDrop.ts):
    // Tauri's native drop handler is disabled so in-app drag & drop works.

    // Handle offline / online listeners
    const handleOnline = () => {
      setOnlineStatus(true);
      processOfflineQueue();
    };

    const handleOffline = () => {
      setOnlineStatus(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      clearTimeout(startupTimer);
      clearTimeout(splashTimer);
      if (progressTimer) clearTimeout(progressTimer);
      unlisten.then((fn) => fn());
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return (
    <>
      <AppShell />
      <CustomModalContainer />
      <SudoDialog />
      <BinDialog />
      <ChangedDialog />
      <PasteConflictHost />
      <ConnectionTestDialog />
      <SshKeySetupDialog />
      <PasswordPromptDialog />
    </>
  );
}
