/**
 * What a plugin adds, and what it may and can never do, as the bordered
 * lists FilePilot uses elsewhere (like Recent connections).
 */
import { useState } from 'react';
import {
  ChevronRight,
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

interface Feature {
  key: string;
  kind: keyof typeof KIND_ICON;
  icon?: string;
  title: string;
  description?: string;
  /** A short tag on the right, e.g. "Changes" or ".csv". */
  tag?: { text: string; tone: 'warn' | 'ok' | 'plain' };
  /** Shown when the row is opened. */
  more: string[];
  /** What groups rows (commands with the same places and files). */
  context?: string;
  action?: { label: string; run: () => void };
}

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
      tag: s.changes === false ? { text: 'Only looks', tone: 'ok' } : { text: 'Changes', tone: 'warn' },
      more: [
        ...(s.fields?.length ? [`Asks for: ${s.fields.map((f) => f.label + (f.required ? ' (required)' : '')).join(', ')}`] : []),
        s.changes === false ? 'Runs in test runs too.' : 'In a test run it only says what it would do.',
        ...(s.summary ? [`Reads in a workflow as “${s.summary}”.`] : []),
      ],
    });
  }
  for (const cmd of c.commands ?? []) {
    const where = (cmd.where?.length ? cmd.where : ['file-menu']).map((w) => PLACES[w] ?? w).join(', ');
    out.push({
      key: `command:${cmd.id}`,
      kind: 'command',
      title: cmd.title,
      context: `${where} · for ${cmd.files?.trim() || 'any file'}${cmd.folders ? ' and folders' : ''}`,
      more: [],
    });
  }
  for (const p of c.previews ?? []) {
    out.push({
      key: `preview:${p.id}`,
      kind: 'preview',
      title: p.title || 'Preview',
      tag: { text: p.extensions.map((x) => `.${x}`).join(' '), tone: 'plain' },
      description: 'Shown when you select one of these files.',
      more: [],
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
      description: 'A button in the activity bar; opens in the side panel.',
      more: [],
      action: live && onShowPanel ? { label: 'Show', run: () => onShowPanel(p.id) } : undefined,
    });
  }
  if (m.protocol) {
    out.push({
      key: 'protocol',
      kind: 'protocol',
      title: m.protocol.name || m.protocol.scheme,
      tag: { text: `${m.protocol.scheme}://`, tone: 'plain' },
      description: 'A new kind of connection, beside SFTP, FTP and the others.',
      more: [],
    });
  }
  return out;
}

/** How many things a plugin adds. */
export function featureCount(m: Partial<PluginManifest>, panels: RegisteredPanel[]): number {
  return features(m, panels).length;
}

export const listCls = 'm-0 p-0 list-none rounded-lg border border-border overflow-hidden divide-y divide-border';
const rowCls = 'flex items-start gap-2.5 px-3 py-2 bg-surface-1';

const GROUP_TITLE = { step: 'Workflow steps', command: 'Commands', preview: 'File previews', panel: 'Panels', protocol: 'Connection type' } as const;
const tagCls = { warn: 'text-amber-400 bg-amber-500/10', ok: 'text-accent-green bg-accent-green/10', plain: 'font-mono text-text-secondary bg-surface-2' };

function FeatureRow({ f, showContext }: { f: Feature; showContext: boolean }) {
  const [open, setOpen] = useState(false);
  const extra = [...(f.description ? [f.description] : []), ...(showContext && f.context ? [f.context] : []), ...f.more];
  const canOpen = extra.length > 0;
  return (
    <li className="bg-surface-1">
      <div
        role={canOpen ? 'button' : undefined}
        tabIndex={canOpen ? 0 : undefined}
        aria-expanded={canOpen ? open : undefined}
        onClick={() => canOpen && setOpen(!open)}
        onKeyDown={(e) => {
          if (canOpen && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(!open);
          }
        }}
        className={`flex items-center gap-2.5 px-3 h-9 ${canOpen ? 'cursor-pointer hover:bg-surface-hover' : ''}`}
      >
        <span className="text-text-muted shrink-0" aria-hidden>
          <PanelIcon name={f.icon} size={14} fallback={KIND_ICON[f.kind]} />
        </span>
        <span className="shrink-0 text-xs font-medium text-text-primary">{f.title}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-text-muted">{!open && (f.description ?? (showContext ? f.context : ''))}</span>
        {f.tag && <span className={`shrink-0 px-1.5 py-px rounded text-[10.5px] font-medium ${tagCls[f.tag.tone]}`}>{f.tag.text}</span>}
        {f.action && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              f.action!.run();
            }}
            className="shrink-0 h-6 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
          >
            {f.action.label}
          </button>
        )}
        {canOpen && <ChevronRight size={13} className={`shrink-0 text-text-muted transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />}
      </div>
      {open && (
        <div className="pl-[38px] pr-3 pb-2.5 -mt-0.5 space-y-1 text-[11.5px] leading-relaxed text-text-secondary">
          {extra.map((line) => (
            <p key={line} className="m-0">
              {line}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

/** What it adds, grouped by kind: one line each, opened for more. */
export function FeatureGroups({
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
  const kinds = (Object.keys(GROUP_TITLE) as Feature['kind'][]).filter((k) => list.some((f) => f.kind === k));
  return (
    <div className="space-y-3">
      {kinds.map((kind) => {
        const rows = list.filter((f) => f.kind === kind);
        // Commands offered in the same places for the same files say it once.
        const contexts = new Set(rows.map((r) => r.context).filter(Boolean));
        const shared = contexts.size === 1 && rows.every((r) => r.context) ? [...contexts][0] : undefined;
        return (
          <div key={kind} className="space-y-1.5">
            <div className="flex items-baseline gap-2 px-1">
              <span className="text-xs font-semibold text-text-primary">{GROUP_TITLE[kind]}</span>
              <span className="text-[11px] text-text-muted">{rows.length}</span>
              {shared && <span className="min-w-0 truncate text-[11px] text-text-muted">· {shared}</span>}
            </div>
            <ul className={listCls}>
              {rows.map((f) => (
                <FeatureRow key={f.key} f={f} showContext={!shared} />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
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
export function PermissionList({ permissions, bare = false }: { permissions: string[]; bare?: boolean }) {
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
        <ul className={bare ? 'm-0 p-0 list-none space-y-2' : listCls}>
          {perms.map((p) => {
            const Icon = PERMISSION_ICON[p];
            return (
              <li key={p} className={bare ? 'flex items-start gap-2.5' : rowCls}>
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
