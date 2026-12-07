import { useState, useEffect } from 'react';
import { SiteImportPanel } from './SiteImportPanel';
import { AutomationPanel } from './AutomationPanel';
import { PluginMarketplace } from './PluginMarketplace';
import { X, Award, AlertCircle, CheckCircle, Loader2, Trash2, Power, Globe, Eye, EyeOff, Server, Lock, Cpu, Timer, Check, ExternalLink, Heart } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { getSetting, saveSetting, testWebhookNotification, fetchVaultProfiles, testVaultConnection, reloadBandwidthSettings } from '../../lib/tauri-api';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { usePluginStore } from '../../stores/pluginStore';
import { useModalStore } from '../../stores/modalStore';
import { invoke } from '@tauri-apps/api/core';

interface SettingsModalProps {
  onClose: () => void;
  initialTab?: TabType;
}

type TabType = 'general' | 'security' | 'enterprise' | 'migration' | 'plugins' | 'automation' | 'about' | 'credits';

export function SettingsModal({ onClose, initialTab }: SettingsModalProps) {
  const {
    encryptionEnabled,
    setEncryptionEnabled,
    encryptionPassword,
    setEncryptionPassword,
  } = useFileSystemStore();

  const { confirm } = useModalStore();

  const [activeTab, setActiveTab] = useState<TabType>(initialTab || 'general');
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
  
  // Plugin System Bindings
  const plugins = usePluginStore((s) => s.plugins);
  const registeredSettings = usePluginStore((s) => s.registeredSettings);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const deletePlugin = usePluginStore((s) => s.deletePlugin);
  const [pluginSettingsState, setPluginSettingsState] = useState<Record<string, string>>({});

  useEffect(() => {
    if (activeTab === 'plugins') {
      const loadPluginSettings = async () => {
        const settingsMap: Record<string, string> = {};
        for (const s of registeredSettings) {
          const dbKey = `plugin:${s.pluginId}:${s.key}`;
          try {
            const val = await getSetting(dbKey);
            settingsMap[dbKey] = val !== null ? val : String(s.default || '');
          } catch (_) {
            settingsMap[dbKey] = String(s.default || '');
          }
        }
        setPluginSettingsState(settingsMap);
      };
      loadPluginSettings();
    }
  }, [activeTab, registeredSettings]);

  const handleSavePluginSetting = async (pluginId: string, key: string, value: string) => {
    const dbKey = `plugin:${pluginId}:${key}`;
    setPluginSettingsState(prev => ({ ...prev, [dbKey]: value }));
    try {
      await saveSetting(dbKey, value);
    } catch (err) {
      console.error('Failed to save plugin setting:', err);
    }
  };

  const handleInstallPlugin = async () => {
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const installed = await invoke<boolean>('select_and_install_plugin');
      if (!installed) return; // dialog cancelled
      await usePluginStore.getState().initializePlugins();
      setSuccess('Plugin installed successfully!');
    } catch (err: any) {
      setError(err.toString());
    } finally {
      setLoading(false);
    }
  };

  const handleDeletePlugin = async (pluginId: string) => {
    const ok = await confirm(
      'Delete Plugin',
      'Are you sure you want to delete this plugin? This will remove all its files.'
    );
    if (!ok) {
      return;
    }
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      await deletePlugin(pluginId);
      setSuccess('Plugin deleted successfully.');
    } catch (err: any) {
      setError(err.toString());
    } finally {
      setLoading(false);
    }
  };
  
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
    loadSettings();
  }, []);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccess(null);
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
      setSuccess('General & transfer settings saved successfully.');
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
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      {/* Modal Content */}
      <div className="relative w-full max-w-4xl bg-surface-1 text-text-primary rounded-2xl shadow-2xl overflow-hidden flex h-[660px] animate-fade-in text-xs">
        
        {/* Sidebar Nav */}
        <div className="w-48 border-r border-slate-800 bg-[#001e2b] p-4 flex flex-col justify-between shrink-0 select-none">
          <div className="space-y-4">
            <div className="px-1">
              <h2 className="text-xs font-bold text-white tracking-wider uppercase">Settings</h2>
              <p className="text-[11px] text-slate-400 mt-0.5">Configure Client</p>
            </div>
            
            <nav className="flex flex-col gap-1.5 font-sans">
              <button
                type="button"
                onClick={() => { setActiveTab('general'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'general'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                General & Transfer
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('security'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'security'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Security & IP
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('enterprise'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'enterprise'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Enterprise Sync
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('migration'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'migration'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Migration & Import
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('plugins'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'plugins'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Plugins & Extensions
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('automation'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'automation'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Automations
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('about'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'about'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                About FilePilot
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('credits'); setError(null); setSuccess(null); }}
                className={`w-full text-left px-3 py-1.5 rounded-lg font-bold transition-colors border-none cursor-pointer ${
                  activeTab === 'credits'
                    ? 'bg-[#00b857] text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Credits & Thanks
              </button>
            </nav>
          </div>

          <div className="px-1 text-[11px] text-slate-500 font-mono leading-relaxed border-t border-slate-800 pt-3">
            FilePilot Client<br />v{__APP_VERSION__}
          </div>
        </div>

        {/* Form Body Area */}
        <div className="flex-1 flex flex-col min-w-0 bg-surface-1 text-text-primary">
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-surface-2 shrink-0">
            <span className="font-bold text-text-primary text-xs uppercase tracking-wider">
              {activeTab === 'general' ? 'General Configuration' : 
               activeTab === 'security' ? 'Security Policies' : 
               activeTab === 'enterprise' ? 'Corporate Integrations' : 
               activeTab === 'migration' ? 'Import sites from other clients' : 
               activeTab === 'plugins' ? 'Plugin & Extension Manager' : 
               activeTab === 'automation' ? 'Automations' :
               activeTab === 'about' ? 'About FilePilot' : 'Credits & Thanks'}
            </span>
            <button aria-label="Close settings"
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            
            {loading && (
              <div className="flex items-center gap-2 p-2.5 rounded bg-blue-50 border border-blue-100 text-[11px] text-blue-700">
                <Loader2 size={13} className="animate-spin shrink-0 text-blue-500" />
                <span>Processing operation, please wait...</span>
              </div>
            )}

            {success && (
              <div className="flex items-start gap-2 p-2.5 rounded bg-green-50 border border-green-100 text-[11px] text-green-700 animate-fade-in text-left">
                <CheckCircle size={13} className="shrink-0 mt-0.5 text-green-600" />
                <span>{success}</span>
              </div>
            )}
            
            {error && (
              <div className="flex items-start gap-2 p-2.5 rounded bg-red-50 border border-red-100 text-[11px] text-red-600 animate-fade-in text-left">
                <AlertCircle size={13} className="shrink-0 mt-0.5 text-red-500" />
                <span>{error}</span>
              </div>
            )}

            {/* GENERAL TAB */}
            {activeTab === 'general' && (
              <form onSubmit={handleSaveGeneral} className="space-y-5 text-left animate-fade-in">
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
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] cursor-pointer disabled:opacity-40 disabled:pointer-events-none shrink-0 transition-all border-none shadow-sm active:scale-95"
                    >
                      Test Webhook
                    </button>
                  </div>
                </div>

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
                          <select
                            value={bandwidthStart}
                            onChange={(e) => setBandwidthStart(Number(e.target.value))}
                            className="bg-surface-3 border border-border text-text-primary font-mono text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#00b857] cursor-pointer"
                          >
                            {Array.from({ length: 24 }).map((_, h) => (
                              <option key={h} value={h}>{h}:00</option>
                            ))}
                          </select>
                          <span className="text-[11px] font-bold text-text-secondary font-mono">to</span>
                          <select
                            value={bandwidthEnd}
                            onChange={(e) => setBandwidthEnd(Number(e.target.value))}
                            className="bg-surface-3 border border-border text-text-primary font-mono text-[11px] rounded-lg px-2 py-1 focus:outline-none focus:border-[#00b857] cursor-pointer"
                          >
                            {Array.from({ length: 24 }).map((_, h) => (
                              <option key={h} value={h}>{h}:00</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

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

                <div className="pt-2">
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-[#00b857] hover:bg-[#009b46] text-white text-xs font-bold transition-all border-none cursor-pointer shadow-md hover:shadow-[#00b857]/10"
                  >
                    Save General Settings
                  </button>
                </div>
              </form>
            )}

            {/* SECURITY TAB */}
            {activeTab === 'security' && (
              <form onSubmit={handleSaveSecurity} className="space-y-5 text-left animate-fade-in">
                {/* Master Password Header Card */}
                <div className="p-4 rounded-2xl border border-border/80 bg-slate-900 text-white space-y-2.5 shadow-md shadow-slate-950/5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Lock size={16} className="text-[#00b857] animate-pulse" />
                      <span className="font-extrabold text-xs tracking-wider uppercase text-slate-200">System Credential Seal</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#00b857]/20 border border-[#00b857]/30 text-[#00b857] text-[11px] font-extrabold tracking-wider uppercase">
                      AES-256 E2EE Active
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-350 leading-relaxed">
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
                <div className="p-4 rounded-2xl border border-border bg-slate-900 text-white space-y-3.5 shadow-md shadow-slate-950/5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Award size={16} className="text-[#00b857] animate-pulse" />
                      <span className="font-extrabold text-xs tracking-wider uppercase text-slate-200">Centralized Team Sync</span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#00b857]/20 border border-[#00b857]/30 text-[#00b857] text-[11px] font-extrabold tracking-wider uppercase">
                      Enterprise Mode
                    </span>
                  </div>
                  
                  {/* Stats Grid */}
                  <div className="grid grid-cols-3 gap-3 pt-1 border-t border-slate-800">
                    <div className="p-2.5 bg-slate-950/60 border border-slate-800 rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Connected Vaults</span>
                      <span className="font-mono text-xs font-bold text-white block">{vaults.length} Node(s)</span>
                    </div>
                    <div className="p-2.5 bg-slate-950/60 border border-slate-800 rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Sync Status</span>
                      <span className="text-xs font-bold block text-[#00b857]">{vaults.length > 0 ? 'Synchronized' : 'Idle'}</span>
                    </div>
                    <div className="p-2.5 bg-slate-950/60 border border-slate-800 rounded-xl space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Access Protocol</span>
                      <span className="font-mono text-xs font-bold text-white block">E2EE API Key</span>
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
                          <Server size={20} className="text-slate-300" />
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
              <div className="space-y-6 text-left animate-fade-in">
                {/* Header card */}
                <div className="flex items-center justify-between p-4 rounded-2xl border border-border bg-slate-900 text-white shadow-md shadow-slate-950/5">
                  <div className="space-y-1">
                    <span className="font-extrabold text-xs tracking-wider uppercase text-slate-200 block">Extend FilePilot Modules</span>
                    <p className="text-[11px] text-slate-350 leading-relaxed max-w-md">
                      Install external plugins to add connection protocols, custom panels, or settings fields.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        useFileSystemStore.getState().addPluginDocsTab();
                        onClose();
                      }}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-350 hover:text-white text-[11px] font-bold rounded-xl border-none shadow-sm cursor-pointer transition-all duration-150 active:scale-95"
                    >
                      Creator Guide
                    </button>
                    <button
                      type="button"
                      onClick={handleInstallPlugin}
                      disabled={loading}
                      className="px-3.5 py-2 bg-[#00b857] hover:bg-[#009b46] text-white text-[11px] font-bold rounded-xl border-none shadow-sm cursor-pointer transition-all duration-150 active:scale-95 disabled:opacity-50 disabled:pointer-events-none"
                    >
                      Install from folder…
                    </button>
                  </div>
                </div>

                <PluginMarketplace />

                {/* Installed list */}
                <div className="space-y-4">
                  <span className="text-[11px] font-extrabold text-text-primary uppercase tracking-wider px-1 block">Installed Plugins ({plugins.length})</span>
                  
                  {plugins.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-8 rounded-2xl border border-dashed border-border bg-surface-0 text-center space-y-2 h-[220px]">
                      <Server size={24} className="text-slate-300" />
                      <p className="text-[11px] text-text-secondary italic leading-normal max-w-[200px] bg-transparent border-none">
                        No plugins installed yet. Install one from the catalogue above, or from a folder.
                      </p>
                    </div>
                  ) : (
                    <div className="grid gap-4">
                      {plugins.map((plugin) => {
                        const manifest = plugin.manifest;
                        const isEnabled = plugin.enabled;
                        const pluginSettings = registeredSettings.filter(s => s.pluginId === manifest.id);

                        return (
                          <div key={manifest.id} className="p-4 rounded-2xl border border-border bg-surface-3 hover:shadow-md transition-all duration-200 flex flex-col gap-3.5">
                            <div className="flex items-start justify-between gap-4">
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-extrabold text-text-primary text-xs">{manifest.name}</span>
                                  <span className="text-[11px] bg-surface-2 text-text-secondary px-2 py-0.5 rounded-full font-mono font-medium">v{manifest.version}</span>
                                  {manifest.protocol && (
                                    <span className="text-[11px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full font-bold">
                                      protocol: {manifest.protocol.scheme}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-text-secondary leading-relaxed">{manifest.description || 'No description provided.'}</p>
                                <div className="text-[11px] text-text-secondary font-mono">ID: {manifest.id}</div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {/* Toggle Enable Switch */}
                                <button
                                  type="button"
                                  onClick={() => togglePlugin(manifest.id, !isEnabled)}
                                  className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                                    isEnabled
                                      ? 'bg-[#00b857]/10 text-[#00b857] border-[#00b857]/30 hover:bg-[#00b857]/15'
                                      : 'bg-surface-0 text-text-secondary border-border hover:bg-surface-hover'
                                  }`}
                                >
                                  <Power size={11} />
                                  {isEnabled ? 'Active' : 'Disabled'}
                                </button>

                                {/* Delete Button */}
                                <button
                                  type="button"
                                  onClick={() => handleDeletePlugin(manifest.id)}
                                  className="p-1.5 rounded-xl border border-border hover:bg-red-50 hover:border-red-200 text-text-secondary hover:text-red-600 cursor-pointer transition-colors bg-surface-3 shadow-sm"
                                  title="Delete plugin"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>

                            {/* Dynamic Plugin Settings Form */}
                            {isEnabled && pluginSettings.length > 0 && (
                              <div className="mt-1 pt-3.5 border-t border-border space-y-3">
                                <span className="text-[11px] font-bold text-text-secondary block uppercase tracking-wider">Plugin Configuration</span>
                                <div className="grid gap-3.5 sm:grid-cols-2">
                                  {pluginSettings.map((s) => {
                                    const dbKey = `plugin:${s.pluginId}:${s.key}`;
                                    const currentValue = pluginSettingsState[dbKey] || '';
                                    const isBoolean = s.type === 'boolean';

                                    return (
                                      <div key={s.key} className={isBoolean ? "flex items-center justify-between p-3 bg-surface-0 rounded-xl border border-border" : "space-y-1.5"}>
                                        {isBoolean ? (
                                          <>
                                            <span className="text-[11px] font-bold text-text-primary block">{s.label}</span>
                                            <button role="switch" aria-checked={currentValue === 'true'} aria-label={s.label}
                                              type="button"
                                              onClick={() => handleSavePluginSetting(s.pluginId, s.key, String(currentValue !== 'true'))}
                                              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                                                currentValue === 'true' ? 'bg-[#00b857]' : 'bg-border-hover'
                                              }`}
                                            >
                                              <span
                                                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow ring-0 transition duration-200 ease-in-out ${
                                                  currentValue === 'true' ? 'translate-x-4' : 'translate-x-0'
                                                }`}
                                              />
                                            </button>
                                          </>
                                        ) : (
                                          <>
                                            <label className="text-[11px] font-bold text-text-secondary block uppercase tracking-wider">{s.label}</label>
                                            <input
                                              type={s.type === 'password' ? 'password' : s.type === 'number' ? 'number' : 'text'}
                                              value={currentValue}
                                              onChange={(e) => handleSavePluginSetting(s.pluginId, s.key, e.target.value)}
                                              className="w-full text-[11px] text-text-primary px-3 py-2 rounded-xl border border-border bg-surface-0/50 hover:bg-surface-hover focus:border-[#00b857] focus:bg-surface-1 outline-none transition-all duration-150"
                                            />
                                          </>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'automation' && (
              <div className="flex-1 overflow-y-auto p-6 md:p-8 animate-fade-in">
                <AutomationPanel onCloseSettings={onClose} />
              </div>
            )}

            {activeTab === 'about' && (
              <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 animate-fade-in text-left">
                <div className="flex flex-col items-center text-center p-6 bg-surface-3 border border-border rounded-2xl shadow-sm space-y-4">
                  <img src="/filepilotico.png" alt="FilePilot" className="w-16 h-16 object-contain" />
                  <div className="space-y-1">
                    <h3 className="text-lg font-extrabold text-text-primary tracking-tight">FilePilot Client</h3>
                    <p className="text-xs text-[#00b857] font-semibold tracking-wider uppercase">FTP & SFTP Client • v{__APP_VERSION__}</p>
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed max-w-md">
                    A next-generation, high-performance transfer client. Designed with robust multi-threaded engines, local sandboxed automation scripts, and hardware security boundaries.
                  </p>
                </div>

                <div className="bg-surface-3 border border-border rounded-2xl p-5 shadow-sm space-y-4">
                  <h4 className="text-xs font-extrabold text-text-primary uppercase tracking-wider">
                    Author Details
                  </h4>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 rounded-xl bg-surface-1 border border-border">
                    <div>
                      <p className="text-sm font-bold text-text-primary">Abhishek Bagul</p>
                      <p className="text-xs text-text-muted">Lead Developer & Architect</p>
                    </div>
                    <a
                      href="https://github.com/abhibagul"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-xl border border-slate-700 hover:border-slate-600 transition-all cursor-pointer shadow-sm select-none"
                    >
                      <span>github.com/abhibagul</span>
                      <ExternalLink size={12} />
                    </a>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'credits' && (
              <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 animate-fade-in text-left">
                <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-3">
                  <div className="flex items-center gap-2">
                    <Heart size={16} className="text-red-500 fill-current animate-pulse" />
                    <h4 className="text-xs font-extrabold text-text-primary uppercase tracking-wider">
                      Dependencies & Open Source Projects
                    </h4>
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    FilePilot is built upon the shoulders of giants. We sincerely thank the developers of the following open-source projects that form the core foundations of this application:
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">Tauri Framework</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Powers the lightweight application shell, OS window layers, and secure native command IPC channels.</p>
                  </div>
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">React & TypeScript</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Provides the reactive frontend layout, type-safe data-flow stores, and custom client dashboard interfaces.</p>
                  </div>
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">Vite Bundler</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Allows lightning-fast Hot Module Replacement and production-grade client code bundling optimizations.</p>
                  </div>
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">Lucide Icons</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Provides the beautiful, clean, and highly customizable icon sets rendered throughout the workspace.</p>
                  </div>
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">Sequelize & SQLite</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Drives the persistent local configuration store, connection managers, and local encryption vaults.</p>
                  </div>
                  <div className="p-4 bg-surface-3 border border-border rounded-2xl space-y-1">
                    <h5 className="font-bold text-text-primary text-xs">Suppaftp & Russh</h5>
                    <p className="text-[11px] text-text-secondary leading-relaxed">Provides underlying native Rust transfer layers for FTP, SFTP, and secure connection pools.</p>
                  </div>
                </div>

                <div className="p-4 bg-surface-3 border border-border rounded-2xl text-center">
                  <p className="text-[11px] text-text-secondary italic">
                    Special thanks to the global open-source community for making modern software engineering possible!
                  </p>
                </div>
              </div>
            )}
            
          </div>
        </div>
      </div>
    </div>
  );
}
