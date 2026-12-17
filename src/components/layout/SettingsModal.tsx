import { useState, useEffect, useRef } from 'react';
import { SiteImportPanel } from './SiteImportPanel';
import { AutomationPanel } from './AutomationPanel';
import { PluginsTab } from './settings/PluginsTab';
import { AgentsTab } from './settings/AgentsTab';
import { BackupCard } from './MaintenanceCards';
import { SettingsSection, NotificationsCard, VerifyUploadsCard, RestoreSessionCard, ExternalEditorCard } from './settings/PreferencesCards';
import { AboutTab, CreditsTab } from './settings/AboutTab';
import { KeyboardTab } from './settings/KeyboardTab';
import { AccessibilityTab } from './settings/AccessibilityTab';
import { MovedToWorkflows, movedToWorkflows } from '../workflows/MovedToWorkflows';
import {
  X, Award, AlertCircle, CheckCircle, Loader2, Globe, Eye, EyeOff, Server, Lock, Cpu, Timer, Check, Search,
  SlidersHorizontal, Accessibility, Keyboard, Shield, Bot, Zap, Puzzle, Building2, Import, Info, Heart,
  type LucideIcon,
} from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { getSetting, saveSetting, testWebhookNotification, fetchVaultProfiles, testVaultConnection, reloadBandwidthSettings } from '../../lib/tauri-api';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { Select } from '../ui/Select';

interface SettingsModalProps {
  onClose: () => void;
  initialTab?: TabType;
}

type TabType =
  | 'general'
  | 'accessibility'
  | 'keyboard'
  | 'security'
  | 'enterprise'
  | 'migration'
  | 'plugins'
  | 'automation'
  | 'agents'
  | 'about'
  | 'credits';

interface Section {
  id: TabType;
  label: string;
  icon: LucideIcon;
  group: string;
  description: string;
  /** Extra words the settings search finds this section by. */
  keywords: string;
}

const SECTIONS: Section[] = [
  {
    id: 'general',
    label: 'General',
    icon: SlidersHorizontal,
    group: 'Preferences',
    description: 'Transfers, notifications, your editor and what happens when FilePilot starts.',
    keywords: 'transfer parallel threads speed bandwidth limit schedule checksum verify upload notifications sounds editor vs code restore session tabs webhook backup export',
  },
  {
    id: 'accessibility',
    label: 'Accessibility',
    icon: Accessibility,
    group: 'Preferences',
    description: 'Size, motion, keyboard use and screen readers.',
    keywords: 'zoom size bigger smaller text font scale motion animation reduce screen reader narrator nvda voiceover',
  },
  {
    id: 'keyboard',
    label: 'Keyboard shortcuts',
    icon: Keyboard,
    group: 'Preferences',
    description: 'Every shortcut, and how to use FilePilot without a mouse.',
    keywords: 'keys hotkeys shortcut keyboard navigation f6 tab',
  },
  {
    id: 'security',
    label: 'Security',
    icon: Shield,
    group: 'Preferences',
    description: 'Encryption of transferred files and which addresses may connect.',
    keywords: 'encryption password ip allowlist firewall decrypt',
  },
  {
    id: 'agents',
    label: 'AI agents',
    icon: Bot,
    group: 'Connect',
    description: 'Let Claude Code, Claude Desktop, Cursor and other agents use your connections.',
    keywords: 'mcp claude cursor agent ai approve undo',
  },
  {
    id: 'automation',
    label: 'Automations',
    icon: Zap,
    group: 'Connect',
    description: 'Run macros and actions when something happens.',
    keywords: 'automation rules trigger macro event script',
  },
  {
    id: 'plugins',
    label: 'Plugins',
    icon: Puzzle,
    group: 'Connect',
    description: 'Add storage types and tools made by others.',
    keywords: 'plugin extension marketplace install protocol',
  },
  {
    id: 'migration',
    label: 'Import sites',
    icon: Import,
    group: 'Connect',
    description: 'Bring your saved sites from FileZilla, WinSCP, Cyberduck and others.',
    keywords: 'import migrate filezilla winscp cyberduck transmit putty sites ssh config',
  },
  {
    id: 'enterprise',
    label: 'Enterprise',
    icon: Building2,
    group: 'Connect',
    description: 'Shared vaults of connections and team notifications.',
    keywords: 'vault corporate team webhook audit enterprise sync',
  },
  {
    id: 'about',
    label: 'About',
    icon: Info,
    group: 'FilePilot',
    description: 'Version, updates, logs and support.',
    keywords: 'version update logs diagnostics license support',
  },
  { id: 'credits', label: 'Credits', icon: Heart, group: 'FilePilot', description: 'The open-source projects FilePilot is built with.', keywords: 'credits thanks open source licenses' },
];

