/**
 * Plugin commands where files are: grouped by plugin, each with the plugin's
 * own icon (right-click menu, toolbar, preview sidebar).
 */
import { Puzzle } from 'lucide-react';
import { usePluginStore, type RegisteredCommand } from '../../stores/pluginStore';
import { usePluginCatalogStore } from '../../stores/pluginCatalogStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { commandApplies, commandPlaces } from '../../lib/pluginContributions';
import { placeOf, runCommandOnFiles, type PaneSide } from '../../lib/pluginCommands';
import type { CommandFile } from '../../lib/pluginBridge';
import { PANEL_ICON_NAMES, PanelIcon, pluginIconName, safeIcon } from './PluginParts';

/** A plugin's own picture at menu size (its manifest icon, else a puzzle piece). */
export function PluginMenuIcon({ pluginId, size = 14 }: { pluginId: string; size?: number }) {
  const plugin = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId));
  const picture = safeIcon(plugin?.icon);
  if (picture) {
    return <img src={picture} alt="" aria-hidden draggable={false} className="shrink-0 rounded-[3px] object-contain" style={{ width: size, height: size }} />;
  }
  return <PanelIcon name={pluginIconName(plugin?.manifest)} size={size - 2} fallback={Puzzle} />;
}

/**
 * A plugin's picture on its tabs and their hover cards: its own icon
 * (installed, else from the catalogue), else `fallback`. `pictureSize`: a
 * picture may be drawn larger than the line icon it replaces.
 */
export function TabPluginIcon({ pluginId, size = 13, pictureSize = size + 1, fallback: Fallback = Puzzle }: { pluginId?: string; size?: number; pictureSize?: number; fallback?: React.ComponentType<{ size?: number; className?: string }> }) {
  const installed = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId)?.icon);
  const listed = usePluginCatalogStore((s) => s.catalog?.find((c) => c.id === pluginId)?.icon);
  const picture = safeIcon(installed) ?? safeIcon(listed);
  if (picture) {
    return <img src={picture} alt="" aria-hidden draggable={false} className="shrink-0 rounded-[3px] object-contain" style={{ width: pictureSize, height: pictureSize }} />;
  }
  return <Fallback size={size} className="shrink-0" />;
}

/** A command's own icon (manifest "icon"), else its plugin's. */
export function CommandIcon({ cmd, size = 12 }: { cmd: RegisteredCommand; size?: number }) {
  if (cmd.icon && PANEL_ICON_NAMES.includes(cmd.icon)) return <PanelIcon name={cmd.icon} size={size} />;
  return <PluginMenuIcon pluginId={cmd.pluginId} size={size + 2} />;
}

export interface PluginGroup {
  pluginId: string;
  pluginName: string;
  commands: RegisteredCommand[];
}

/** Commands by plugin; each plugin's in the order its manifest lists them (its main one first). */
export function groupByPlugin(commands: RegisteredCommand[]): PluginGroup[] {
  const groups: PluginGroup[] = [];
  for (const c of commands) {
    const g = groups.find((x) => x.pluginId === c.pluginId);
    if (g) g.commands.push(c);
    else groups.push({ pluginId: c.pluginId, pluginName: c.pluginName, commands: [c] });
  }
  const plugins = usePluginStore.getState().plugins;
  for (const g of groups) {
    const listed = (plugins.find((p) => p.manifest.id === g.pluginId)?.manifest.contributes?.commands ?? []).map((c) => c.id);
    const at = (id: string) => (listed.includes(id) ? listed.indexOf(id) : listed.length);
    g.commands.sort((a, b) => at(a.id) - at(b.id));
  }
  return groups;
}

/** The commands offered where files are (right-click menu or toolbar) that fit these files. */
export function commandsFor(all: RegisteredCommand[], files: { name: string; isDir: boolean }[], place?: string | null): RegisteredCommand[] {
  return all.filter((c) => (commandPlaces(c).includes('file-menu') || commandPlaces(c).includes('toolbar')) && commandApplies(c, files, place));
}

/** Buttons for what plugins can do with these files (the preview sidebar). */
export function PluginActionButtons({ files, connectionId, pane }: { files: CommandFile[]; connectionId: string | null; pane?: PaneSide }) {
  const all = usePluginStore((s) => s.registeredCommands);
  const groups = groupByPlugin(commandsFor(all, files, placeOf(connectionId)));
  if (!groups.length) return null;
  return (
    <section aria-label="Plugin actions" className="space-y-2">
      {groups.map((g) => (
        <div key={g.pluginId} className="space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-muted">
            <PluginMenuIcon pluginId={g.pluginId} size={13} />
            <span className="truncate">{g.pluginName}</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {g.commands.map((c) => (
              <button
                key={c.id}
                type="button"
                title={`${c.title} (${g.pluginName})`}
                onClick={() => void runCommandOnFiles(c.pluginId, c.id, c.title, files, connectionId, pane ?? useFileSystemStore.getState().activePane)}
                className="inline-flex items-center gap-1.5 h-7 px-2 rounded-[7px] border border-border bg-surface-1 hover:bg-surface-hover hover:border-border-hover text-[11.5px] font-semibold text-text-secondary hover:text-text-primary cursor-pointer max-w-full"
              >
                <span className="shrink-0 inline-flex text-text-muted">
                  <CommandIcon cmd={c} size={12} />
                </span>
                <span className="truncate">{c.title.replace(/…$/, '')}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
