// Parts of the plugin views (sidebar, details tab): what a plugin adds and
// may do, its settings and log, the review before installing from a folder,
// and the icons plugin panels name.
import { create } from 'zustand';
import {
  Puzzle, ShieldCheck, Globe, FileText, FileOutput, SquareTerminal, LayoutPanelLeft,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, Folder,
  GitBranch, Image, KeyRound, Link, List, Lock, Mail, Map as MapIcon, MessageSquare, Monitor, Package, Rocket, Search,
  Server, Settings, Shield, Star, Table, Tag, Terminal, Timer, Upload, Users, Wrench, Zap,
  CircleCheck, CircleX, CircleAlert, TriangleAlert, Info, RefreshCw, Play, Pause, Download, ExternalLink, Clock,
  HardDrive, Plus, Minus, X, Check, ChevronRight, ChevronLeft, Eye, EyeOff, Pencil, Sparkles, Gauge, Flame, Images, Scissors,
  Inbox, Hash, CloudOff, Plug, Unplug, Megaphone, Palette, Layers, ListChecks, Settings2, ShieldAlert, Key,
  LogIn, LogOut, Undo2, Save, Filter, ArrowRight, ArrowUpRight, Mailbox, Webhook, Wifi, WifiOff, Power, Ban, Scaling, Ruler, Shrink, FileImage,
  AppWindow, GitCompareArrows, FileDiff, FolderOpen, Columns2, FolderGit2, ScreenShare, Waypoints, Globe2, Fingerprint, EyeOff as Hidden,
  GitCommitHorizontal, GitPullRequest, GitMerge, GitFork, History, CloudUpload,
  Container, Square, PowerOff, PanelRight, Replace,
  type LucideIcon,
} from 'lucide-react';
import { type PluginManifest } from '../../stores/pluginStore';
import { contributionAbilities, declaredPermissions, PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';
import { STEP_ICONS } from '../workflows/fields';

const PERMISSION_ICON: Record<Permission, typeof Globe> = {
  network: Globe,
  'files:read': FileText,
  'files:write': FileOutput,
  ssh: SquareTerminal,
  uploads: Upload,
  programs: AppWindow,
  proxy: Waypoints,
  git: GitBranch,
  database: Database,
};

/** Icons plugins may name (manifest "icon", panels, steps). Others show a default icon. */
const PANEL_ICONS: Record<string, LucideIcon> = {
  ...STEP_ICONS,
  Activity, Archive, BarChart3, Bell, Bookmark, Bot, Box, Bug, Calendar, Cloud, Code2, Cpu, Database, FileCode, FileText,
  Folder, GitBranch, Globe, Image, KeyRound, LayoutPanelLeft, Link, List, Lock, Mail, Map: MapIcon, MessageSquare, Monitor,
  Package, Puzzle, Rocket, Search, Server, Settings, Shield, ShieldCheck, Star, Table, Tag, Terminal, Timer, Upload, Users,
  Wrench, Zap,
  // For panels: states and actions.
  CircleCheck, CircleX, CircleAlert, TriangleAlert, Info, RefreshCw, Play, Pause, Download, ExternalLink, Clock,
  HardDrive, Plus, Minus, X, Check, ChevronRight, ChevronLeft, Eye, EyeOff, Pencil, Sparkles, Gauge, Flame, Images, Scissors,
  Inbox, Hash, CloudOff, Plug, Unplug, Megaphone, Palette, Layers, ListChecks, Settings2, ShieldAlert, Key,
  LogIn, LogOut, Undo2, Save, Filter, ArrowRight, ArrowUpRight, Mailbox, Webhook, Wifi, WifiOff, Power, Ban, Scaling, Ruler, Shrink, FileImage,
  // For commands that open programs.
  AppWindow, GitCompareArrows, FileDiff, FolderOpen, Columns2, FolderGit2, ScreenShare, SquareTerminal,
  // For routes (Tor).
  Waypoints, Globe2, Fingerprint, Hidden,
  // For Git.
  GitCommitHorizontal, GitPullRequest, GitMerge, GitFork, History, CloudUpload,
  // For databases and containers.
  Container, Square, PowerOff, PanelRight, Replace, FileOutput,
};
export const PANEL_ICON_NAMES = Object.keys(PANEL_ICONS);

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

// ── Settings ──────────────────────────────────────────────────────────────

export { PluginSettingsForm } from './PluginSettingsForm';
