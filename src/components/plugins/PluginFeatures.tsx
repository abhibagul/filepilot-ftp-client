/**
 * What a plugin adds, and what it may and can never do, as the bordered
 * lists FilePilot uses elsewhere (like Recent connections).
 */
import {
  FileOutput,
  FileText,
  Globe,
  LayoutPanelLeft,
  MousePointerClick,
  Plug,
  ScanEye,
  ShieldCheck,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { PluginManifest, RegisteredPanel } from '../../stores/pluginStore';
import { declaredPermissions, PERMISSION_TEXT, type Permission } from '../../lib/pluginContributions';
import { PanelIcon } from './PluginParts';

const PLACES: Record<string, string> = { 'file-menu': 'Right-click menu', palette: 'Command palette', toolbar: 'Toolbar' };

const KIND_ICON = { step: Workflow, command: MousePointerClick, preview: ScanEye, panel: LayoutPanelLeft, protocol: Plug } as const;
const KIND_LABEL = { step: 'Workflow step', command: 'Command', preview: 'Preview', panel: 'Panel', protocol: 'Connection type' } as const;

interface Feature {
  key: string;
  kind: keyof typeof KIND_ICON;
  icon?: string;
  title: string;
  /** One muted line: what it does, where, what it asks for. */
  detail: string;
  action?: { label: string; run: () => void };
}

function features(m: Partial<PluginManifest>, panels: RegisteredPanel[], onShowPanel?: (id: string) => void): Feature[] {
  const c = m.contributes ?? {};
  const out: Feature[] = [];
  for (const s of c.steps ?? []) {
    const parts = [
      s.changes === false ? 'Only looks (runs in test runs)' : 'Changes things',
      s.fields?.length ? `asks for ${s.fields.map((f) => f.label).join(', ')}` : '',
    ].filter(Boolean);
    out.push({ key: `step:${s.id}`, kind: 'step', icon: s.icon, title: s.title, detail: [s.description, parts.join(' · ')].filter(Boolean).join(' — ') });
  }
  for (const cmd of c.commands ?? []) {
    const where = (cmd.where?.length ? cmd.where : ['file-menu']).map((w) => PLACES[w] ?? w).join(', ');
    out.push({
      key: `command:${cmd.id}`,
      kind: 'command',
      title: cmd.title,
      detail: `${where} · for ${cmd.files?.trim() || 'any file'}${cmd.folders ? ' and folders' : ''}`,
    });
  }
  for (const p of c.previews ?? []) {
    out.push({ key: `preview:${p.id}`, kind: 'preview', title: p.title || 'Preview', detail: `When you select ${p.extensions.map((x) => `.${x}`).join(', ')} files` });
  }
  const panelList = m.panels?.length ? m.panels : panels.map((p) => ({ id: p.id, title: p.title, icon: p.icon }));
  for (const p of panelList) {
    const live = panels.some((x) => x.id === p.id);
    out.push({
      key: `panel:${p.id}`,
      kind: 'panel',
      icon: p.icon,
      title: p.title,
      detail: 'A button in the activity bar; opens in the side panel',
      action: live && onShowPanel ? { label: 'Show', run: () => onShowPanel(p.id) } : undefined,
    });
  }
  if (m.protocol) {
    out.push({ key: 'protocol', kind: 'protocol', title: m.protocol.name || m.protocol.scheme, detail: `New connections of type ${m.protocol.scheme}://` });
  }
  return out;
}

/** How many things a plugin adds. */
export function featureCount(m: Partial<PluginManifest>, panels: RegisteredPanel[]): number {
  return features(m, panels).length;
}

export const listCls = 'm-0 p-0 list-none rounded-lg border border-border overflow-hidden divide-y divide-border';
const rowCls = 'flex items-start gap-2.5 px-3 py-2 bg-surface-1';

/** What it adds, one row each. */
export function FeatureList({
  manifest,
  panels,
  onShowPanel,
}: {
  manifest: Partial<PluginManifest>;
  panels: RegisteredPanel[];
  onShowPanel?: (panelId: string) => void;
}) {
  const list = features(manifest, panels, onShowPanel);
  if (list.length === 0) return <p className="m-0 text-xs text-text-muted">Its manifest lists nothing it adds.</p>;
  return (
    <ul className={listCls}>
      {list.map((f) => (
        <li key={f.key} className={rowCls}>
          <span className="mt-0.5 text-text-muted shrink-0">
            <PanelIcon name={f.icon} size={14} fallback={KIND_ICON[f.kind]} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-medium text-text-primary">{f.title}</span>
              <span className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">{KIND_LABEL[f.kind]}</span>
            </div>
            <p className="m-0 text-[11px] leading-snug text-text-muted">{f.detail}</p>
          </div>
          {f.action && (
            <button
              type="button"
              onClick={f.action.run}
              className="shrink-0 h-6 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
            >
              {f.action.label}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const PERMISSION_ICON: Record<Permission, LucideIcon> = { network: Globe, 'files:read': FileText, 'files:write': FileOutput, ssh: SquareTerminal };
const PERMISSION_MORE: Record<Permission, string> = {
  network: 'Internet addresses only, never this computer or your local network.',
  'files:read': 'Only the files you run it on, or that a workflow step gives it.',
  'files:write': 'Only next to those files. Production servers need your consent.',
  ssh: 'Only on the server it is given; FilePilot asks you once per server.',
};

/** What it may do, then what it never can. */
export function PermissionList({ permissions }: { permissions: string[] }) {
  const perms = declaredPermissions({ permissions });
  const never = [
    'see your passwords or saved connections',
    'touch files it was not given',
    'reach your local network',
    ...(perms.includes('network') ? [] : ['use the internet']),
    ...(perms.includes('ssh') ? [] : ['run commands on your servers']),
  ];
  return (
    <div className="space-y-2">
      {perms.length > 0 && (
        <ul className={listCls}>
          {perms.map((p) => {
            const Icon = PERMISSION_ICON[p];
            return (
              <li key={p} className={rowCls}>
                <Icon size={14} className="mt-0.5 text-amber-400 shrink-0" aria-hidden />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-text-primary">{PERMISSION_TEXT[p].title}</div>
                  <p className="m-0 text-[11px] leading-snug text-text-muted">{PERMISSION_MORE[p]}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="m-0 flex items-start gap-1.5 text-[11px] leading-snug text-text-muted">
        <ShieldCheck size={13} className="text-accent-green shrink-0" aria-hidden />
        <span>
          {perms.length === 0 ? 'It needs no extra permission. ' : ''}It runs in its own sandbox and can never {never.join(', ')}.
        </span>
      </p>
    </div>
  );
}
