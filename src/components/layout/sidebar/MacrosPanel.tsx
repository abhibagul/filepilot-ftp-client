import { useState } from 'react';
import { FileCode, HelpCircle, Play, Copy, Trash2, Pencil, Search } from 'lucide-react';
import { useMacroStore } from '../../../stores/macroStore';
import { useFileSystemStore } from '../../../stores/fileSystemStore';
import { useModalStore } from '../../../stores/modalStore';
import { ContextMenu, type MenuItem } from './ContextMenu';

type Script = ReturnType<typeof useMacroStore.getState>['scripts'][number];

export function newMacro() {
  const id = `script-${Date.now()}`;
  useMacroStore.getState().saveScript({ id, name: 'New Script', code: `// Write macro here\nfp.log("Running...");` });
  useFileSystemStore.getState().addMacroEditorTab(id, 'New Script');
}

/** Automation macros: open, run, duplicate, delete. */
export function MacrosPanel() {
  const scripts = useMacroStore((s) => s.scripts);
  const confirm = useModalStore((s) => s.confirm);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [query, setQuery] = useState('');

  const open = (s: Script) => useFileSystemStore.getState().addMacroEditorTab(s.id, s.name);
  const run = (s: Script) => {
    open(s);
    setTimeout(() => window.dispatchEvent(new CustomEvent('run-macro', { detail: { scriptId: s.id } })), 100);
  };
  const duplicate = (s: Script) => {
    const id = `script-${Date.now()}`;
    const name = `${s.name} (Copy)`;
    useMacroStore.getState().saveScript({ id, name, code: s.code });
    useFileSystemStore.getState().addMacroEditorTab(id, name);
  };
  const remove = async (s: Script) => {
    if (!(await confirm('Delete Script', `Are you sure you want to delete "${s.name}"?`))) return;
    useMacroStore.getState().deleteScript(s.id);
    const fs = useFileSystemStore.getState();
    const tab = fs.tabs.find((t) => t.type === 'macro-editor' && t.macroScriptId === s.id);
    if (tab) fs.closeTab(tab.id);
  };

  const shown = scripts.filter((s) => s.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="space-y-0.5 text-left">
      <button
        type="button"
        onClick={() => useFileSystemStore.getState().addMacroDocsTab()}
        className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer"
      >
        <HelpCircle size={13} className="text-accent-cyan shrink-0" />
        <span className="font-semibold">API reference</span>
      </button>
      {scripts.length > 6 && (
        <div className="relative px-1 py-1">
          <Search size={11} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${scripts.length} macros`}
            aria-label="Search macros"
            className="w-full h-7 pl-6 pr-2 bg-surface-0 border border-border rounded-md text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
          />
        </div>
      )}
      {scripts.length === 0 && <p className="px-2 py-1 text-[11px] text-text-muted">No macros yet. Use + to write one.</p>}
      {shown.map((s) => (
        <div key={s.id} className="group flex items-center rounded-md hover:bg-surface-hover">
          <button
            type="button"
            onClick={() => open(s)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { kind: 'item', label: 'Run', icon: <Play size={12} />, onSelect: () => run(s) },
                  { kind: 'item', label: 'Edit', icon: <Pencil size={12} />, onSelect: () => open(s) },
                  { kind: 'item', label: 'Duplicate', icon: <Copy size={12} />, onSelect: () => duplicate(s) },
                  { kind: 'separator' },
                  { kind: 'item', label: 'Delete…', icon: <Trash2 size={12} />, danger: true, onSelect: () => remove(s) },
                ],
              });
            }}
            className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-xs text-text-secondary hover:text-text-primary border-none bg-transparent cursor-pointer text-left"
          >
            <FileCode size={13} className="text-brand-500 shrink-0" />
            <span className="truncate">{s.name}</span>
          </button>
          <button
            type="button"
            onClick={() => run(s)}
            aria-label={`Run ${s.name}`}
            title="Run"
            className="hidden group-hover:flex p-1 mr-1 rounded text-text-muted hover:text-brand-500 border-none bg-transparent cursor-pointer"
          >
            <Play size={12} />
          </button>
        </div>
      ))}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
