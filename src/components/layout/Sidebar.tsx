import { useState, useEffect, useRef } from 'react';
import {
  Plus,
  Server,
  Settings,
  Moon,
  Sun,
  FolderInput,
  FolderOutput,
  Copy,
  Trash2,
  X,
  Folder,
  Keyboard,
  ChevronDown,
  ChevronRight,
  Shield,
  CloudLightning,
  FileCode,
  HelpCircle,
  Play,
  Search,
  Pencil,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useThemeStore } from '../../stores/themeStore';
import { useBookmarkStore, PinnedItem } from '../../stores/bookmarkStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useSecurityStore } from '../../stores/securityStore';
import { useModalStore } from '../../stores/modalStore';
import type { ConnectionProfile } from '../../types/connection';
import { exportEncryptedProfiles, importEncryptedProfiles } from '../../lib/tauri-api';
import * as api from '../../lib/tauri-api';
import { useMacroStore } from '../../stores/macroStore';
import { usePluginStore } from '../../stores/pluginStore';
import { useToastStore } from '../../stores/toastStore';
import { openProfile } from '../../lib/openProfile';

interface SidebarProps {
  onConnect: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onMigrate: () => void;
}

export function Sidebar({ onConnect, onSettings, onShortcuts, onMigrate }: SidebarProps) {
  const profiles = useConnectionStore((s) => s.profiles);
  const registeredPanels = usePluginStore((s) => s.registeredPanels);
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const activeProfileId = useConnectionStore((s) => s.activeProfileId);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const theme = useThemeStore((s) => s.theme);
  const activeSocketsRef = useRef<Map<string, WebSocket>>(new Map());
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  
  const isMasterSet = useSecurityStore((s) => s.isMasterSet);
  const isUnlocked = useSecurityStore((s) => s.isUnlocked);
  const lock = useSecurityStore((s) => s.lock);

  const { navigateLocal, navigateRemote, setActivePane } = useFileSystemStore();

  const scripts = useMacroStore((s) => s.scripts);
  const loadScripts = useMacroStore((s) => s.loadScripts);
  const confirm = useModalStore((s) => s.confirm);

  useEffect(() => {
    loadScripts();
  }, [loadScripts]);

  const [macrosExpanded, setMacrosExpanded] = useState(true);
  const [profileQuery, setProfileQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('filepilot_collapsed_folders') || '{}');
    } catch {
      return {};
    }
  });
  const toggleFolder = (folder: string) =>
    setCollapsedFolders((prev) => {
      const next = { ...prev, [folder]: !prev[folder] };
      localStorage.setItem('filepilot_collapsed_folders', JSON.stringify(next));
      return next;
    });
  const [contextMacroId, setContextMacroId] = useState<string | null>(null);
  const [contextMacroPos, setContextMacroPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const closeMacroMenu = () => {
      setContextMacroId(null);
      setContextMacroPos(null);
    };
    window.addEventListener('click', closeMacroMenu);
    window.addEventListener('contextmenu', closeMacroMenu);
    return () => {
      window.removeEventListener('click', closeMacroMenu);
      window.removeEventListener('contextmenu', closeMacroMenu);
    };
  }, []);

  const [vaults, setVaults] = useState<{ id: string; name: string; url: string; token: string; suspended?: boolean; }[]>([]);
  const [expandedVaults, setExpandedVaults] = useState<Record<string, boolean>>({});

  const loadVaults = async () => {
    try {
      const vts = await api.getSetting('corporate_vaults');
      if (vts) {
        const parsed = JSON.parse(vts);
        setVaults(parsed);
        // Auto-expand new vaults
        setExpandedVaults(prev => {
          const next = { ...prev };
          parsed.forEach((v: any) => {
            if (next[v.id] === undefined) {
              next[v.id] = true;
            }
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
        console.log(`[Sidebar WS] Connecting to: ${wsUrl}`);
        const ws = new WebSocket(wsUrl);
        let reconnectTimeout: any = null;
        let isClosedIntentionally = false;
        
        ws.onopen = async () => {
          console.log(`[Sidebar WS] Socket opened successfully for vault: ${v.name}`);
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
          console.log(`[Sidebar WS] Received message for vault ${v.name}:`, event.data);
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
                console.log(`[Sidebar WS] Sync verify failed/deleted tags. Wiping and reloading local profiles.`);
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
              console.log(`[Sidebar WS] Access restored by Admin for vault ${v.name}`);
              try {
                await api.fetchVaultProfiles(v.id, v.url, v.token);
              } catch (_) {}
              await loadVaults();
              await useConnectionStore.getState().loadProfiles();
            } else if (msg.type === 'write_file') {
              console.log(`[Sidebar WS] Received revert request for file: ${msg.filePath}`);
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
                    console.log(`[Sidebar WS] File stat failed (file might not exist yet):`, err);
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
                console.log(`[Sidebar WS] File reverted successfully: ${msg.filePath}`);
                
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
          console.log(`[Sidebar WS] Socket closed for vault: ${v.name}`);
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

  const handleExportBackup = async () => {
    try {
      const exported = await exportEncryptedProfiles();
      if (exported) {
        useToastStore.getState().addToast('Encrypted profile backup exported.', 'success');
      }
    } catch (e: any) {
      useToastStore.getState().addToast('Backup export failed: ' + e, 'error', 8000);
    }
  };

  const handleImportBackup = async () => {
    try {
      const imported = await importEncryptedProfiles();
      if (imported) {
        useToastStore.getState().addToast('Encrypted profile backup imported.', 'success');
        await loadProfiles();
      }
    } catch (e: any) {
      useToastStore.getState().addToast('Backup import failed: ' + e, 'error', 8000);
    }
  };

  const handlePinClick = async (pin: PinnedItem) => {
    const toast = useToastStore.getState().addToast;
    if (pin.isLocal) {
      // Local bookmarks open on the local disk, even if the left pane is
      // currently showing a server.
      const fs = useFileSystemStore.getState();
      setActivePane('local');
      if (fs.leftConnectionId) await fs.setLeftConnectionId(null);
      navigateLocal(pin.path);
      return;
    }
    if (activeConnection && (activeConnection.connection_id === pin.connectionId || activeConnection.host === pin.host)) {
      setActivePane('remote');
      navigateRemote(activeConnection.connection_id, pin.path);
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

  return (
    <div className="sidebar-container flex flex-col w-56 bg-surface-1 border-r border-border shrink-0 select-none text-xs">
      {/* Logo / Brand */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
        <img src="/filepilotico.png" alt="FilePilot Logo" className="w-8 h-8 object-contain shadow-md" />
        <div className="text-left">
          <h1 className="font-brand text-sm font-bold text-text-primary tracking-tight">FilePilot</h1>
          <p className="text-[11px] text-text-muted">v{__APP_VERSION__}</p>
        </div>
      </div>

      {/* Quick Connect & Migration */}
      <div className="px-3 pt-3 pb-2 flex flex-col gap-1.5">
        <button
          onClick={onConnect}
          className="flex items-center gap-2 w-full px-3 py-2 rounded-lg
                     bg-brand-600 hover:bg-brand-700 text-white text-xs font-medium
                     transition-all duration-150 shadow-sm shadow-brand-600/20
                     hover:shadow-md hover:shadow-brand-600/30 active:scale-[0.98] cursor-pointer border-none"
        >
          <Plus size={14} />
          Quick Connect
        </button>
        <button
          onClick={onMigrate}
          className="flex items-center gap-2 w-full px-3 py-2 rounded-lg
                     bg-[#001721] hover:bg-[#002534] border border-[#113243] hover:border-[#00b857]/45 text-[#00b857] text-xs font-medium
                     transition-all duration-150 shadow-sm active:scale-[0.98] cursor-pointer"
        >
          <CloudLightning size={14} />
          Migration Wizard
        </button>

      </div>

      {/* Accordions Container */}
      <div className="flex-1 overflow-y-auto px-2 py-1 space-y-4">
        
        {/* Local Files Accordion */}
        <div className="space-y-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted px-2 block text-left">
            Local Workspaces
          </span>
          <LocalAccordionItem onPinClick={handlePinClick} />
        </div>

        {/* Automation Macros Accordion */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2 py-1">
            <button
              onClick={() => setMacrosExpanded(!macrosExpanded)}
              className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-text-muted hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
            >
              {macrosExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              <span>Automation Macros</span>
            </button>
            <button
              onClick={() => {
                const newId = `script-${Date.now()}`;
                const newScript = {
                  id: newId,
                  name: 'New Script',
                  code: `// Write macro here\nfp.log("Running...");`,
                };
                useMacroStore.getState().saveScript(newScript);
                useFileSystemStore.getState().addMacroEditorTab(newId, 'New Script');
              }}
              title="Create new macro"
              className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-[#00b857] transition-colors cursor-pointer border-none bg-transparent"
            >
              <Plus size={11} />
            </button>
          </div>
          
          {macrosExpanded && (
            <div className="space-y-0.5 px-1.5 border-l border-border/30 ml-3.5 pl-2 animate-fade-in text-left">
              {/* API Docs Item */}
              <div
                onClick={() => useFileSystemStore.getState().addMacroDocsTab()}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-surface-hover text-text-secondary hover:text-[#00b857] transition-all text-[11px] cursor-pointer"
              >
                <HelpCircle size={12} className="text-cyan-405 shrink-0" />
                <span className="font-semibold">API Reference Docs</span>
              </div>

              {/* List all scripts */}
              {scripts.map((s) => (
                <div
                  key={s.id}
                  onClick={() => useFileSystemStore.getState().addMacroEditorTab(s.id, s.name)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMacroId(s.id);
                    setContextMacroPos({ x: e.clientX, y: e.clientY });
                  }}
                  className="flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-surface-hover text-text-secondary hover:text-white transition-all text-[11px] cursor-pointer group/item"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode size={12} className="text-[#00b857] shrink-0" />
                    <span className="truncate">{s.name}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Dynamic Plugin Panels */}
        {registeredPanels.length > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                Plugin Panels
              </span>
            </div>
            <div className="space-y-0.5 px-1.5 border-l border-border/30 ml-3.5 pl-2 animate-fade-in text-left">
              {registeredPanels.map((p) => {
                return (
                  <div
                    key={`${p.pluginId}:${p.id}`}
                    onClick={() => useFileSystemStore.getState().addPluginPanelTab(p.pluginId, p.id, p.title)}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-surface-hover text-text-secondary hover:text-white transition-all text-[11px] cursor-pointer"
                  >
                    <CloudLightning size={12} className="text-amber-500 shrink-0" />
                    <span className="truncate">{p.title}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Regular Saved Connections */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
              Saved Connections
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={handleImportBackup}
                title="Import E2EE profiles backup"
                className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
              >
                <FolderInput size={11} />
              </button>
              <button
                onClick={handleExportBackup}
                title="Export E2EE profiles backup"
                className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
              >
                <FolderOutput size={11} />
              </button>
            </div>
          </div>

          {(() => {
            const regularProfiles = profiles.filter(p => !p.tags?.includes('enterprise'));
            if (regularProfiles.length === 0) {
              return (
                <div className="px-2 py-1 text-left text-[11px] text-text-muted">
                  No saved connections yet.{' '}
                  <button
                    type="button"
                    onClick={onConnect}
                    className="text-brand-400 hover:underline bg-transparent border-none cursor-pointer p-0 text-[11px]"
                  >
                    Add one
                  </button>
                </div>
              );
            }
            // Every word must appear in the name, host, user, type, folder or tags.
            const terms = profileQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
            const searching = terms.length > 0;
            const matches = (p: ConnectionProfile) => {
              const hay = [p.name, p.host, p.username, p.protocol, p.folder, p.options?.provider_label, ...(p.tags || [])]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
              return terms.every((t) => hay.includes(t));
            };
            const filtered = regularProfiles
              .filter(matches)
              .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
            const groups = new Map<string, ConnectionProfile[]>();
            for (const p of filtered) {
              const folder = p.folder?.trim() || '';
              if (!groups.has(folder)) groups.set(folder, []);
              groups.get(folder)!.push(p);
            }
            // Folders first (alphabetically), then connections without one.
            const folderNames = Array.from(groups.keys()).sort((a, b) =>
              a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
            );
            const item = (profile: ConnectionProfile) => (
              <ProfileItem
                key={profile.id}
                profile={profile}
                isActive={activeProfileId === profile.id}
                onPinClick={handlePinClick}
              />
            );
            return (
              <div className="space-y-1">
                {regularProfiles.length > 3 && (
                  <div className="relative px-1">
                    <Search size={11} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
                    <input
                      type="search"
                      value={profileQuery}
                      onChange={(e) => setProfileQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setProfileQuery('');
                        } else if (e.key === 'Enter' && filtered.length > 0) {
                          openProfile(filtered[0]).catch((err) =>
                            useToastStore.getState().addToast(`Could not connect to ${filtered[0].name}: ${err}`, 'error', 10000)
                          );
                        }
                      }}
                      placeholder={`Search ${regularProfiles.length} connections`}
                      aria-label="Search saved connections"
                      className="w-full h-7 pl-6 pr-2 bg-surface-1 border border-border rounded-md text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
                    />
                  </div>
                )}
                {filtered.length === 0 ? (
                  <p className="text-[11px] text-text-muted px-2 py-1 text-left">No connections match “{profileQuery.trim()}”.</p>
                ) : (
                  <div className="space-y-0.5">
                    {folderNames.map((folder) => {
                      const items = groups.get(folder)!;
                      if (!folder) return items.map(item);
                      const collapsed = !searching && !!collapsedFolders[folder];
                      return (
                        <div key={`folder:${folder}`}>
                          <button
                            type="button"
                            onClick={() => toggleFolder(folder)}
                            aria-expanded={!collapsed}
                            className="flex items-center gap-1 w-full px-1.5 py-1 rounded text-left text-[11px] font-semibold text-text-secondary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
                          >
                            {collapsed ? <ChevronRight size={11} className="shrink-0" /> : <ChevronDown size={11} className="shrink-0" />}
                            <Folder size={11} className="shrink-0 text-text-muted" />
                            <span className="truncate">{folder}</span>
                            <span className="ml-auto text-text-muted font-normal">{items.length}</span>
                          </button>
                          {!collapsed && <div className="pl-2.5 space-y-0.5">{items.map(item)}</div>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Corporate Integrations Accordions */}
        {(() => {
          // Group enterprise profiles by Vault ID
          const vaultGrouped: Record<string, ConnectionProfile[]> = {};
          vaults.forEach(v => {
            vaultGrouped[v.id] = [];
          });
          profiles.forEach(p => {
            if (p.tags?.includes('enterprise')) {
              const vaultTag = p.tags.find(t => t.startsWith('vault:'));
              if (vaultTag) {
                const vaultId = vaultTag.substring(6);
                if (vaultGrouped[vaultId]) {
                  vaultGrouped[vaultId].push(p);
                }
              }
            }
          });

          const hasEnterprise = vaults.length > 0;
          if (!hasEnterprise) return null;

          return (
            <div className="space-y-1 border-t border-border/20 pt-3">
              <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted px-2 block text-left">
                Corporate Integrations
              </span>
              
              <div className="space-y-2 mt-1">
                {vaults.map((v) => {
                  const items = vaultGrouped[v.id] || [];
                  const isExpanded = expandedVaults[v.id] !== false;
                  
                  return (
                    <div key={v.id} className="space-y-1 pl-1 text-left">
                      <button
                        onClick={() => setExpandedVaults(prev => ({ ...prev, [v.id]: !isExpanded }))}
                        className="flex items-center justify-between w-full px-2 py-1 hover:bg-surface-2 rounded-lg text-left text-text-secondary cursor-pointer border-none bg-transparent transition-colors"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Shield size={11} className="text-brand-400 shrink-0" />
                          <span className="font-bold text-[11px] uppercase tracking-wider truncate">
                            {v.name}
                          </span>
                          <span className="text-[11px] bg-brand-500/10 text-brand-400 px-1.5 py-0.5 rounded-full shrink-0 font-bold">
                            {items.length}
                          </span>
                        </div>
                        {isExpanded ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
                      </button>

                      {isExpanded && (
                        <div className="pl-2.5 space-y-0.5">
                          {items.length === 0 ? (
                            <p className="text-[11px] text-text-muted italic px-2 py-1 text-left">
                              No profiles in this vault.
                            </p>
                          ) : (
                            items.map((profile) => {
                              const vaultTag = profile.tags?.find(t => t.startsWith('vault:'));
                              const vaultId = vaultTag?.substring(6);
                              const vault = vaults.find(v => v.id === vaultId);
                              const isSuspended = !!vault?.suspended;

                              return (
                                <ProfileItem
                                  key={profile.id}
                                  profile={profile}
                                  isActive={activeProfileId === profile.id}
                                  onPinClick={handlePinClick}
                                  isSuspended={isSuspended}
                                />
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

      </div>

      {/* Vault Status Card (EcoTrack-style bottom banner) */}
      {isMasterSet && (
        <div className="mx-3 my-2 p-3 rounded-xl bg-white/5 border border-white/10 text-left space-y-1.5 animate-fade-in shrink-0">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-primary">
              {isUnlocked ? 'Keyring Unlocked' : 'Keyring Locked'}
            </span>
            <span className={`w-1.5 h-1.5 rounded-full ${isUnlocked ? 'bg-accent-green animate-pulse' : 'bg-accent-red animate-pulse'}`} />
          </div>
          <p className="text-[11px] text-text-muted leading-relaxed">
            {isUnlocked 
              ? 'Saved credentials decryption keys are temporarily cached in memory.' 
              : 'Master password is required to unlock connection profile passwords.'
            }
          </p>
          {isUnlocked && (
            <button
              onClick={() => {
                lock();
                useToastStore.getState().addToast('Saved credentials locked.', 'success');
              }}
              className="text-[11px] font-bold text-brand-400 hover:text-white uppercase tracking-wider block transition-colors cursor-pointer border-none bg-transparent"
            >
              Lock Keyring
            </button>
          )}
        </div>
      )}

      {/* Bottom actions */}
      <div className="border-t border-border px-3 py-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1">
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg hover:bg-surface-3 text-text-secondary
                       transition-colors duration-150 border-none bg-transparent cursor-pointer"
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button
            onClick={onShortcuts}
            className="p-2 rounded-lg hover:bg-surface-3 text-text-secondary
                       transition-colors duration-150 border-none bg-transparent cursor-pointer"
            title="Keyboard Shortcuts Guide (?)"
          >
            <Keyboard size={14} />
          </button>
        </div>
        <button
          onClick={onSettings}
          className="p-2 rounded-lg hover:bg-surface-3 text-text-secondary
                     transition-colors duration-150 cursor-pointer border-none bg-transparent"
          title="Settings (Ctrl+S)"
        >
          <Settings size={14} />
        </button>
      </div>

      {/* Context Menu overlay */}
      {contextMacroId && contextMacroPos && (
        <div
          style={{
            position: 'fixed',
            left: contextMacroPos.x,
            top: contextMacroPos.y,
            zIndex: 9999
          }}
          className="min-w-[160px] bg-surface-1 border border-border rounded-lg shadow-xl py-1 text-xs text-text-primary animate-fade-in flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              const activeScript = scripts.find(s => s.id === contextMacroId);
              if (activeScript) {
                useFileSystemStore.getState().addMacroEditorTab(contextMacroId, activeScript.name);
                setTimeout(() => {
                  window.dispatchEvent(new CustomEvent('run-macro', {
                    detail: { scriptId: contextMacroId }
                  }));
                }, 100);
              }
              setContextMacroId(null);
              setContextMacroPos(null);
            }}
            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-hover hover:text-[#00b857] transition-colors border-none bg-transparent cursor-pointer font-semibold text-text-primary"
          >
            <Play size={12} className="text-[#00b857]" />
            <span>Run Macro</span>
          </button>

          <button
            onClick={() => {
              const activeScript = scripts.find(s => s.id === contextMacroId);
              if (activeScript) {
                const cloneId = `script-${Date.now()}`;
                const cloneScript = {
                  id: cloneId,
                  name: `${activeScript.name} (Copy)`,
                  code: activeScript.code,
                };
                useMacroStore.getState().saveScript(cloneScript);
                useFileSystemStore.getState().addMacroEditorTab(cloneId, cloneScript.name);
              }
              setContextMacroId(null);
              setContextMacroPos(null);
            }}
            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-hover hover:text-[#00b857] transition-colors border-none bg-transparent cursor-pointer font-semibold text-text-primary border-t border-border"
          >
            <Copy size={12} />
            <span>Duplicate Macro</span>
          </button>

          <button
            onClick={async () => {
              const activeScript = scripts.find(s => s.id === contextMacroId);
              const targetId = contextMacroId;
              
              // Close context menu dropdown instantly
              setContextMacroId(null);
              setContextMacroPos(null);

              if (activeScript && targetId) {
                if (await confirm('Delete Script', `Are you sure you want to delete "${activeScript.name}"?`)) {
                  useMacroStore.getState().deleteScript(targetId);
                  const openTab = useFileSystemStore.getState().tabs.find(t => t.type === 'macro-editor' && t.macroScriptId === targetId);
                  if (openTab) {
                    useFileSystemStore.getState().closeTab(openTab.id);
                  }
                }
              }
            }}
            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-hover hover:text-red-600 transition-colors border-none bg-transparent cursor-pointer font-semibold text-text-primary border-t border-border"
          >
            <Trash2 size={12} className="text-red-500" />
            <span>Delete Macro</span>
          </button>
        </div>
      )}
    </div>
  );
}

function LocalAccordionItem({ onPinClick }: { onPinClick: (pin: PinnedItem) => void }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const pinnedItems = useBookmarkStore((s) => s.pinnedItems);
  const unpinItem = useBookmarkStore((s) => s.unpinItem);
  
  const localPins = pinnedItems.filter((p) => p.isLocal);
  
  return (
    <div className="space-y-0.5">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-left hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
      >
        <Folder size={13} className="text-text-muted shrink-0" />
        <div className="flex-1 min-w-0 flex items-center justify-between">
          <span className="text-xs font-semibold">Local Drives & Folders</span>
          <span className="text-[11px] text-text-muted font-mono font-semibold">({localPins.length})</span>
        </div>
      </button>
      
      {isExpanded && (
        <div className="space-y-0.5 mt-0.5 border-l border-border/30 ml-3.5 pl-2 animate-fade-in text-left">
          {localPins.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-text-muted italic">No local pinned folders</div>
          ) : (
            localPins.map((pin) => (
              <div
                key={pin.id}
                onClick={() => onPinClick(pin)}
                className="flex items-center justify-between w-full px-2 py-1 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary text-[11px] group cursor-pointer transition-colors"
              >
                <span className="truncate font-semibold flex-1 py-0.5">{pin.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    unpinItem(pin.id);
                  }}
                  className="hidden group-hover:block p-0.5 rounded text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer"
                  title="Remove Bookmark"
                >
                  <X size={10} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ProfileItem({
  profile,
  isActive,
  onPinClick,
  isSuspended,
}: {
  profile: ConnectionProfile;
  isActive: boolean;
  onPinClick: (pin: PinnedItem) => void;
  isSuspended?: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const deleteProfile = useConnectionStore((s) => s.deleteProfile);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const pinnedItems = useBookmarkStore((s) => s.pinnedItems);
  const unpinItem = useBookmarkStore((s) => s.unpinItem);
  const { confirm } = useModalStore();

  const profilePins = pinnedItems.filter((p) => !p.isLocal && (p.connectionId === profile.id || p.host === profile.host));

  const handleClick = async () => {
    if (isSuspended) {
      useToastStore.getState().addToast('Connection blocked: this corporate integration is suspended by your administrator.', 'error', 8000);
      return;
    }
    setIsExpanded(!isExpanded);
    // Collapsing the bookmark list of the server already shown: nothing to do.
    if (isActive && isExpanded) return;
    try {
      await openProfile(profile);
    } catch (e) {
      useToastStore.getState().addToast(`Could not connect to ${profile.name}: ${e}`, 'error', 10000);
    }
  };

  const handleDuplicate = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.duplicateProfile(profile.id);
      await loadProfiles();
    } catch (err) {
      useToastStore.getState().addToast('Failed to duplicate profile: ' + err, 'error', 6000);
    }
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (await confirm('Delete Connection Profile', `Are you sure you want to delete connection profile "${profile.name}"?`)) {
      try {
        await deleteProfile(profile.id);
      } catch (err) {
        useToastStore.getState().addToast('Failed to delete profile: ' + err, 'error', 6000);
      }
    }
  };

  return (
    <div className="space-y-0.5">
      <div
        onClick={handleClick}
        className={`flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-left
                    transition-all duration-100 group cursor-pointer
                    ${isSuspended ? 'opacity-50 grayscale cursor-not-allowed bg-surface-3/50' : ''}
                    ${isActive
                      ? 'bg-brand-600/15 text-brand-400 border border-brand-500/20'
                      : 'hover:bg-surface-hover text-text-secondary hover:text-text-primary border border-transparent'
                    }`}
      >
        <Server
          size={13}
          className={isActive ? 'text-brand-400 shrink-0' : 'text-text-muted group-hover:text-text-secondary shrink-0'}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 justify-between">
            <span className="text-xs font-semibold truncate">{profile.name}</span>
            <div className="flex items-center gap-1 shrink-0">
              {profile.tags.includes('enterprise') && (
                <span className={`px-1 py-0.5 rounded font-bold text-[11px] uppercase tracking-wider shrink-0
                                  ${isSuspended ? 'bg-accent-red/20 text-accent-red' : 'bg-brand-600/20 text-brand-400'}`}>
                  {isSuspended ? 'Access Suspended by Admin' : 'Org'}
                </span>
              )}
              {profilePins.length > 0 && (
                <span className="text-[11px] text-text-muted font-mono font-semibold" title="Pinned folders">
                  ({profilePins.length})
                </span>
              )}
            </div>
          </div>
          <div className="text-[11px] text-text-muted truncate mt-0.5">
            {profile.options?.provider_label || profile.protocol.toUpperCase()} · {profile.host}
          </div>
        </div>

        {/* Hover actions */}
        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          {!profile.tags.includes('enterprise') && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: profile.id }));
              }}
              title="Edit connection"
              aria-label={`Edit ${profile.name}`}
              className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
            >
              <Pencil size={11} />
            </button>
          )}
          <button
            onClick={handleDuplicate}
            title="Duplicate connection profile"
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-brand-400 transition-colors border-none bg-transparent cursor-pointer"
          >
            <Copy size={11} />
          </button>
          <button
            onClick={handleDelete}
            title="Delete connection profile"
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer"
          >
            <Trash2 size={11} />
          </button>
        </div>

        {isActive && (
          <div className="w-1.5 h-1.5 rounded-full bg-accent-green shrink-0 animate-pulse group-hover:hidden" />
        )}
      </div>

      {isExpanded && (
        <div className="space-y-0.5 mt-0.5 border-l border-border/30 ml-3.5 pl-2 animate-fade-in text-left">
          {profilePins.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-text-muted italic">No remote pinned folders</div>
          ) : (
            profilePins.map((pin) => (
              <div
                key={pin.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onPinClick(pin);
                }}
                className="flex items-center justify-between w-full px-2 py-1 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary text-[11px] group cursor-pointer transition-colors"
              >
                <span className="truncate font-semibold flex-1 py-0.5">{pin.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    unpinItem(pin.id);
                  }}
                  className="hidden group-hover:block p-0.5 rounded text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer"
                  title="Remove Bookmark"
                >
                  <X size={10} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
