// Company vaults: check access at startup, report the session state, and
// listen for revocations and file-revert requests over a WebSocket.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { useConnectionStore } from '../../../stores/connectionStore';
import { useFileSystemStore } from '../../../stores/fileSystemStore';
import { useToastStore } from '../../../stores/toastStore';
import * as api from '../../../lib/tauri-api';

// Vault socket messages can contain profile data: only log them while developing.
const debugLog: (...args: unknown[]) => void = import.meta.env.DEV ? console.debug.bind(console) : () => {};

export interface Vault {
  id: string;
  name: string;
  url: string;
  token: string;
  suspended?: boolean;
}

export function useVaultSync(
  vaults: Vault[],
  loadVaults: () => Promise<void>,
  setExpandedVaults: Dispatch<SetStateAction<Record<string, boolean>>>
) {
  const profiles = useConnectionStore((s) => s.profiles);
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const activeProfileId = useConnectionStore((s) => s.activeProfileId);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const activeSocketsRef = useRef<Map<string, WebSocket>>(new Map());

  // Background Auto-Sync Verification on Startup to enforce real-time credentials revocation
  useEffect(() => {
    async function syncAllVaultsOnStartup() {
      try {
        const vts = await api.getSetting('corporate_vaults');
        if (vts) {
          const parsed = JSON.parse(vts);
          for (const v of parsed) {
            try {
              await api.fetchVaultProfiles(v.id, v.url, v.token);
            } catch (err: any) {
              console.warn(`Startup sync check failed for vault ${v.name}:`, err);
              if (
                err.toString().includes('revoked') || 
                err.toString().includes('unauthorized') || 
                err.toString().includes('403') || 
                err.toString().includes('denied')
              ) {
                await loadProfiles();
              }
            }
          }
        }
      } catch (_) {}
    }
    const timer = setTimeout(syncAllVaultsOnStartup, 1000);
    return () => clearTimeout(timer);
  }, []);

  // Monitor active connection changes and report them to the corresponding corporate vault WebSocket
  useEffect(() => {
    if (activeConnection && activeProfileId) {
      const profile = profiles.find(p => p.id === activeProfileId);
      if (profile) {
        const vaultTag = profile.tags?.find(t => t.startsWith('vault:'));
        if (vaultTag) {
          const vaultId = vaultTag.substring(6);
          const ws = activeSocketsRef.current.get(vaultId);
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({
                type: 'client_session',
                connected: true,
                host: activeConnection.host,
                protocol: activeConnection.protocol,
                username: profile.username || 'anonymous',
                profileId: profile.id
              }));
            } catch (_) {}
          }
        }
      }
    } else {
      activeSocketsRef.current.forEach((ws) => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({
              type: 'client_session',
              connected: false
            }));
          } catch (_) {}
        }
      });
    }
  }, [activeConnection, activeProfileId, profiles]);

  const vaultsKey = JSON.stringify(
    vaults.map(v => ({ id: v.id, url: v.url, token: v.token, suspended: v.suspended }))
  );

  // Real-time WebSocket revocation listener to wipe connection profiles instantly
  useEffect(() => {
    const activeSockets = new Map<string, { ws: WebSocket; cleanup: () => void }>();
    
    function connectVaultSocket(v: { id: string; name: string; url: string; token: string; }) {
      try {
        const wsUrl = v.url.replace(/^http/, 'ws').split('/v1')[0] + `?token=${v.token}`;
        debugLog(`[Sidebar WS] Connecting to: ${wsUrl}`);
        const ws = new WebSocket(wsUrl);
        let reconnectTimeout: any = null;
        let isClosedIntentionally = false;
        
        ws.onopen = async () => {
          debugLog(`[Sidebar WS] Socket opened successfully for vault: ${v.name}`);
          activeSocketsRef.current.set(v.id, ws);
          
          // Send initial active session state if already connected
          const currentConnection = useConnectionStore.getState().activeConnection;
          const currentProfileId = useConnectionStore.getState().activeProfileId;
          const currentProfiles = useConnectionStore.getState().profiles;
          if (currentConnection && currentProfileId) {
            const profile = currentProfiles.find(p => p.id === currentProfileId);
            if (profile && profile.tags?.includes(`vault:${v.id}`)) {
              try {
                ws.send(JSON.stringify({
                  type: 'client_session',
                  connected: true,
                  host: currentConnection.host,
                  protocol: currentConnection.protocol,
                  username: profile.username || 'anonymous',
                  profileId: profile.id
                }));
              } catch (_) {}
            }
          }
          
          // On successful connection, auto-trigger a sync fetch to restore profiles if they were deleted!
          try {
            await api.fetchVaultProfiles(v.id, v.url, v.token);
            await loadProfiles();
          } catch (_) {}
        };
        
        ws.onmessage = async (event) => {
          debugLog(`[Sidebar WS] Received message for vault ${v.name}:`, event.data);
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'revoked' || msg.type === 'access_revoked') {
              api.logFrontendMsg(`WS Event: ${msg.type} for vault ${v.name} (${v.id})`);
              const currentProfiles = useConnectionStore.getState().profiles;
              const vaultProfiles = currentProfiles.filter(p => p.tags?.includes(`vault:${v.id}`));
              const activeProfileId = useConnectionStore.getState().activeProfileId;
              api.logFrontendMsg(`ActiveProfileId: ${activeProfileId}, VaultProfiles: ${JSON.stringify(vaultProfiles.map(p => ({ id: p.id, tags: p.tags })))}`);
              
              if (Object.values(useConnectionStore.getState().sessions).some(sess => sess.profileId && vaultProfiles.some(vp => vp.id === sess.profileId))) {
                api.logFrontendMsg(`Match found! Disconnecting...`);
                await useConnectionStore.getState().disconnectProfiles(vaultProfiles.map(vp => vp.id));
                useFileSystemStore.getState().setActivePane('local');
                
                // Show toast notification to the user
                useToastStore.getState().addToast(
                  `Access Revoked: Vault "${v.name}" has been disabled by Administrator. Connection closed.`,
                  'error',
                  8000
                );
              }
              setExpandedVaults(prev => ({ ...prev, [v.id]: false }));
              try {
                await api.fetchVaultProfiles(v.id, v.url, v.token);
              } catch (_) {
                debugLog(`[Sidebar WS] Sync verify failed/deleted tags. Wiping and reloading local profiles.`);
                await useConnectionStore.getState().loadProfiles();
              }
            } else if (msg.type === 'access_suspended') {
              api.logFrontendMsg(`WS Event: access_suspended for vault ${v.name} (${v.id})`);
              const currentProfiles = useConnectionStore.getState().profiles;
              const vaultProfiles = currentProfiles.filter(p => p.tags?.includes(`vault:${v.id}`));
              const activeProfileId = useConnectionStore.getState().activeProfileId;
              api.logFrontendMsg(`ActiveProfileId: ${activeProfileId}, VaultProfiles: ${JSON.stringify(vaultProfiles.map(p => ({ id: p.id, tags: p.tags })))}`);
              
              if (Object.values(useConnectionStore.getState().sessions).some(sess => sess.profileId && vaultProfiles.some(vp => vp.id === sess.profileId))) {
                api.logFrontendMsg(`Match found! Disconnecting...`);
                await useConnectionStore.getState().disconnectProfiles(vaultProfiles.map(vp => vp.id));
                useFileSystemStore.getState().setActivePane('local');
                
                // Show toast notification to the user
                useToastStore.getState().addToast(
                  `Access Suspended: Vault "${v.name}" has been disabled by Administrator. Connection closed.`,
                  'error',
                  8000
                );
              }
              setExpandedVaults(prev => ({ ...prev, [v.id]: false }));
              try {
                await api.fetchVaultProfiles(v.id, v.url, v.token);
              } catch (_) {}
              await loadVaults();
              await useConnectionStore.getState().loadProfiles();
            } else if (msg.type === 'force_disconnect') {
              api.logFrontendMsg(`WS Event: force_disconnect for vault ${v.name} (${v.id})`);
              const currentProfiles = useConnectionStore.getState().profiles;
              const vaultProfiles = currentProfiles.filter(p => p.tags?.includes(`vault:${v.id}`));
              if (Object.values(useConnectionStore.getState().sessions).some(sess => sess.profileId && vaultProfiles.some(vp => vp.id === sess.profileId))) {
                api.logFrontendMsg(`Force disconnect matches an open session! Disconnecting...`);
                await useConnectionStore.getState().disconnectProfiles(vaultProfiles.map(vp => vp.id));
                useFileSystemStore.getState().setActivePane('local');
                
                useToastStore.getState().addToast(
                  `Session Disconnected: Your active connection to "${v.name}" was terminated by a Vault Administrator.`,
                  'warning',
                  8000
                );
              }
              setExpandedVaults(prev => ({ ...prev, [v.id]: false }));
            } else if (msg.type === 'access_restored') {
              debugLog(`[Sidebar WS] Access restored by Admin for vault ${v.name}`);
              try {
                await api.fetchVaultProfiles(v.id, v.url, v.token);
              } catch (_) {}
              await loadVaults();
              await useConnectionStore.getState().loadProfiles();
            } else if (msg.type === 'write_file') {
              debugLog(`[Sidebar WS] Received revert request for file: ${msg.filePath}`);
              const activeProfileId = useConnectionStore.getState().activeProfileId;
              const activeConn = useConnectionStore.getState().activeConnection;
              
              let targetConnId = msg.connectionId;
              if (activeProfileId === msg.connectionId && activeConn) {
                targetConnId = activeConn.connection_id;
              }
              
              try {
                let isConflict = false;
                let conflictBackupPath = '';
                if (msg.timestamp) {
                  const reversionTime = new Date(msg.timestamp).getTime();
                  let currentFileMtime = 0;
                  try {
                    const meta = await api.getFileMetadata(targetConnId, msg.filePath);
                    if (meta && meta.modified) {
                      currentFileMtime = new Date(meta.modified).getTime();
                    }
                  } catch (err) {
                    debugLog(`[Sidebar WS] File stat failed (file might not exist yet):`, err);
                  }
                  
                  if (currentFileMtime > reversionTime + 2000) {
                    isConflict = true;
                    try {
                      conflictBackupPath = await api.backupRevertFile(targetConnId, msg.filePath);
                    } catch (backupErr) {
                      console.error(`[Sidebar WS] Failed to create conflict backup:`, backupErr);
                    }
                  }
                }

                await api.writeFileContent(targetConnId, msg.filePath, msg.content);
                debugLog(`[Sidebar WS] File reverted successfully: ${msg.filePath}`);
                
                if (isConflict) {
                  useToastStore.getState().addToast(
                    `Reversion Conflict: The file "${msg.filePath}" was modified locally since the reversion was queued. Your local changes were backed up to "${conflictBackupPath}".`,
                    'warning',
                    10000
                  );
                } else if (msg.isQueued) {
                  useToastStore.getState().addToast(
                    `A file was restored by your administrator while you were offline: ${msg.filePath}`,
                    'info',
                    8000
                  );
                } else {
                  useToastStore.getState().addToast(
                    `Administrator restored file version: ${msg.filePath}`,
                    'success',
                    5000
                  );
                }

                if (activeConn && activeConn.connection_id === targetConnId) {
                  const { refreshRemote } = useFileSystemStore.getState();
                  refreshRemote(targetConnId);
                }
              } catch (writeErr) {
                console.error(`[Sidebar WS] Failed to write reverted file contents:`, writeErr);
              }
            }
          } catch (e) {
            console.error("[Sidebar WS] Failed to handle WebSocket message:", e);
          }
        };

        ws.onerror = (err) => {
          console.error(`[Sidebar WS] Error on socket for ${v.name}:`, err);
        };

        ws.onclose = () => {
          debugLog(`[Sidebar WS] Socket closed for vault: ${v.name}`);
          activeSocketsRef.current.delete(v.id);
          if (!isClosedIntentionally) {
            reconnectTimeout = setTimeout(() => {
              if (!isClosedIntentionally) {
                connectVaultSocket(v);
              }
            }, 3000);
          }
        };
        
        const cleanup = () => {
          isClosedIntentionally = true;
          if (reconnectTimeout) clearTimeout(reconnectTimeout);
          activeSocketsRef.current.delete(v.id);
          ws.close();
        };
        
        const prev = activeSockets.get(v.id);
        if (prev) {
          prev.cleanup();
        }
        
        activeSockets.set(v.id, { ws, cleanup });
      } catch (err) {
        console.error(`[Sidebar WS] Failed to create socket for ${v.name}:`, err);
      }
    }

    vaults.forEach(v => {
      connectVaultSocket(v);
    });
    
    return () => {
      activeSockets.forEach(item => item.cleanup());
    };
  }, [vaultsKey]);
}