export function SettingsModal({ onClose, initialTab }: SettingsModalProps) {
  const {
    encryptionEnabled,
    setEncryptionEnabled,
    encryptionPassword,
    setEncryptionPassword,
  } = useFileSystemStore();


  const [activeTab, setActiveTabState] = useState<TabType>(
    SECTIONS.some((s) => s.id === initialTab) ? (initialTab as TabType) : 'general'
  );
  const setActiveTab = (tab: TabType) => {
    setActiveTabState(tab);
    setError(null);
    setSuccess(null);
  };
  const [query, setQuery] = useState('');
  const tabRefs = useRef<Partial<Record<TabType, HTMLButtonElement | null>>>({});
  const visibleSections = (() => {
    const q = query.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter((s) => `${s.label} ${s.description} ${s.keywords}`.toLowerCase().includes(q));
  })();
  const section = SECTIONS.find((s) => s.id === activeTab) ?? SECTIONS[0];

  const goToTab = (tab: TabType, focus = false) => {
    setActiveTab(tab);
    if (focus) requestAnimationFrame(() => tabRefs.current[tab]?.focus());
  };

  const onNavKey = (e: React.KeyboardEvent) => {
    const ids = visibleSections.map((s) => s.id);
    const i = ids.indexOf(activeTab);
    let next: TabType | undefined;
    if (e.key === 'ArrowDown') next = ids[(i + 1) % ids.length];
    else if (e.key === 'ArrowUp') next = ids[(i - 1 + ids.length) % ids.length];
    else if (e.key === 'Home') next = ids[0];
    else if (e.key === 'End') next = ids[ids.length - 1];
    if (next) {
      e.preventDefault();
      goToTab(next, true);
    }
  };
  const [webhookUrl, setWebhookUrl] = useState('');
  const [vaults, setVaults] = useState<{ id: string; name: string; url: string; token: string; }[]>([]);
  const [newVaultUrl, setNewVaultUrl] = useState('');
  const [newVaultToken, setNewVaultToken] = useState('');

  // New settings state
  const [enableParallel, setEnableParallel] = useState(false);
  const [parallelThreads, setParallelThreads] = useState(4);
  const [bandwidthActive, setBandwidthActive] = useState(false);
  const [bandwidthLimit, setBandwidthLimit] = useState(500); // in KB/s
  const [bandwidthStart, setBandwidthStart] = useState(9); // 9 AM
  const [bandwidthEnd, setBandwidthEnd] = useState(17); // 5 PM
  const [integrityCheck, setIntegrityCheck] = useState(false);
  const [ipAllowlist, setIpAllowlist] = useState('');
  const [showDecryptionPassword, setShowDecryptionPassword] = useState(false);
  const [testingVault, setTestingVault] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  
  
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);

  useEffect(() => {
    async function loadSettings() {
      try {
        const wh = await getSetting('webhook_url');
        const vts = await getSetting('corporate_vaults');
        
        if (wh) setWebhookUrl(wh);
        if (vts) {
          try {
            setVaults(JSON.parse(vts));
          } catch (_) {}
        }

        const pe = await getSetting('enable_parallel_transfers');
        const pt = await getSetting('parallel_threads');
        const ba = await getSetting('bandwidth_scheduling_active');
        const bl = await getSetting('bandwidth_scheduled_limit');
        const bs = await getSetting('bandwidth_scheduled_start_hour');
        const be = await getSetting('bandwidth_scheduled_end_hour');
        const ic = await getSetting('integrity_check');
        const ipa = await getSetting('ip_allowlist');
        
        if (pe) setEnableParallel(pe === 'true');
        if (pt) setParallelThreads(Number(pt) || 4);
        if (ba) setBandwidthActive(ba === 'true');
        if (bl) setBandwidthLimit(Math.round((Number(bl) || 512000) / 1024)); // Bytes -> KB/s
        // 0 (midnight) is a valid hour.
        if (bs && !Number.isNaN(Number(bs))) setBandwidthStart(Number(bs));
        if (be && !Number.isNaN(Number(be))) setBandwidthEnd(Number(be));
        if (ic) setIntegrityCheck(ic === 'true');
        if (ipa) setIpAllowlist(ipa);
      } catch (err) {
        console.error('Failed to load settings:', err);
      }
    }
    loadSettings().finally(() => {
      // Let the loaded values settle before changes are saved.
      setTimeout(() => (generalLoaded.current = true), 0);
    });
  }, []);

  // General settings save themselves shortly after each change.
  const [generalSaved, setGeneralSaved] = useState(false);
  const generalLoaded = useRef(false);
  useEffect(() => {
    if (!generalLoaded.current) return;
    const t = setTimeout(() => void saveGeneral(), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webhookUrl, enableParallel, parallelThreads, bandwidthActive, bandwidthLimit, bandwidthStart, bandwidthEnd, integrityCheck]);

  const saveGeneral = async () => {
    setError(null);
    try {
      await saveSetting('webhook_url', webhookUrl);
      await saveSetting('enable_parallel_transfers', String(enableParallel));
      await saveSetting('parallel_threads', String(parallelThreads));
      await saveSetting('bandwidth_scheduling_active', String(bandwidthActive));
      await saveSetting('bandwidth_scheduled_limit', String(bandwidthLimit * 1024)); // KB/s -> Bytes
      await saveSetting('bandwidth_scheduled_start_hour', String(bandwidthStart));
      await saveSetting('bandwidth_scheduled_end_hour', String(bandwidthEnd));
      await saveSetting('integrity_check', String(integrityCheck));
      await reloadBandwidthSettings().catch(() => {});
      setGeneralSaved(true);
      setTimeout(() => setGeneralSaved(false), 1500);
    } catch (err: any) {
      setError(err.toString());
    }
  };

  const handleSaveSecurity = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccess(null);
    setError(null);
    try {
      await saveSetting('ip_allowlist', ipAllowlist);
      setSuccess('Security settings saved successfully.');
    } catch (err: any) {
      setError(err.toString());
    }
  };

  const handleAddVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVaultUrl) return;
    setLoading(true);
    setSuccess(null);
    setError(null);
    try {
      const tempId = 'v_' + Math.random().toString(36).substring(2, 9);
      // Validate, fetch dynamically resolved name and sync profiles
      const result = await fetchVaultProfiles(tempId, newVaultUrl, newVaultToken);
      
      const newVault = {
        id: tempId,
        name: result.vault_name || 'Enterprise Vault',
        url: newVaultUrl,
        token: newVaultToken
      };

      const updatedVaults = [...vaults, newVault];
      setVaults(updatedVaults);
      await saveSetting('corporate_vaults', JSON.stringify(updatedVaults));
      
      // Reload connection profiles
      await loadProfiles();
      
      setNewVaultUrl('');
      setNewVaultToken('');
      setSuccess(`Vault "${result.vault_name}" added successfully with ${result.count} profiles!`);
    } catch (err: any) {
      setError('Failed to add vault: ' + err.toString());
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveVault = async (vaultId: string) => {
    setLoading(true);
    setSuccess(null);
    setError(null);
    try {
      const updatedVaults = vaults.filter(v => v.id !== vaultId);
      setVaults(updatedVaults);
      await saveSetting('corporate_vaults', JSON.stringify(updatedVaults));
      
      // Sync with empty URL to hygienically clean database profiles for this vault
      await fetchVaultProfiles(vaultId, '', '');
      
      await loadProfiles();
      setSuccess('Corporate vault integration removed.');
    } catch (err: any) {
      setError(err.toString());
    } finally {
      setLoading(false);
    }
  };

  const handleSyncVault = async (vault: { id: string; name: string; url: string; token: string; }) => {
    setLoading(true);
    setSuccess(null);
    setError(null);
    try {
      const result = await fetchVaultProfiles(vault.id, vault.url, vault.token);

      // Update name in state if it changed dynamically
      const updatedVaults = vaults.map(v => v.id === vault.id ? { ...v, name: result.vault_name } : v);
      setVaults(updatedVaults);
      await saveSetting('corporate_vaults', JSON.stringify(updatedVaults));

      await loadProfiles();
      setSuccess(`Vault "${result.vault_name}" synced successfully! Loaded ${result.count} profiles.`);
    } catch (err: any) {
      setError(`Sync failed for ${vault.name}: ` + err.toString());
    } finally {
      setLoading(false);
    }
  };

  const handleTestVault = async () => {
    if (!newVaultUrl) return;
    setTestingVault(true);
    setSuccess(null);
    setError(null);
    try {
      const result = await testVaultConnection(newVaultUrl, newVaultToken);
      setSuccess(`Vault "${result.vault_name}" is reachable and offers ${result.count} profile(s).`);
    } catch (err: any) {
      setError('Vault connection test failed: ' + err.toString());
    } finally {
      setTestingVault(false);
    }
  };

  const handleTestWebhook = async () => {
    setSuccess(null);
    setError(null);
    try {
      // Save current webhook first
      await saveSetting('webhook_url', webhookUrl);
      await testWebhookNotification();
      setSuccess('Test notification message successfully sent to the webhook URL!');
    } catch (err: any) {
      setError('Test webhook failed: ' + err.toString());
    }
  };



  return (
    <div role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      {/* Modal Content */}
      <div className="relative w-full max-w-[960px] bg-surface-1 text-text-primary rounded-2xl border border-border shadow-2xl overflow-hidden flex h-[min(700px,calc(100vh-2rem-var(--titlebar-h,0px)))] animate-fade-in text-xs">
        
        {/* Sections */}
        <div className="w-56 border-r border-border bg-surface-2/60 flex flex-col shrink-0 select-none min-h-0">
          <div className="px-4 pt-4 pb-3 space-y-3">
            <h2 id="settings-dialog-title" className="text-sm font-bold text-text-primary">
              Settings
            </h2>
            <label className="relative block">
              <span className="sr-only">Find a setting</span>
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && visibleSections[0]) {
                    e.preventDefault();
                    goToTab(visibleSections[0].id, true);
                  } else if (e.key === 'ArrowDown' && visibleSections[0]) {
                    e.preventDefault();
                    goToTab(visibleSections.some((s) => s.id === activeTab) ? activeTab : visibleSections[0].id, true);
                  }
                }}
                placeholder="Find a setting"
                className="w-full h-8 pl-7 pr-2 rounded-lg bg-surface-1 border border-border text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
              />
            </label>
          </div>

          <nav
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings sections"
            onKeyDown={onNavKey}
            className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 space-y-0.5"
          >
            {visibleSections.length === 0 && (
              <p role="presentation" className="px-2 py-2 text-[11px] text-text-muted">
                No setting matches “{query}”.
              </p>
            )}
            {visibleSections.map((s, i) => {
              const Icon = s.icon;
              const selected = s.id === activeTab;
              const groupStart = i === 0 || visibleSections[i - 1].group !== s.group;
              return (
                <div key={s.id} role="presentation">
                  {groupStart && (
                    <div role="presentation" className={`px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted ${i === 0 ? 'pt-0.5' : 'pt-3'}`}>
                      {s.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      tabRefs.current[s.id] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`settings-tab-${s.id}`}
                    aria-selected={selected}
                    aria-controls="settings-panel"
                    tabIndex={selected || (!visibleSections.some((v) => v.id === activeTab) && i === 0) ? 0 : -1}
                    onClick={() => goToTab(s.id)}
                    className={`relative w-full flex items-center gap-2.5 text-left pl-3 pr-2 py-1.5 rounded-lg text-xs border-none cursor-pointer transition-colors ${
                      selected
                        ? 'bg-brand-500/12 text-text-primary font-semibold'
                        : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                    }`}
                  >
                    {selected && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-[#00b857]" />}
                    <Icon size={14} aria-hidden className={selected ? 'text-[#00b857]' : 'text-text-muted'} />
                    <span className="truncate">{s.label}</span>
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="px-4 py-3 border-t border-border text-[11px] text-text-muted flex items-center justify-between gap-2">
            <span className="font-mono">v{__APP_VERSION__}</span>
            <span>
              <kbd className="font-mono">Esc</kbd> to close
            </span>
          </div>
        </div>

        {/* Section */}
        <div className="flex-1 flex flex-col min-w-0 bg-surface-1 text-text-primary">
          {/* Header */}
          <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-border shrink-0">
            <div className="min-w-0">
              <h3 id="settings-section-title" className="text-base font-bold text-text-primary leading-tight">
                {section.label}
              </h3>
              <p className="text-[11px] text-text-secondary mt-1">{section.description}</p>
            </div>
            <button aria-label="Close settings"
              title="Close (Esc)"
              type="button"
              onClick={onClose}
              className="p-1.5 -mr-1.5 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer shrink-0"
            >
              <X size={16} />
            </button>
          </div>

          {/* Body Content */}
          <div
            id="settings-panel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="flex-1 overflow-y-auto px-6 py-5 space-y-4"
          >
            <div role="status" aria-live="polite" className="space-y-2 empty:hidden">
              {loading && (
                <div className="flex items-center gap-2 p-2.5 rounded-lg bg-accent-cyan/10 border border-accent-cyan/25 text-[11px] text-text-primary">
                  <Loader2 size={13} className="animate-spin shrink-0 text-accent-cyan" aria-hidden />
                  <span>Working on it…</span>
                </div>
              )}

              {success && (
                <div className="flex items-start gap-2 p-2.5 rounded-lg bg-accent-green/10 border border-accent-green/25 text-[11px] text-text-primary animate-fade-in text-left">
                  <CheckCircle size={13} className="shrink-0 mt-0.5 text-accent-green" aria-hidden />
                  <span>{success}</span>
                </div>
              )}
            </div>

            {error && (
              <div role="alert" className="flex items-start gap-2 p-2.5 rounded-lg bg-accent-red/10 border border-accent-red/25 text-[11px] text-text-primary animate-fade-in text-left">
                <AlertCircle size={13} className="shrink-0 mt-0.5 text-accent-red" aria-hidden />
                <span>{error}</span>
              </div>
            )}

            {activeTab === 'accessibility' && <AccessibilityTab onShowShortcuts={() => goToTab('keyboard')} />}
            {activeTab === 'keyboard' && <KeyboardTab />}

            {/* GENERAL TAB */}
            {activeTab === 'general' && (
              <div className="space-y-8 text-left animate-fade-in">
                <p className="text-[11px] text-text-muted flex items-center gap-1.5">
                  Changes are saved as you make them.
                  {generalSaved && <span className="text-accent-green font-semibold">Saved</span>}
                </p>
                <SettingsSection title="Transfers" description="How files are copied to and from servers.">
                {/* Parallel Transfers */}
                <div className="space-y-3.5 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Cpu size={14} className="text-[#00b857]" />
                        <span className="font-extrabold text-text-primary text-xs">Multi-threaded Transfers</span>
                      </div>
                      <span className="text-[11px] text-text-secondary block leading-normal">
                        Accelerate file transfers by running multiple connection streams concurrently.
                      </span>
                    </div>
                    <button role="switch" aria-checked={enableParallel} aria-label="Multi-threaded transfers"
                      type="button"
                      onClick={() => setEnableParallel(!enableParallel)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        enableParallel ? 'bg-[#00b857]' : 'bg-border-hover'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow ring-0 transition duration-200 ease-in-out ${
                          enableParallel ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  {enableParallel && (
                    <div className="flex items-center gap-3 mt-2.5 pt-3 border-t border-border animate-scale-in">
                      <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Parallel Threads limit:</span>
                      <div className="flex items-center gap-1 bg-surface-0 rounded-lg p-0.5 border border-border">
                        <button
                          type="button"
                          onClick={() => setParallelThreads(Math.max(2, parallelThreads - 1))}
                          className="w-6 h-6 rounded flex items-center justify-center border-none bg-surface-3 hover:bg-surface-hover text-text-primary cursor-pointer font-bold transition-all shadow-sm active:scale-95"
                        >
                          -
                        </button>
                        <span className="w-8 text-center text-xs font-mono font-bold text-text-primary">{parallelThreads}</span>
                        <button
                          type="button"
                          onClick={() => setParallelThreads(Math.min(16, parallelThreads + 1))}
                          className="w-6 h-6 rounded flex items-center justify-center border-none bg-surface-3 hover:bg-surface-hover text-text-primary cursor-pointer font-bold transition-all shadow-sm active:scale-95"
                        >
                          +
                        </button>
                      </div>
                      <span className="text-[11px] text-text-secondary italic">Recommended: 4 to 8 threads</span>
                    </div>
                  )}
                </div>

                {/* Bandwidth Scheduling */}
                <div className="space-y-3.5 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Timer size={14} className="text-[#00b857]" />
                        <span className="font-extrabold text-text-primary text-xs">Bandwidth Scheduler throttling</span>
                      </div>
                      <span className="text-[11px] text-text-secondary block leading-normal">
                        Throttle transfer speeds automatically during core business hours.
                      </span>
                    </div>
                    <button role="switch" aria-checked={bandwidthActive} aria-label="Bandwidth scheduler throttling"
                      type="button"
                      onClick={() => setBandwidthActive(!bandwidthActive)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        bandwidthActive ? 'bg-[#00b857]' : 'bg-border-hover'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow ring-0 transition duration-200 ease-in-out ${
                          bandwidthActive ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  {bandwidthActive && (
                    <div className="space-y-3 mt-2.5 pt-3 border-t border-border animate-scale-in">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Throttle Limit:</span>
                        <div className="relative">
                          <input
                            type="number"
                            min="10"
                            value={bandwidthLimit}
                            onChange={(e) => setBandwidthLimit(Number(e.target.value) || 500)}
                            className="w-24 pl-3 pr-8 py-1.5 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary text-center font-mono text-[11px] focus:outline-none focus:border-[#00b857] shadow-inner-sm transition-all"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-text-secondary font-mono">KB/s</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Active Hours:</span>
                        <div className="flex items-center gap-2 bg-surface-0 p-1.5 rounded-xl border border-border">
                          <Select
                            value={bandwidthStart}
                            onChange={setBandwidthStart}
                            size="sm"
                            fullWidth={false}
                            aria-label="Start hour"
                            options={Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${h}:00` }))}
                          />
                          <span className="text-[11px] font-bold text-text-secondary font-mono">to</span>
                          <Select
                            value={bandwidthEnd}
                            onChange={setBandwidthEnd}
                            size="sm"
                            fullWidth={false}
                            aria-label="End hour"
                            options={Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${h}:00` }))}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                  <VerifyUploadsCard />
                {/* Integrity Validation */}
                <div className="space-y-3.5 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <Check size={14} className="text-[#00b857]" />
                      <span className="font-extrabold text-text-primary text-xs">Post-transfer Checksum Validation</span>
                    </div>
                    <span className="text-[11px] text-text-secondary block leading-normal">
                      Validate SHA-256 hashes automatically after transfer to verify data integrity.
                    </span>
                  </div>
                  <button role="switch" aria-checked={integrityCheck} aria-label="Post-transfer checksum validation"
                    type="button"
                    onClick={() => setIntegrityCheck(!integrityCheck)}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                      integrityCheck ? 'bg-[#00b857]' : 'bg-border-hover'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow ring-0 transition duration-200 ease-in-out ${
                        integrityCheck ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Resumable Uploads Information */}
                <div className="space-y-3 p-4 bg-surface-0 rounded-2xl border border-border shadow-sm transition-all flex flex-col justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Check size={14} className="text-[#00b857]" />
                      <span className="font-extrabold text-text-primary text-xs">Resumable Uploads Capability</span>
                    </div>
                    <span className="text-[11px] text-text-secondary block leading-normal">
                      Downloads resume from the last received byte on every provider, cloud storage included. Uploads resume byte-for-byte on Local, SFTP and FTP. Cloud uploads are sent in parts (multipart for object storage, upload sessions for Google Drive, Dropbox and OneDrive) and a failed part is retried on its own; an upload that is cancelled or interrupted by quitting the app starts over, because object stores only make a file visible once it is complete.
                    </span>
                  </div>
                </div>

                </SettingsSection>
                <SettingsSection title="Notifications" description="Hear about finished transfers and jobs.">
                  <NotificationsCard />
                {/* Webhook */}
                <div className="space-y-3.5 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md">
                  <div className="space-y-0.5">
                    <span className="font-extrabold text-text-primary text-xs">Alerts Completion Webhook</span>
                    <span className="text-[11px] text-text-secondary block leading-normal">
                      Receive instant Slack or Discord notifications when transfer backups finish or fail.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary">
                        <Globe size={14} />
                      </span>
                      <input
                        type="url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="https://hooks.slack.com/services/..."
                        className="w-full pl-9 pr-3 py-2 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20 font-mono text-[11px] transition-all shadow-inner-sm"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleTestWebhook}
                      disabled={!webhookUrl}
                      className="px-4 py-2 rounded-xl bg-surface-2 hover:bg-surface-hover text-text-primary font-bold text-[11px] cursor-pointer disabled:opacity-40 disabled:pointer-events-none shrink-0 transition-all border-none shadow-sm active:scale-95"
                    >
                      Test Webhook
                    </button>
                  </div>
                </div>

                </SettingsSection>
                <SettingsSection title="Editing and startup">
                  <ExternalEditorCard />
                  <RestoreSessionCard />
                </SettingsSection>
                <SettingsSection title="Backup">
                  <BackupCard />
                </SettingsSection>
              </div>
            )}

            {/* SECURITY TAB */}
            {activeTab === 'security' && (
              <form onSubmit={handleSaveSecurity} className="space-y-5 text-left animate-fade-in">
                {/* Master Password Header Card */}
                <div className="p-4 rounded-2xl border border-border/80 bg-surface-2 text-text-primary space-y-2.5 shadow-md shadow-slate-950/5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Lock size={16} className="text-[#00b857] animate-pulse" />
                      <span className="font-extrabold text-xs tracking-wider uppercase text-text-primary">System Credential Seal</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#00b857]/20 border border-[#00b857]/30 text-[#00b857] text-[11px] font-extrabold tracking-wider uppercase">
                      AES-256 E2EE Active
                    </span>
                  </div>
                  <p className="text-[11px] text-text-secondary leading-relaxed">
                    Your master password derives an AES-256 key to cryptographically seal credential sets stored inside the OS Keychain. To lock or change your master key, use the locking menu in the main sidebar.
                  </p>
                </div>

                {/* Zero-Knowledge File Encryption */}
                <div className="space-y-3.5 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <span className="font-extrabold text-text-primary text-xs">Zero-Knowledge File Encryption</span>
                      <span className="text-[11px] text-text-secondary block leading-normal">
                        Encrypt files locally before upload, and decrypt automatically upon download.
                      </span>
                    </div>
                    <button role="switch" aria-checked={encryptionEnabled} aria-label="Zero-knowledge file encryption"
                      type="button"
                      onClick={() => setEncryptionEnabled(!encryptionEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        encryptionEnabled ? 'bg-[#00b857]' : 'bg-border-hover'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow ring-0 transition duration-200 ease-in-out ${
                          encryptionEnabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  
                  {encryptionEnabled && (
                    <div className="space-y-2 mt-2 pt-3 border-t border-border animate-scale-in">
                      <label className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                        Decryption Passphrase / Secret Key
                      </label>
                      <div className="relative">
                        <input
                          type={showDecryptionPassword ? 'text' : 'password'}
                          value={encryptionPassword}
                          onChange={(e) => setEncryptionPassword(e.target.value)}
                          placeholder="Enter secure encryption key..."
                          className="w-full pl-3 pr-10 py-2 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20 font-mono text-[11px] transition-all shadow-inner-sm"
                        />
                        <button aria-label={showDecryptionPassword ? 'Hide password' : 'Show password'}
                          type="button"
                          onClick={() => setShowDecryptionPassword(!showDecryptionPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer p-0.5 animate-fade-in"
                        >
                          {showDecryptionPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                      <div className="p-3 bg-amber-50/75 border border-amber-200/80 rounded-xl text-[11px] text-amber-700 leading-normal flex items-start gap-2">
                        <AlertCircle size={14} className="shrink-0 text-amber-600 mt-0.5" />
                        <p>
                          <strong>Important:</strong> Decryption requires your exact password. Recovering or resetting lost keys is cryptographically impossible.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* IP Access Allowlist */}
                <div className="space-y-3 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm transition-all hover:shadow-md">
                  <div className="space-y-0.5">
                    <span className="font-extrabold text-text-primary text-xs">IP Access Allowlist Filters</span>
                    <span className="text-[11px] text-text-secondary block leading-normal">
                      Configure client-side filter lists. Comma-separated list of allowed IPs or prefixes.
                    </span>
                  </div>
                  
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary">
                      <Globe size={14} />
                    </span>
                    <input
                      type="text"
                      value={ipAllowlist}
                      onChange={(e) => setIpAllowlist(e.target.value)}
                      placeholder="127.0.0.1, 192.168.1.*"
                      className="w-full pl-9 pr-3 py-2 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20 font-mono text-[11px] transition-all shadow-inner-sm"
                    />
                  </div>

                  <div className="flex gap-1.5 mt-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setIpAllowlist('127.0.0.1')}
                      className="px-2.5 py-1 rounded-lg bg-surface-0 hover:bg-surface-hover text-text-secondary hover:text-text-primary border border-border text-[11px] font-bold transition-all cursor-pointer"
                    >
                      Localhost Only
                    </button>
                    <button
                      type="button"
                      onClick={() => setIpAllowlist('192.168.1.*')}
                      className="px-2.5 py-1 rounded-lg bg-surface-0 hover:bg-surface-hover text-text-secondary hover:text-text-primary border border-border text-[11px] font-bold transition-all cursor-pointer"
                    >
                      Local Network Prefix
                    </button>
                    <button
                      type="button"
                      onClick={() => setIpAllowlist('')}
                      className="px-2.5 py-1 rounded-lg bg-surface-0 hover:bg-surface-hover text-text-secondary hover:text-text-primary border border-border text-[11px] font-bold transition-all cursor-pointer"
                    >
                      Allow All (Default)
                    </button>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-[#00b857] hover:bg-[#009b46] text-white text-xs font-bold transition-all border-none cursor-pointer shadow-md hover:shadow-[#00b857]/10"
                  >
                    Save Security Policies
                  </button>
                </div>
              </form>
            )}

            {/* ENTERPRISE TAB */}
            {activeTab === 'enterprise' && (
              <div className="space-y-5 text-left animate-fade-in">
                {/* Centralized Sync Metrics Banner */}
                <div className="p-4 rounded-2xl border border-border bg-surface-2 text-text-primary space-y-3.5 shadow-md shadow-slate-950/5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Award size={16} className="text-[#00b857] animate-pulse" />
                      <span className="font-extrabold text-xs tracking-wider uppercase text-text-primary">Centralized Team Sync</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#00b857]/20 border border-[#00b857]/30 text-[#00b857] text-[11px] font-extrabold tracking-wider uppercase">
                      Enterprise Mode
                    </span>
                  </div>
                  
                  {/* Stats Grid */}
                  <div className="grid grid-cols-3 gap-3 pt-1 border-t border-border">
                    <div className="p-2.5 bg-surface-0/60 border border-border rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Connected Vaults</span>
                      <span className="font-mono text-xs font-bold text-text-primary block">{vaults.length} Node(s)</span>
                    </div>
                    <div className="p-2.5 bg-surface-0/60 border border-border rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Sync Status</span>
                      <span className="text-xs font-bold block text-[#00b857]">{vaults.length > 0 ? 'Synchronized' : 'Idle'}</span>
                    </div>
                    <div className="p-2.5 bg-surface-0/60 border border-border rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Access Protocol</span>
                      <span className="font-mono text-xs font-bold text-text-primary block">E2EE API Key</span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                  {/* Left Column: Form */}
                  <form onSubmit={handleAddVault} className="p-4 rounded-2xl border border-border bg-surface-3 space-y-4 shadow-sm">
                    <span className="text-[11px] font-extrabold text-text-primary uppercase tracking-wider block">Add Corporate Vault</span>
                    
                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider">Vault Endpoint URL</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary">
                          <Server size={14} />
                        </span>
                        <input
                          type="url"
                          value={newVaultUrl}
                          onChange={(e) => setNewVaultUrl(e.target.value)}
                          placeholder="https://vault.corp.internal:8200/v1/secret/..."
                          required
                          className="w-full pl-9 pr-3 py-2 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20 font-mono text-[11px] shadow-inner-sm transition-all"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider">Vault Access Token</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary">
                          <Lock size={14} />
                        </span>
                        <input
                          type="password"
                          value={newVaultToken}
                          onChange={(e) => setNewVaultToken(e.target.value)}
                          placeholder="e.g. s.xxxxxxxxx"
                          className="w-full pl-9 pr-3 py-2 bg-surface-0 border border-border hover:border-border-hover rounded-xl text-text-primary focus:outline-none focus:border-[#00b857] focus:ring-1 focus:ring-[#00b857]/20 font-mono text-[11px] shadow-inner-sm transition-all"
                        />
                      </div>
                    </div>

                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleTestVault}
                        disabled={!newVaultUrl || loading || testingVault}
                        className="flex-1 px-3 py-2.5 rounded-xl bg-surface-2 hover:bg-surface-hover border border-border text-text-primary font-bold text-[11px] cursor-pointer disabled:opacity-50 disabled:pointer-events-none transition-all duration-150 active:scale-95"
                      >
                        {testingVault ? 'Testing...' : 'Test Connection'}
                      </button>
                      <button
                        type="submit"
                        disabled={!newVaultUrl || loading || testingVault}
                        className="flex-1 px-3 py-2.5 rounded-xl bg-[#00b857] hover:bg-[#009b46] text-white font-bold text-[11px] border-none cursor-pointer disabled:opacity-50 disabled:pointer-events-none transition-all shadow-sm active:scale-95"
                      >
                        {loading ? 'Connecting...' : 'Connect & Sync'}
                      </button>
                    </div>
                  </form>

                  {/* Right Column: Connection Registry list */}
                  <div className="space-y-3 flex flex-col min-h-0">
                    <span className="text-[11px] font-extrabold text-text-primary uppercase tracking-wider px-1">Active Integrations ({vaults.length})</span>
                    
                    <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 max-h-[260px]">
                      {vaults.length === 0 ? (
                        <div className="flex flex-col items-center justify-center p-8 rounded-2xl border border-dashed border-border bg-surface-0 text-center space-y-2 h-[200px]">
                          <Server size={20} className="text-text-secondary" />
                          <p className="text-[11px] text-text-secondary italic leading-normal max-w-[200px]">
                            No active corporate vaults configured. Synced teams connection profiles will appear here.
                          </p>
                        </div>
                      ) : (
                        vaults.map((v) => (
                          <div key={v.id} className="flex items-center justify-between p-3.5 rounded-2xl border border-border bg-surface-3 gap-3 shadow-sm hover:shadow transition-all">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="font-extrabold text-text-primary text-xs block truncate">{v.name}</span>
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#e6f8ee] border border-[#a3e9c5] text-[#00b857] text-[11px] font-extrabold tracking-wider uppercase shrink-0">
                                  <span className="relative flex h-1 w-1">
                                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00b857] opacity-75"></span>
                                    <span className="relative inline-flex rounded-full h-1 w-1 bg-[#00b857]"></span>
                                  </span>
                                  Live
                                </span>
                              </div>
                              <span className="text-[11px] text-text-secondary font-mono block truncate">{v.url}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSyncVault(v)}
                                className="px-2.5 py-1.5 rounded-lg bg-[#00b857]/10 hover:bg-[#00b857]/20 text-[#00b857] font-bold text-[11px] cursor-pointer border-none transition-all duration-150 active:scale-95"
                              >
                                Sync
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveVault(v.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600 font-bold text-[11px] cursor-pointer border-none transition-all duration-150 active:scale-95"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* MIGRATION TAB */}
            {activeTab === 'migration' && (
              <div className="animate-fade-in">
                <SiteImportPanel />
              </div>
            )}

            {/* PLUGINS TAB */}
            {activeTab === 'plugins' && (
              <PluginsTab onClose={onClose} loading={loading} setLoading={setLoading} setError={setError} setSuccess={setSuccess} />
            )}

            {activeTab === 'automation' &&
              (movedToWorkflows() ? (
                <MovedToWorkflows what="Automations" only="event" onOpen={onClose} />
              ) : (
                <div className="flex-1 overflow-y-auto p-6 md:p-8 animate-fade-in">
                  <AutomationPanel onCloseSettings={onClose} />
                </div>
              ))}

            {activeTab === 'agents' && <AgentsTab />}

            {activeTab === 'about' && (
              <AboutTab />
            )}

            {activeTab === 'credits' && (
              <CreditsTab />
            )}
            
          </div>
        </div>
      </div>
    </div>
  );
}
