// Settings → Plugins: the catalogue, installed plugins and their settings.
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Server, Power, Trash2 } from 'lucide-react';
import { usePluginStore } from '../../../stores/pluginStore';
import { useFileSystemStore } from '../../../stores/fileSystemStore';
import { useModalStore } from '../../../stores/modalStore';
import { getSetting, saveSetting } from '../../../lib/tauri-api';
import { describeAbilities } from '../../../lib/pluginHost';
import { PluginMarketplace } from '../PluginMarketplace';

interface PluginsTabProps {
  onClose: () => void;
  loading: boolean;
  setLoading: (v: boolean) => void;
  setError: (v: string | null) => void;
  setSuccess: (v: string | null) => void;
}

export function PluginsTab({ onClose, loading, setLoading, setError, setSuccess }: PluginsTabProps) {
  const confirm = useModalStore((s) => s.confirm);
  // Plugin System Bindings
  const plugins = usePluginStore((s) => s.plugins);
  const registeredSettings = usePluginStore((s) => s.registeredSettings);
  const loadErrors = usePluginStore((s) => s.loadErrors);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const deletePlugin = usePluginStore((s) => s.deletePlugin);
  const [pluginSettingsState, setPluginSettingsState] = useState<Record<string, string>>({});

  useEffect(() => {
    {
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
  }, [registeredSettings]);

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

  return (
    <div className="space-y-6 text-left animate-fade-in">
      {/* Header card */}
      <div className="flex items-center justify-between p-4 rounded-2xl border border-border bg-surface-2 text-text-primary shadow-md shadow-slate-950/5">
        <div className="space-y-1">
          <span className="font-extrabold text-xs tracking-wider uppercase text-text-primary block">Extend FilePilot Modules</span>
          <p className="text-[11px] text-text-secondary leading-relaxed max-w-md">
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
            className="px-3.5 py-2 bg-surface-hover hover:bg-text-muted/40 text-text-secondary hover:text-text-primary text-[11px] font-bold rounded-xl border-none shadow-sm cursor-pointer transition-all duration-150 active:scale-95"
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
            <Server size={24} className="text-text-secondary" />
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
                      <div className="flex flex-wrap gap-1.5 pt-1" aria-label="What this plugin can do">
                        {describeAbilities(manifest).map((a) => (
                          <span key={a} className="text-[10.5px] px-2 py-0.5 rounded-md bg-surface-2 text-text-secondary border border-border">
                            {a}
                          </span>
                        ))}
                      </div>
                      {isEnabled && loadErrors[manifest.id] && (
                        <div className="mt-1 text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                          Not running: {loadErrors[manifest.id]}
                        </div>
                      )}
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
  );
}
