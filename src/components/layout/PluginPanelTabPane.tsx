import type { FileSystemTab } from '../../stores/fileSystemStore';
import { PluginPanelView } from '../plugins/PluginPanelView';

/** A plugin panel opened in a tab (from the sidebar's "Open in a tab"). */
export function PluginPanelTabPane({ tab }: { tab: FileSystemTab }) {
  return <PluginPanelView pluginId={tab.pluginId || ''} panelId={tab.pluginPanelId || ''} place={tab.pluginPanelContext ?? undefined} />;
}
