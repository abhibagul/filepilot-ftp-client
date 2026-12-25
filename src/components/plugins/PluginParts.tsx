// Parts of the plugin views (sidebar, details tab): a plugin's tile, its
// settings, and the icons plugin panels name. (Installing and updating:
// PluginInstallDialog.)
import { LayoutPanelLeft, Puzzle, type LucideIcon } from 'lucide-react';
import { PANEL_ICONS } from './panelIcons';
import { type PluginManifest } from '../../stores/pluginStore';

export { PANEL_ICON_NAMES } from './panelIcons';

export function PanelIcon({ name, size = 17, fallback = LayoutPanelLeft }: { name?: string; size?: number; fallback?: LucideIcon | (() => null) }) {
  const Icon = (name && PANEL_ICONS[name]) || fallback;
  return <Icon size={size} aria-hidden />;
}

/** The icon a plugin shows: its own, else its first panel's, else its first step's. */
export function pluginIconName(m?: Partial<PluginManifest> | null): string | undefined {
  if (!m) return undefined;
  const known = (n?: string) => (n && PANEL_ICONS[n] ? n : undefined);
  return known(m.icon) ?? known(m.panels?.[0]?.icon) ?? known(m.contributes?.steps?.[0]?.icon);
}

import { safeIcon } from '../../lib/pluginIcon';

export { safeIcon };

/** A plugin's icon: its own picture, or a named icon in the app's quiet green tint (grey when off). */
export function PluginTile({ icon, image, size = 32, muted = false }: { id?: string; icon?: string; image?: string | null; size?: number; muted?: boolean }) {
  const picture = safeIcon(image);
  if (picture) {
    return (
      <img
        src={picture}
        alt=""
        aria-hidden
        draggable={false}
        className={`shrink-0 rounded-lg object-contain ${muted ? 'grayscale opacity-60' : ''}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={`shrink-0 inline-flex items-center justify-center rounded-lg ${muted ? 'bg-surface-2 text-text-muted' : 'bg-brand-500/10 text-brand-400'}`}
      style={{ width: size, height: size }}
    >
      <PanelIcon name={icon} size={Math.round(size * 0.5)} fallback={Puzzle} />
    </span>
  );
}

// ── Settings ──────────────────────────────────────────────────────────────

export { PluginSettingsForm } from './PluginSettingsForm';
