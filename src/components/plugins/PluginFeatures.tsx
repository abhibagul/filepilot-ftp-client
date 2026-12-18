/**
 * What a plugin adds, as small cards, and what it may and can never do: the
 * "What it adds" and "Permissions" cards of a plugin's page.
 */
import {
  Check,
  Eye,
  FileOutput,
  FileText,
  Globe,
  LayoutPanelLeft,
  MousePointerClick,
  PencilLine,
  Plug,
  ScanEye,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { PluginManifest, RegisteredPanel } from '../../stores/pluginStore';
import { declaredPermissions, PERMISSION_TEXT, type Permission, type PluginStepField } from '../../lib/pluginContributions';
import { PanelIcon } from './PluginParts';

const PLACES: Record<string, string> = { 'file-menu': 'Right-click', palette: 'Command palette', toolbar: 'Toolbar' };

/** Each kind of thing a plugin adds, with its colour. */
const KINDS = {
  step: { label: 'Workflow step', icon: Workflow, hue: 'text-sky-400 bg-sky-500/12' },
  command: { label: 'Command', icon: MousePointerClick, hue: 'text-violet-400 bg-violet-500/12' },
  preview: { label: 'File preview', icon: ScanEye, hue: 'text-amber-400 bg-amber-500/12' },
  panel: { label: 'Panel', icon: LayoutPanelLeft, hue: 'text-emerald-400 bg-emerald-500/12' },
  protocol: { label: 'Connection type', icon: Plug, hue: 'text-blue-400 bg-blue-500/12' },
} as const;

type Kind = keyof typeof KINDS;

interface Feature {
  key: string;
  kind: Kind;
  icon?: string;
  title: string;
  description?: string;
  tags: { text: string; tone?: 'warn' | 'ok' | 'mono' }[];
  /** "Asks for: File, Size, Format". */
  asks?: string;
  action?: { label: string; run: () => void };
}

const fieldName = (f: PluginStepField) => f.label + (f.required ? '*' : '');

function features(m: Partial<PluginManifest>, panels: RegisteredPanel[], onShowPanel?: (id: string) => void): Feature[] {
  const c = m.contributes ?? {};
  const out: Feature[] = [];
  for (const s of c.steps ?? []) {
    out.push({
      key: `step:${s.id}`,
      kind: 'step',
      icon: s.icon,
      title: s.title,
      description: s.description,
      tags: [
        s.changes === false ? { text: 'Only looks', tone: 'ok' } : { text: 'Changes things', tone: 'warn' },
        ...(s.group && s.group !== 'Plugins' ? [{ text: s.group }] : []),
      ],
      asks: s.fields?.length ? s.fields.map(fieldName).join(', ') : undefined,
    });
  }
  for (const cmd of c.commands ?? []) {
    out.push({
      key: `command:${cmd.id}`,
      kind: 'command',
      title: cmd.title,
      tags: [
        ...(cmd.where?.length ? cmd.where : ['file-menu']).map((w) => ({ text: PLACES[w] ?? w })),
        { text: cmd.files?.trim() || 'any file', tone: 'mono' as const },
        ...(cmd.folders ? [{ text: 'folders too' }] : []),
      ],
    });
  }
  for (const p of c.previews ?? []) {
    out.push({
      key: `preview:${p.id}`,
      kind: 'preview',
      title: p.title || 'Preview',
      description: 'Shown when you select one of these files.',
      tags: p.extensions.map((x) => ({ text: `.${x}`, tone: 'mono' as const })),
    });
  }
  const panelList = m.panels?.length ? m.panels : panels.map((p) => ({ id: p.id, title: p.title, icon: p.icon }));
  for (const p of panelList) {
    const live = panels.some((x) => x.id === p.id);
    out.push({
      key: `panel:${p.id}`,
      kind: 'panel',
      icon: p.icon,
      title: p.title,
      description: 'Its own button in the activity bar; opens in the side panel.',
      tags: [],
      action: live && onShowPanel ? { label: 'Show', run: () => onShowPanel(p.id) } : undefined,
    });
  }
  if (m.protocol) {
    out.push({
      key: 'protocol',
      kind: 'protocol',
      title: m.protocol.name || m.protocol.scheme,
      description: 'A new kind of connection, beside SFTP, FTP and the others.',
      tags: [{ text: `${m.protocol.scheme}://`, tone: 'mono' }],
    });
  }
  return out;
}

const tagCls = {
  warn: 'text-amber-400 bg-amber-500/10',
  ok: 'text-accent-green bg-accent-green/10',
  mono: 'font-mono text-text-secondary bg-surface-2',
  plain: 'text-text-secondary bg-surface-2',
};

/** What it adds, as a grid of small cards. */
export function FeatureGrid({
  manifest,
  panels,
  onShowPanel,
}: {
  manifest: Partial<PluginManifest>;
  panels: RegisteredPanel[];
  onShowPanel?: (panelId: string) => void;
}) {
  const list = features(manifest, panels, onShowPanel);
  if (list.length === 0) return <p className="m-0 text-[12px] text-text-muted">Its manifest lists nothing it adds.</p>;
  return (
    <div className="@container">
      <ul className="m-0 p-0 list-none grid gap-2.5 @lg:grid-cols-2">
        {list.map((f) => {
          const kind = KINDS[f.kind];
          return (
            <li key={f.key} className="flex gap-3 rounded-xl border border-border bg-surface-0/50 p-3 hover:border-border-hover transition-colors">
              <span className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center ${kind.hue}`} aria-hidden>
                <PanelIcon name={f.icon} size={17} fallback={kind.icon} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted">{kind.label}</div>
                    <div className="text-[13px] font-semibold text-text-primary leading-snug">{f.title}</div>
                  </div>
                  {f.action && (
                    <button
                      type="button"
                      onClick={f.action.run}
                      className="shrink-0 h-6 px-2.5 rounded-md border border-border bg-surface-2 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
                    >
                      {f.action.label}
                    </button>
                  )}
                </div>
                {f.description && <p className="m-0 text-[12px] leading-snug text-text-secondary">{f.description}</p>}
                {f.asks && (
                  <p className="m-0 text-[11px] text-text-muted">
                    Asks for <span className="text-text-secondary">{f.asks}</span>
                  </p>
                )}
                {f.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {f.tags.map((t) => (
                      <span key={t.text} className={`inline-flex items-center gap-1 px-1.5 py-px rounded text-[10.5px] font-medium ${tagCls[t.tone ?? 'plain']}`}>
                        {t.tone === 'warn' && <PencilLine size={9} />}
                        {t.tone === 'ok' && <Eye size={9} />}
                        {t.text}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** How many things a plugin adds (for the card's title). */
export function featureCount(m: Partial<PluginManifest>, panels: RegisteredPanel[]): number {
  return features(m, panels).length;
}

const PERMISSION_LOOK: Record<Permission, { icon: LucideIcon; more: string }> = {
  network: { icon: Globe, more: 'Internet addresses only, never this computer or your local network.' },
  'files:read': { icon: FileText, more: 'Only the files you run it on, or that a step gives it.' },
  'files:write': { icon: FileOutput, more: 'Only next to those files. Production servers need your consent.' },
  ssh: { icon: SquareTerminal, more: 'Only on the server it is given; FilePilot asks once per server.' },
};

/** What the plugin may do, and what it can never do. */
export function PermissionList({ permissions }: { permissions: string[] }) {
  const perms = declaredPermissions({ permissions });
  const never = [
    'See your passwords',
    'Open your saved connections',
    'Touch files it was not given',
    'Reach your local network',
    ...(perms.includes('network') ? [] : ['Use the internet']),
    ...(perms.includes('ssh') ? [] : ['Run server commands']),
  ];
  return (
    <div className="space-y-3">
      {perms.length === 0 ? (
        <p className="m-0 flex items-center gap-2 rounded-lg bg-accent-green/8 px-3 py-2 text-[12px] text-text-secondary">
          <Check size={14} className="text-accent-green shrink-0" /> Needs no extra permission.
        </p>
      ) : (
        <ul className="m-0 p-0 list-none space-y-2">
          {perms.map((p) => {
            const { icon: Icon, more } = PERMISSION_LOOK[p];
            return (
              <li key={p} className="flex gap-2.5">
                <span className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center bg-amber-500/12 text-amber-400" aria-hidden>
                  <Icon size={14} />
                </span>
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-text-primary leading-snug">{PERMISSION_TEXT[p].title}</div>
                  <div className="text-[11.5px] leading-snug text-text-muted">{more}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="pt-2.5 border-t border-border">
        <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted pb-1.5">It can never</div>
        <ul className="m-0 p-0 list-none flex flex-wrap gap-1.5">
          {never.map((n) => (
            <li key={n} className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary">
              <Check size={10} className="text-accent-green" aria-hidden /> {n}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
