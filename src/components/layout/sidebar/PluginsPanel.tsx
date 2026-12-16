import { Puzzle, LayoutPanelLeft, Settings2 } from 'lucide-react';
import { usePluginStore } from '../../../stores/pluginStore';
import { useFileSystemStore } from '../../../stores/fileSystemStore';

/** Panels added by plugins, and a way to the plugin settings. */
export function PluginsPanel({ onManage }: { onManage: () => void }) {
  const panels = usePluginStore((s) => s.registeredPanels);
  const plugins = usePluginStore((s) => s.plugins);
  const enabled = plugins.filter((p) => p.enabled).length;

  return (
    <div className="space-y-0.5 text-left">
      {panels.length === 0 ? (
        <div className="px-2 py-3 text-center space-y-2">
          <Puzzle size={20} className="mx-auto text-text-muted" />
          <p className="text-[11px] text-text-muted">
            {enabled ? 'Your plugins add no panels.' : 'No plugins installed yet. Plugins add connection types and panels.'}
          </p>
        </div>
      ) : (
        panels.map((p) => (
          <button
            key={`${p.pluginId}:${p.id}`}
            type="button"
            onClick={() => useFileSystemStore.getState().addPluginPanelTab(p.pluginId, p.id, p.title)}
            className="flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer text-left"
          >
            <LayoutPanelLeft size={13} className="text-amber-500 shrink-0" />
            <span className="truncate">{p.title}</span>
          </button>
        ))
      )}
      <button
        type="button"
        onClick={onManage}
        className="flex items-center gap-2 w-full mt-2 px-2 py-1.5 rounded-md text-[11px] font-semibold text-brand-500 hover:bg-surface-hover border-none bg-transparent cursor-pointer text-left"
      >
        <Settings2 size={12} /> {plugins.length ? `Manage ${plugins.length} plugin${plugins.length !== 1 ? 's' : ''}` : 'Browse plugins'}
      </button>
    </div>
  );
}
