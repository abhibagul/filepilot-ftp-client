import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useFileSystemStore } from './stores/fileSystemStore';
import { useConnectionStore } from './stores/connectionStore';
import { useTransferStore } from './stores/transferStore';
import { usePluginStore } from './stores/pluginStore';
import { useMacroStore } from './stores/macroStore';
import { runMacroInSandbox } from './lib/macroSandbox';
import { AppShell } from './components/layout/AppShell';
import type { TransferProgress } from './types/transfer';
import * as api from './lib/tauri-api';
import './index.css';

import { CustomModalContainer } from './components/layout/CustomModalContainer';

let refreshTimeout: ReturnType<typeof setTimeout> | null = null;

const triggerDebouncedRefresh = () => {
  if (refreshTimeout) {
    clearTimeout(refreshTimeout);
  }
  refreshTimeout = setTimeout(() => {
    const { refreshLocal, refreshRemote } = useFileSystemStore.getState();
    refreshLocal().catch(console.error);
    const activeConn = useConnectionStore.getState().activeConnection;
    if (activeConn) {
      refreshRemote(activeConn.connection_id).catch(console.error);
    }
    refreshTimeout = null;
  }, 2000);
};

export default function App() {
  const navigateLocal = useFileSystemStore((s) => s.navigateLocal);
  const refreshLocal = useFileSystemStore((s) => s.refreshLocal);
  const refreshRemote = useFileSystemStore((s) => s.refreshRemote);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const updateTransfer = useTransferStore((s) => s.updateTransfer);
  const setOnlineStatus = useTransferStore((s) => s.setOnlineStatus);
  const processOfflineQueue = useTransferStore((s) => s.processOfflineQueue);

  useEffect(() => {
    // Initialize Plugin system
    usePluginStore.getState().initializePlugins();

    // Load initial local directory
    const defaultPath = navigator.userAgent.includes('Windows') ? 'C:\\' : '/';
    navigateLocal(defaultPath);

    // Load saved profiles
    loadProfiles();

    // Load macros and trigger startup automation hooks
    const macroStore = useMacroStore.getState();
    macroStore.loadScripts();
    setTimeout(() => {
      const startupScripts = useMacroStore.getState().scripts.filter(s => s.triggerEvent === 'on_startup');
      for (const script of startupScripts) {
        runMacroInSandbox(script.code).catch(err => {
          console.error(`Failed to run startup macro "${script.name}":`, err);
        });
      }
    }, 1000);

    // Close splashscreen and show main window after dependencies are initialized
    setTimeout(async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('close_splashscreen');
      } catch (err) {
        console.error('Failed to transition from splashscreen to main window:', err);
      }
    }, 2500);

    // Listen for transfer progress events from Rust backend
    const unlisten = listen<TransferProgress>('transfer-progress', (event) => {
      updateTransfer(event.payload);

      const status = event.payload.status;
      const isFinished = status === 'completed' || status === 'failed';

      // Auto-refresh file lists upon successful transfer completion!
      if (status === 'completed') {
        const activeTransfers = useTransferStore.getState().transfers;
        if (activeTransfers.size === 0) {
          // If queue is empty, cancel any pending debounced refresh and run immediately
          if (refreshTimeout) {
            clearTimeout(refreshTimeout);
            refreshTimeout = null;
          }
          refreshLocal().catch(console.error);
          const activeConn = useConnectionStore.getState().activeConnection;
          if (activeConn) {
            refreshRemote(activeConn.connection_id).catch(console.error);
          }
        } else {
          // Otherwise, schedule debounced refresh
          triggerDebouncedRefresh();
        }
      }

      if (isFinished) {
        const activeProfileId = useConnectionStore.getState().activeProfileId;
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
                    const activeConn = useConnectionStore.getState().activeConnection;
                    const connId = activeConn ? activeConn.connection_id : activeProfileId;
                    try {
                      const origin = new URL(vault.url).origin;
                      fetch(`${origin}/v1/audit/log`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          token: vault.token,
                          connectionId: connId,
                          filePath: `${event.payload.source_path} ➔ ${event.payload.dest_path}`,
                          fileSize: event.payload.total_bytes || 0,
                          action: event.payload.is_upload ? 'upload' : 'download',
                          status: status === 'completed' ? 'success' : 'failed',
                          errorMessage: event.payload.error || null
                        })
                      }).catch(err => console.error('[Vault Audit Log Error]', err));

                      // If successful upload, read the local file and save a file version backup
                      if (status === 'completed' && event.payload.is_upload) {
                        api.readFileContent('local', event.payload.source_path).then(content => {
                          fetch(`${origin}/v1/files/version`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              token: vault.token,
                              connectionId: activeProfileId,
                              profileName: profile.name,
                              filePath: event.payload.dest_path,
                              content
                            })
                          }).catch(err => console.error('[Vault Version Save Error]', err));
                        }).catch(err => {
                          console.log('[Version control] Skipping backup (likely binary or unreadable):', err);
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
    });

    // Listen for native OS file drag-drop drops
    const unlistenDragDropPromise = getCurrentWebview().onDragDropEvent(async (event) => {
      if (event.payload.type === 'drop') {
        const paths = event.payload.paths;
        if (paths.length === 0) return;

        const x = event.payload.position.x;
        const halfWidth = window.innerWidth / 2;
        const targetPane = x < halfWidth ? 'local' : 'remote';

        if (targetPane === 'remote') {
          const activeConnection = useConnectionStore.getState().activeConnection;
          if (!activeConnection) {
            alert('Please connect to a server first before dropping files to the remote pane.');
            return;
          }
          const { remotePath, refreshRemote } = useFileSystemStore.getState();
          const isOnline = useTransferStore.getState().isOnline;
          const addToOfflineQueue = useTransferStore.getState().addToOfflineQueue;
          
          if (!isOnline) {
            for (const path of paths) {
              const name = path.split(/[/\\]/).pop() || '';
              const isWindows = remotePath.includes('\\');
              const dest = isWindows 
                ? (remotePath.endsWith('\\') ? remotePath + name : remotePath + '\\' + name)
                : (remotePath.endsWith('/') ? remotePath + name : remotePath + '/' + name);
              
              addToOfflineQueue(true, path, dest, activeConnection.connection_id);
            }
            alert('Offline: OS files upload queued in offline sync queue.');
          } else {
            try {
              for (const path of paths) {
                const name = path.split(/[/\\]/).pop() || '';
                const isWindows = remotePath.includes('\\');
                const dest = isWindows 
                  ? (remotePath.endsWith('\\') ? remotePath + name : remotePath + '\\' + name)
                  : (remotePath.endsWith('/') ? remotePath + name : remotePath + '/' + name);
                
                await api.uploadFile(activeConnection.connection_id, path, dest);
              }
              setTimeout(refreshRemote, 500);
            } catch (err) {
              alert('Upload failed: ' + err);
            }
          }
        } else {
          const { localPath, refreshLocal } = useFileSystemStore.getState();
          try {
            await api.copyLocalFiles(paths, localPath);
            refreshLocal();
          } catch (err) {
            alert('Local copy failed: ' + err);
          }
        }
      }
    });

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
      unlisten.then((fn) => fn());
      unlistenDragDropPromise.then((fn) => fn());
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return (
    <>
      <AppShell />
      <CustomModalContainer />
    </>
  );
}
