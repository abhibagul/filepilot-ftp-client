// Settings → Plugins: the catalogue, installed plugins, their settings and logs,
// and building your own.
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Puzzle, Trash2, FolderOpen, FilePlus2, RefreshCw, ChevronDown, ChevronRight, ShieldCheck, Globe, FileText, FileOutput, SquareTerminal, BookOpen, Code2 } from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../../stores/pluginStore';
import { useFileSystemStore } from '../../../stores/fileSystemStore';
import { useModalStore } from '../../../stores/modalStore';
import { useToastStore } from '../../../stores/toastStore';
import * as api from '../../../lib/tauri-api';
import { contributionAbilities, declaredPermissions, PERMISSION_TEXT, type Permission } from '../../../lib/pluginContributions';
import { starterFiles, slugify } from '../../../lib/pluginStarter';
import { PluginMarketplace } from '../PluginMarketplace';
import { Switch, settingsCard } from './PreferencesCards';

interface PluginsTabProps {
  onClose: () => void;
  loading: boolean;
  setLoading: (v: boolean) => void;
  setError: (v: string | null) => void;
  setSuccess: (v: string | null) => void;
}

const PERMISSION_ICON: Record<Permission, typeof Globe> = {
  network: Globe,
  'files:read': FileText,
  'files:write': FileOutput,
  ssh: SquareTerminal,
};

