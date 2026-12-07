import { useEffect, useRef } from 'react';
import { usePluginStore } from '../../stores/pluginStore';
import type { FileSystemTab } from '../../stores/fileSystemStore';

interface PluginPanelTabPaneProps {
  tab: FileSystemTab;
}

export function PluginPanelTabPane({ tab }: PluginPanelTabPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const panel = usePluginStore((s) =>
    s.registeredPanels.find(p => p.pluginId === tab.pluginId && p.id === tab.pluginPanelId)
  );

  useEffect(() => {
    if (panel && containerRef.current) {
      // Clear container first
      containerRef.current.innerHTML = '';
      try {
        panel.render(containerRef.current);
      } catch (err) {
        console.error(`[Plugin UI] Render failed for ${tab.pluginId}:${tab.pluginPanelId}`, err);
        containerRef.current.innerHTML = `
          <div style="padding: 24px; color: #ef4444; text-align: left;">
            <h3 style="font-size: 14px; font-weight: bold; margin-bottom: 8px;">Plugin Render Error</h3>
            <p style="font-size: 12px;">Failed to render custom panel: ${err}</p>
          </div>
        `;
      }
    }
  }, [panel, tab.pluginId, tab.pluginPanelId]);

  if (!panel) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-white text-slate-400 text-[11px] text-center">
        Plugin panel not found or plugin disabled.<br />ID: {tab.pluginId}:{tab.pluginPanelId}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-auto bg-white"
      style={{ height: '100%', width: '100%' }}
    />
  );
}
