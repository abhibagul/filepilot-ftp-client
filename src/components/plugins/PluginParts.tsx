// Parts of the plugin views (sidebar, details tab): what a plugin adds and
// may do, its settings and log, the review before installing from a folder,
// and the icons plugin panels name.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  Puzzle, ShieldCheck, Globe, FileText, FileOutput, SquareTerminal, ChevronDown, ChevronRight, LayoutPanelLeft,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, Folder,
  GitBranch, Image, KeyRound, Link, List, Lock, Mail, Map as MapIcon, MessageSquare, Monitor, Package, Rocket, Search,
  Server, Settings, Shield, Star, Table, Tag, Terminal, Timer, Upload, Users, Wrench, Zap,
  type LucideIcon,
} from 'lucide-react';
import { usePluginStore, type PluginManifest } from '../../stores/pluginStore';
import * as api from '../../lib/tauri-api';
import { contributionAbilities, declaredPermissions, PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';
import { Switch } from '../layout/settings/PreferencesCards';
import { STEP_ICONS } from '../workflows/fields';

const PERMISSION_ICON: Record<Permission, typeof Globe> = {
  network: Globe,
  'files:read': FileText,
  'files:write': FileOutput,
  ssh: SquareTerminal,
};

/** Icons plugins may name (manifest "icon", panels, steps). Others show a default icon. */
const PANEL_ICONS: Record<string, LucideIcon> = {
  ...STEP_ICONS,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, FileText,
  Folder, GitBranch, Globe, Image, KeyRound, LayoutPanelLeft, Link, List, Lock, Mail, Map: MapIcon, MessageSquare, Monitor,
  Package, Puzzle, Rocket, Search, Server, Settings, Shield, ShieldCheck, Star, Table, Tag, Terminal, Timer, Upload, Users,
  Wrench, Zap,
};
export const PANEL_ICON_NAMES = Object.keys(PANEL_ICONS);

export function PanelIcon({ name, size = 17, fallback = LayoutPanelLeft }: { name?: string; size?: number; fallback?: LucideIcon }) {
  const Icon = (name && PANEL_ICONS[name]) || fallback;
  return <Icon size={size} aria-hidden />;
}

/** The icon a plugin shows: its own, else its first panel's, else its first step's. */
export function pluginIconName(m?: Partial<PluginManifest> | null): string | undefined {
  if (!m) return undefined;
  const known = (n?: string) => (n && PANEL_ICONS[n] ? n : undefined);
  return known(m.icon) ?? known(m.panels?.[0]?.icon) ?? known(m.contributes?.steps?.[0]?.icon);
}

/** A steady colour per plugin, from its id. */
function hueOf(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/** A plugin's tile: its icon on its colour. */
export function PluginTile({ id, icon, size = 32, muted = false }: { id: string; icon?: string; size?: number; muted?: boolean }) {
  const hue = hueOf(id);
  return (
    <span
      aria-hidden
      className="shrink-0 inline-flex items-center justify-center rounded-[22%]"
      style={{
        width: size,
        height: size,
        background: muted ? 'var(--color-surface-2)' : `linear-gradient(135deg, hsl(${hue} 70% 50% / 0.28), hsl(${(hue + 40) % 360} 70% 45% / 0.14))`,
        color: muted ? 'var(--color-text-muted)' : `hsl(${hue} 75% 58%)`,
        boxShadow: muted ? undefined : `inset 0 0 0 1px hsl(${hue} 70% 55% / 0.25)`,
      }}
    >
      <PanelIcon name={icon} size={Math.round(size * 0.52)} fallback={Puzzle} />
    </span>
  );
}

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

// ── Install from a folder: review first ──────────────────────────────────

/** The plugin folder waiting for "Install" in the review dialog. */
export const useInstallReview = create<{ review: { manifest: PluginManifest; path: string } | null; set: (r: { manifest: PluginManifest; path: string } | null) => void }>(
  (set) => ({ review: null, set: (review) => set({ review }) }),
);

/** "Install this plugin?" with what it adds and may do. */
export function InstallReview({ manifest, onInstall, onCancel }: { manifest: PluginManifest; onInstall: () => void; onCancel: () => void }) {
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

/** The review dialog, wherever "Install from a folder…" was chosen. */
export function InstallReviewHost() {
  const review = useInstallReview((s) => s.review);
  if (!review) return null;
  const close = () => useInstallReview.getState().set(null);
  return (
    <InstallReview
      manifest={review.manifest}
      onCancel={close}
      onInstall={() => {
        close();
        void import('../../lib/pluginActions').then((m) => m.installReviewed(review));
      }}
    />
  );
}

// ── Settings and log ──────────────────────────────────────────────────────

/** The settings a plugin registered, saved as the user types. */
export function PluginSettingsForm({ pluginId }: { pluginId: string }) {
  const all = usePluginStore((s) => s.registeredSettings);
  const settings = all.filter((s) => s.pluginId === pluginId);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    let gone = false;
    (async () => {
      const map: Record<string, string> = {};
      for (const s of settings) {
        const v = await api.getSetting(`plugin:${pluginId}:${s.key}`).catch(() => null);
        map[s.key] = v !== null ? v : String(s.default ?? '');
      }
      if (!gone) setValues(map);
    })();
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, pluginId]);

  const save = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    api.saveSetting(`plugin:${pluginId}:${key}`, value).catch((err) => console.error('Failed to save plugin setting:', err));
  };

  if (settings.length === 0) return <p className="text-[12px] text-text-muted">This plugin has no settings.</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {settings.map((s) => {
        const value = values[s.key] ?? '';
        const id = `ps-${s.pluginId}-${s.key}`;
        return s.type === 'boolean' ? (
          <div key={s.key} className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-surface-1 border border-border">
            <span className="text-[12px] font-semibold text-text-primary">{s.label}</span>
            <Switch checked={value === 'true'} onChange={(on) => save(s.key, String(on))} label={s.label} />
          </div>
        ) : (
          <div key={s.key} className="space-y-1">
            <label htmlFor={id} className="block text-[12px] font-semibold text-text-secondary">
              {s.label}
            </label>
            <input
              id={id}
              type={s.type === 'password' ? 'password' : s.type === 'number' ? 'number' : 'text'}
              value={value}
              onChange={(e) => save(s.key, e.target.value)}
              className="w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary focus:outline-none focus:border-brand-500"
            />
          </div>
        );
      })}
    </div>
  );
}

export function PluginLog({ pluginId, startOpen = false }: { pluginId: string; startOpen?: boolean }) {
  const lines = usePluginStore((s) => s.logs[pluginId]) ?? [];
  const [open, setOpen] = useState(startOpen);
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