/** What a plugin adds and may do, for its card and before installing. */
export function PluginPermissions({ manifest, detailed = false }: { manifest: PluginManifest; detailed?: boolean }) {
  const perms = declaredPermissions(manifest);
  const adds = contributionAbilities(manifest);
  return (
    <div className="space-y-2">
      {adds.length > 0 && (
        <div>
          <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1">Adds</span>
          <ul className="list-none m-0 p-0 flex flex-wrap gap-1.5">
            {adds.map((a) => (
              <li key={a} className="text-[11px] px-2 py-0.5 rounded-md bg-surface-2 text-text-secondary border border-border">
                {a}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <span className="block text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1">May</span>
        <ul className="list-none m-0 p-0 space-y-1">
          {perms.map((p) => {
            const Icon = PERMISSION_ICON[p];
            return (
              <li key={p} className="flex items-start gap-2 text-[11px] text-text-primary">
                <Icon size={13} className="text-amber-500 mt-px shrink-0" aria-hidden />
                <span>
                  {PERMISSION_TEXT[p].title}
                  {detailed && <span className="block text-text-muted">{PERMISSION_TEXT[p].detail}</span>}
                </span>
              </li>
            );
          })}
          {!perms.includes('network') && (
            <li className="flex items-center gap-2 text-[11px] text-text-secondary">
              <ShieldCheck size={13} className="text-accent-green shrink-0" aria-hidden /> No internet access
            </li>
          )}
          {perms.length === 0 && (
            <li className="flex items-center gap-2 text-[11px] text-text-secondary">
              <ShieldCheck size={13} className="text-accent-green shrink-0" aria-hidden /> No access to your files or servers
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

/** "Install this plugin?" with what it adds and may do. */
function InstallReview({ manifest, onInstall, onCancel }: { manifest: PluginManifest; onInstall: () => void; onCancel: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="install-review-title" className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55" onClick={onCancel} />
      <div className="relative w-full max-w-md rounded-2xl border border-border bg-surface-1 shadow-2xl text-left p-5 space-y-4 animate-scale-in">
        <div className="flex items-start gap-3">
          <span className="w-9 h-9 rounded-lg bg-teal-500/15 text-teal-500 flex items-center justify-center shrink-0" aria-hidden>
            <Puzzle size={18} />
          </span>
          <div className="min-w-0">
            <h2 id="install-review-title" className="text-sm font-bold text-text-primary">
              Install {manifest.name}?
            </h2>
            <p className="text-[11px] text-text-secondary">
              v{manifest.version}
              {manifest.author ? ` · by ${manifest.author}` : ''} · {manifest.id}
            </p>
          </div>
        </div>
        {manifest.description && <p className="text-xs text-text-secondary">{manifest.description}</p>}
        <PluginPermissions manifest={manifest} detailed />
        <p className="text-[11px] text-text-muted">It runs in its own sandbox and can only do what is listed. Only install plugins you trust.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer">
            Cancel
          </button>
          <button type="button" onClick={onInstall} className="h-8 px-4 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-xs font-bold border-none cursor-pointer">
            Install
          </button>
        </div>
      </div>
    </div>
  );
}

function PluginLog({ pluginId }: { pluginId: string }) {
  const lines = usePluginStore((s) => s.logs[pluginId]) ?? [];
  const [open, setOpen] = useState(false);
  const errors = lines.filter((l) => l.level === 'error').length;
  return (
    <div className="pt-3 border-t border-border">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary hover:text-text-primary bg-transparent border-none p-0 cursor-pointer">
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        Log ({lines.length}
        {errors ? `, ${errors} error${errors === 1 ? '' : 's'}` : ''})
      </button>
      {open && (
        <div className="mt-2 space-y-1.5">
          <pre className="m-0 max-h-48 overflow-auto p-2.5 rounded-lg bg-surface-1 border border-border text-[11px] font-mono text-text-secondary whitespace-pre-wrap">
            {lines.length
              ? lines.map((l) => `${new Date(l.at).toLocaleTimeString()} ${l.level === 'error' ? 'ERROR ' : l.level === 'warn' ? 'WARN ' : ''}${l.message}`).join('\n')
              : 'Nothing logged yet. Plugins log with FilePilotAPI.log() and ctx.log().'}
          </pre>
          {lines.length > 0 && (
            <button type="button" onClick={() => usePluginStore.getState().clearLog(pluginId)} className="text-[11px] text-text-muted hover:text-text-primary bg-transparent border-none p-0 cursor-pointer">
              Clear the log
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function PluginsTab({ onClose, loading, setLoading, setError, setSuccess }: PluginsTabProps) {
  const confirm = useModalStore((s) => s.confirm);
  const plugins = usePluginStore((s) => s.plugins);
  const registeredSettings = usePluginStore((s) => s.registeredSettings);
  const loadErrors = usePluginStore((s) => s.loadErrors);
  const devPaths = usePluginStore((s) => s.devPaths);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const deletePlugin = usePluginStore((s) => s.deletePlugin);
  const [pluginSettingsState, setPluginSettingsState] = useState<Record<string, string>>({});
  const [review, setReview] = useState<{ manifest: PluginManifest; path: string } | null>(null);

  useEffect(() => {
    const load = async () => {
      const map: Record<string, string> = {};
      for (const s of registeredSettings) {
        const dbKey = `plugin:${s.pluginId}:${s.key}`;
        try {
          const val = await api.getSetting(dbKey);
          map[dbKey] = val !== null ? val : String(s.default ?? '');
        } catch {
          map[dbKey] = String(s.default ?? '');
        }
      }
      setPluginSettingsState(map);
    };
    void load();
  }, [registeredSettings]);

  const saveSetting = async (pluginId: string, key: string, value: string) => {
    const dbKey = `plugin:${pluginId}:${key}`;
    setPluginSettingsState((prev) => ({ ...prev, [dbKey]: value }));
    await api.saveSetting(dbKey, value).catch((err) => console.error('Failed to save plugin setting:', err));
  };

  const run = async (work: () => Promise<string | void>) => {
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const message = await work();
      if (message) setSuccess(message);
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  };

  // Install from a folder: show what it asks for first.
  const pickToInstall = () =>
    run(async () => {
      const path = await invoke<string | null>('pick_plugin_folder');
      if (!path) return;
      const manifest = await invoke<PluginManifest>('inspect_plugin_folder', { path });
      setReview({ manifest, path });
    });
  const install = () =>
    run(async () => {
      if (!review) return;
      const { manifest, path } = review;
      setReview(null);
      await invoke('install_plugin', { srcPath: path });
      await usePluginStore.getState().initializePlugins();
      return `Installed ${manifest.name}.`;
    });

  const remove = async (manifest: PluginManifest) => {
    if (!(await confirm('Remove plugin', `Remove ${manifest.name}? Its files are deleted; its settings stay.`, { danger: true, confirmLabel: 'Remove' }))) return;
    await run(async () => {
      await deletePlugin(manifest.id);
      return `Removed ${manifest.name}.`;
    });
  };

  // Developers: work on a plugin straight from its folder.
  const loadDevFolder = () =>
    run(async () => {
      const path = await invoke<string | null>('pick_plugin_folder');
      if (!path) return;
      await usePluginStore.getState().addDevPlugin(path);
      return 'Loaded. FilePilot reloads the plugin whenever you save its files.';
    });

  const newPlugin = async () => {
    const name = await useModalStore.getState().prompt('New plugin', 'Name of your plugin:', 'My plugin');
    if (!name?.trim()) return;
    useToastStore.getState().addToast('Choose the folder to create it in.', 'info', 3000);
    await run(async () => {
      const parent = await invoke<string | null>('pick_plugin_folder');
      if (!parent) return;
      const sep = parent.includes('\\') ? '\\' : '/';
      const folder = `${parent.replace(/[/\\]+$/, '')}${sep}${slugify(name)}`;
      await api.createDirectory('local', folder, true);
      for (const [file, content] of Object.entries(starterFiles(name.trim()))) {
        await api.writeFileContent('local', `${folder}${sep}${file}`, content);
      }
      await usePluginStore.getState().addDevPlugin(folder);
      return `Made ${name.trim()} in ${folder}. Open index.js in your editor: FilePilot reloads it when you save.`;
    });
  };

  const devErrors = Object.entries(loadErrors).filter(([k]) => k.startsWith('dev:'));

  return (
    <div className="space-y-8 text-left">
      <div className={`${settingsCard} flex items-start justify-between gap-4 !space-y-0`}>
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Puzzle size={15} className="text-teal-500" aria-hidden />
            <span className="font-extrabold text-text-primary text-xs">Add to FilePilot</span>
          </div>
          <p className="text-[11px] text-text-secondary leading-relaxed">
            Plugins add kinds of connections, workflow steps, right-click commands, file previews and panels. Each runs in its own
            sandbox and can only use what it asks for when you install it.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              useFileSystemStore.getState().addPluginDocsTab();
              onClose();
            }}
            className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary flex items-center gap-1.5 cursor-pointer"
          >
            <BookOpen size={12} aria-hidden /> Guide
          </button>
          <button
            type="button"
            onClick={pickToInstall}
            disabled={loading}
            className="h-8 px-3 rounded-lg bg-[#00b857] hover:bg-[#00a34b] text-white text-[11px] font-bold border-none cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
          >
            <FolderOpen size={12} aria-hidden /> Install from a folder…
          </button>
        </div>
      </div>

      <PluginMarketplace />

      <section className="space-y-3" aria-labelledby="installed-plugins">
        <h4 id="installed-plugins" className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
          Installed ({plugins.length})
        </h4>
        {plugins.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 rounded-2xl border border-dashed border-border text-center space-y-2">
            <Puzzle size={22} className="text-text-muted" aria-hidden />
            <p className="text-[11px] text-text-secondary max-w-xs">No plugins yet. Install one from the catalogue above, from a folder, or build your own below.</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {plugins.map((plugin) => {
              const manifest = plugin.manifest;
              const settings = registeredSettings.filter((s) => s.pluginId === manifest.id);
              const error = plugin.enabled ? loadErrors[manifest.id] : undefined;
              return (
                <article key={`${manifest.id}${plugin.dev ?? ''}`} aria-label={manifest.name} className={`${settingsCard} !space-y-3`}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h5 className="font-extrabold text-text-primary text-xs m-0">{manifest.name}</h5>
                        <span className="text-[11px] bg-surface-2 text-text-secondary px-2 py-0.5 rounded-full font-mono">v{manifest.version}</span>
                        {plugin.dev && <span className="text-[11px] bg-teal-500/15 text-text-primary px-2 py-0.5 rounded-full font-semibold">Developing</span>}
                      </div>
                      <p className="text-[11px] text-text-secondary leading-relaxed">{manifest.description || 'No description.'}</p>
                      <p className="text-[11px] text-text-muted font-mono break-all">{plugin.dev ?? manifest.id}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {plugin.dev ? (
                        <>
                          <button type="button" onClick={() => void usePluginStore.getState().initializePlugins()} title="Reload now" aria-label={`Reload ${manifest.name}`} className="w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary flex items-center justify-center cursor-pointer">
                            <RefreshCw size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void run(async () => usePluginStore.getState().removeDevPlugin(plugin.dev!).then(() => `Stopped developing ${manifest.name} (its folder is kept).`))}
                            title="Stop loading this folder"
                            aria-label={`Stop loading ${manifest.name}`}
                            className="w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      ) : (
                        <>
                          <Switch checked={plugin.enabled} onChange={(on) => void togglePlugin(manifest.id, on)} label={`${manifest.name} on`} />
                          <button type="button" onClick={() => void remove(manifest)} title="Remove plugin" aria-label={`Remove ${manifest.name}`} className="w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-accent-red/10 hover:border-accent-red/40 text-text-secondary hover:text-accent-red flex items-center justify-center cursor-pointer">
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <PluginPermissions manifest={manifest} />

                  {error && (
                    <p role="alert" className="text-[11px] text-text-primary bg-accent-red/10 border border-accent-red/25 rounded-lg px-2.5 py-1.5">
                      Not running: {error}
                    </p>
                  )}

                  {plugin.enabled && settings.length > 0 && (
                    <div className="pt-3 border-t border-border space-y-3">
                      <span className="block text-[11px] font-bold uppercase tracking-wider text-text-muted">Settings</span>
                      <div className="grid gap-3 sm:grid-cols-2">
                        {settings.map((s) => {
                          const dbKey = `plugin:${s.pluginId}:${s.key}`;
                          const value = pluginSettingsState[dbKey] ?? '';
                          const id = `ps-${s.pluginId}-${s.key}`;
                          return s.type === 'boolean' ? (
                            <div key={s.key} className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-surface-1 border border-border">
                              <span className="text-[11px] font-semibold text-text-primary">{s.label}</span>
                              <Switch checked={value === 'true'} onChange={(on) => void saveSetting(s.pluginId, s.key, String(on))} label={s.label} />
                            </div>
                          ) : (
                            <div key={s.key} className="space-y-1">
                              <label htmlFor={id} className="block text-[11px] font-semibold text-text-secondary">
                                {s.label}
                              </label>
                              <input
                                id={id}
                                type={s.type === 'password' ? 'password' : s.type === 'number' ? 'number' : 'text'}
                                value={value}
                                onChange={(e) => void saveSetting(s.pluginId, s.key, e.target.value)}
                                className="w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary focus:outline-none focus:border-brand-500"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <PluginLog pluginId={manifest.id} />
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="build-plugins">
        <h4 id="build-plugins" className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
          Build your own
        </h4>
        <div className={`${settingsCard} !space-y-3`}>
          <p className="text-[11px] text-text-secondary leading-relaxed">
            A plugin is a folder with a <code className="font-mono">manifest.json</code> and some JavaScript. Make a working one to start
            from, or load a folder you are working on: FilePilot runs it straight from there and reloads it when you save.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void newPlugin()} disabled={loading} className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
              <FilePlus2 size={13} aria-hidden /> New plugin…
            </button>
            <button type="button" onClick={loadDevFolder} disabled={loading} className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
              <Code2 size={13} aria-hidden /> Load a plugin folder…
            </button>
          </div>
          {devPaths.length > 0 && <p className="text-[11px] text-text-muted">Developing: {devPaths.join(', ')}</p>}
          {devErrors.map(([k, message]) => (
            <p key={k} role="alert" className="text-[11px] text-text-primary bg-accent-red/10 border border-accent-red/25 rounded-lg px-2.5 py-1.5 break-words">
              {k.slice(4)}: {message}{' '}
              <button type="button" onClick={() => void usePluginStore.getState().removeDevPlugin(k.slice(4))} className="underline bg-transparent border-none p-0 cursor-pointer text-[11px] text-text-primary">
                Stop loading it
              </button>
            </p>
          ))}
        </div>
      </section>

      {review && <InstallReview manifest={review.manifest} onInstall={() => void install()} onCancel={() => setReview(null)} />}
    </div>
  );
}
