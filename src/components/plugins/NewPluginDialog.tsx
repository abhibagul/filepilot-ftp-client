/**
 * New plugin…: a working plugin of the kind chosen (a panel app, workflow steps, a service over the network,
 * a connection type, a file preview or blank), made in a folder and loaded at once, reloaded as you save.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { FilePlus2, FolderOpen, Puzzle, X } from 'lucide-react';
import { TEMPLATES, slugify, starterFiles, templatePermissions, type TemplateId } from '../../lib/pluginStarter';
import { PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';
import { PanelIcon } from './PluginParts';
import { usePluginStore } from '../../stores/pluginStore';
import { useToastStore } from '../../stores/toastStore';
import * as api from '../../lib/tauri-api';

const useNewPlugin = create<{ open: boolean; template: TemplateId }>(() => ({ open: false, template: 'panel' }));

/** Opens New plugin…, with a kind chosen. */
export const openNewPlugin = (template: TemplateId = 'panel') => useNewPlugin.setState({ open: true, template });

const ID_RE = /^[A-Za-z0-9._-]{3,128}$/;

export function NewPluginDialog() {
  const { open, template: first } = useNewPlugin();
  const [template, setTemplate] = useState<TemplateId>(first);
  const [name, setName] = useState('My plugin');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [parent, setParent] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!open) return;
    setTemplate(first);
    setProblem('');
  }, [open, first]);
  useEffect(() => {
    if (!idTouched) setId(`local.${slugify(name)}`);
  }, [name, idTouched]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);

  if (!open) return null;
  const close = () => useNewPlugin.setState({ open: false });
  const perms = templatePermissions(template) as Permission[];
  const sep = parent.includes('\\') ? '\\' : '/';
  const folder = parent ? `${parent.replace(/[/\\]+$/, '')}${sep}${slugify(name)}` : '';
  const files = Object.keys(starterFiles(name || 'My plugin', template, id));

  const browse = async () => {
    const p = await invoke<string | null>('pick_plugin_folder').catch(() => null);
    if (p) setParent(p);
  };

  const create_ = async () => {
    setProblem('');
    if (!name.trim()) return setProblem('Give your plugin a name');
    if (!ID_RE.test(id)) return setProblem('The id is 3 to 128 letters, digits, . _ - (e.g. com.yourname.tool)');
    if (!parent) return setProblem('Choose the folder to make it in');
    setBusy(true);
    try {
      // Never over a plugin already there: its files would be replaced.
      if (await api.getFileMetadata('local', folder).then(() => true, () => false)) {
        setProblem(`There is already a folder “${slugify(name)}” there: choose another folder or name`);
        return;
      }
      await api.createDirectory('local', folder, true);
      for (const [file, content] of Object.entries(starterFiles(name.trim(), template, id))) await api.writeFileContent('local', `${folder}${sep}${file}`, content);
      await usePluginStore.getState().addDevPlugin(folder);
      useToastStore.getState().addToast(`Made ${name.trim()} in ${folder}. Open index.js in your editor: FilePilot reloads it when you save.`, 'success', 8000);
      close();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const label = 'text-[11.5px] font-semibold text-text-secondary';
  const input = 'w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
  return (
    <div className="fixed inset-0 z-[9997] flex items-center justify-center p-4 bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-modal="true" aria-labelledby="new-plugin-title" className="w-[min(700px,100%)] max-h-full flex flex-col rounded-2xl border border-border-hover bg-surface-3 shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-border">
          <Puzzle size={18} className="text-brand-500" />
          <h2 id="new-plugin-title" className="m-0 flex-1 text-[15px] font-bold text-text-primary">
            New plugin
          </h2>
          <button type="button" onClick={close} aria-label="Close" className="p-1.5 rounded-lg border-none bg-transparent hover:bg-surface-hover text-text-muted cursor-pointer">
            <X size={15} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <div className="space-y-2">
            <span className={label}>Start from</span>
            <div role="radiogroup" aria-label="Start from" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={template === t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`flex gap-2.5 p-3 rounded-xl border-[1.5px] text-left cursor-pointer ${template === t.id ? 'border-brand-500 bg-brand-500/10' : 'border-border bg-surface-1 hover:border-border-hover'}`}
                >
                  <span className={`w-8 h-8 shrink-0 rounded-lg flex items-center justify-center ${template === t.id ? 'bg-brand-500/20 text-brand-500' : 'bg-surface-2 text-text-secondary'}`}>
                    <PanelIcon name={t.icon} size={16} />
                  </span>
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <b className="text-[12.5px] text-text-primary">{t.title}</b>
                    <span className="text-[11px] text-text-secondary leading-snug">{t.text}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className={label}>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} className={input} autoFocus />
            </label>
            <label className="flex flex-col gap-1">
              <span className={label}>Id</span>
              <input
                value={id}
                onChange={(e) => {
                  setIdTouched(true);
                  setId(e.target.value);
                }}
                className={`${input} font-mono`}
                aria-invalid={!ID_RE.test(id)}
              />
              <span className="text-[11px] text-text-muted">Letters, digits, . _ - · com.yourname.tool before publishing</span>
            </label>
          </div>
          <div className="space-y-1.5">
            <span className={label}>It may</span>
            <div className="flex flex-wrap gap-1.5">
              {perms.length ? (
                perms.map((p) => (
                  <span key={p} className="inline-flex items-center h-6 px-2.5 rounded-full border border-brand-500/60 text-[11.5px] text-text-primary">
                    {PERMISSION_TEXT[p]?.title ?? p}
                  </span>
                ))
              ) : (
                <span className="text-xs text-text-secondary">Nothing beyond what every plugin may: it asks for no permissions.</span>
              )}
            </div>
            <span className="block text-[11px] text-text-muted">Change them in manifest.json as it grows; each one is explained to people before they install.</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
            <div className="flex flex-col gap-1">
              <span className={label}>Folder</span>
              <div className="flex gap-1.5">
                <input value={parent} readOnly placeholder="Where to make it" className={`${input} font-mono`} aria-label="Folder" />
                <button type="button" onClick={() => void browse()} className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer shrink-0">
                  <FolderOpen size={13} /> Browse…
                </button>
              </div>
              {folder && <span className="text-[11px] text-text-muted font-mono break-all">{folder}</span>}
            </div>
            <div className="flex flex-col gap-1">
              <span className={label}>What it makes</span>
              <pre className="m-0 px-3 py-2 rounded-lg border border-border bg-surface-1 font-mono text-[11px] leading-relaxed text-text-primary">{[`${slugify(name)}/`, ...files.map((f) => `  ${f}`)].join('\n')}</pre>
            </div>
          </div>
          {problem && (
            <p role="alert" className="m-0 px-3 py-2 rounded-lg border border-accent-red/35 bg-accent-red/10 text-xs text-text-primary">
              {problem}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-border">
          <button type="button" onClick={close} className="h-8 px-3.5 rounded-lg border-none bg-transparent hover:bg-surface-hover text-xs font-semibold text-text-secondary cursor-pointer">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void create_()} className="h-8 px-4 inline-flex items-center gap-1.5 rounded-lg border-none bg-brand-500 hover:bg-brand-400 text-xs font-semibold text-white cursor-pointer disabled:opacity-50">
            <FilePlus2 size={13} /> Create and load
          </button>
        </div>
      </div>
    </div>
  );
}
