/**
 * The Features and Permissions sections of a plugin's page: everything its
 * manifest says it adds, in detail, and what it may and can never do.
 */
import type { ReactNode } from 'react';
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
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { PluginManifest, RegisteredPanel } from '../../stores/pluginStore';
import { declaredPermissions, PERMISSION_TEXT, type Permission, type PluginStepField } from '../../lib/pluginContributions';
import { GROUP_COLORS } from '../workflows/fields';
import type { StepGroup } from '../../lib/workflows/catalog';
import { PanelIcon } from './PluginParts';

const GROUPS: StepGroup[] = ['Files', 'Find', 'Logic', 'Server', 'Messages', 'Advanced', 'Plugins'];
const PLACES: Record<string, string> = { 'file-menu': 'Right-click menu', palette: 'Command palette', toolbar: 'Toolbar' };

function fieldType(f: PluginStepField): string {
  switch (f.type) {
    case 'location':
      return f.pick === 'file' ? 'A file' : f.pick === 'folder' ? 'A folder' : 'A file or folder';
    case 'connection':
      return f.sshOnly ? 'An SFTP server' : 'A connection';
    case 'textarea':
      return 'Text (lines)';
    case 'select':
      return `One of: ${(f.options ?? []).map((o) => o.label).join(', ')}`;
    case 'toggle':
      return 'On or off';
    case 'secret':
      return 'A secret (kept in your keychain)';
    case 'number':
      return 'A number';
    default:
      return 'Text';
  }
}

function Kind({ icon: Icon, title, count, children }: { icon: LucideIcon; title: string; count: number; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h3 className="flex items-center gap-2 m-0 text-[12px] font-bold uppercase tracking-wider text-text-muted">
        <Icon size={13} aria-hidden /> {title}
        <span className="px-1.5 rounded-full bg-surface-2 text-[10px] font-semibold text-text-secondary normal-case tracking-normal">{count}</span>
      </h3>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

const card = 'rounded-xl border border-border bg-surface-1 p-4';
const chip = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border';

/** Everything the manifest adds, in detail. */
export function PluginFeatures({
  manifest,
  panels,
  onShowPanel,
}: {
  manifest: Partial<PluginManifest>;
  /** Panels registered now (installed and running). */
  panels: RegisteredPanel[];
  onShowPanel?: (panelId: string) => void;
}) {
  const c = manifest.contributes ?? {};
  const steps = c.steps ?? [];
  const commands = c.commands ?? [];
  const previews = c.previews ?? [];
  const panelList = manifest.panels?.length ? manifest.panels : panels.map((p) => ({ id: p.id, title: p.title, icon: p.icon }));
  const settings = manifest.settings ?? [];
  const nothing = !steps.length && !commands.length && !previews.length && !panelList.length && !manifest.protocol && !settings.length;

  if (nothing) return <p className="text-[13px] text-text-muted">This plugin’s manifest lists nothing it adds.</p>;

  return (
    <div className="space-y-7">
      {steps.length > 0 && (
        <Kind icon={Workflow} title="Workflow steps" count={steps.length}>
          {steps.map((s) => {
            const group = (GROUPS as string[]).includes(s.group ?? '') ? (s.group as StepGroup) : 'Plugins';
            const changes = s.changes !== false;
            return (
              <article key={s.id} className={card}>
                <div className="flex items-start gap-3">
                  <span className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center ${GROUP_COLORS[group]}`} aria-hidden>
                    <PanelIcon name={s.icon} size={17} fallback={Workflow} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="m-0 text-[13px] font-bold text-text-primary">{s.title}</h4>
                      <span className={`${chip} border-border text-text-muted`}>{group}</span>
                      {changes ? (
                        <span className={`${chip} border-amber-500/30 text-amber-500`} title="A test run only says what it would do">
                          <PencilLine size={10} /> Changes things
                        </span>
                      ) : (
                        <span className={`${chip} border-accent-green/30 text-accent-green`} title="It also runs in test runs">
                          <Eye size={10} /> Only looks
                        </span>
                      )}
                    </div>
                    {s.description && <p className="m-0 text-[12px] text-text-secondary">{s.description}</p>}
                    {s.summary && (
                      <p className="m-0 text-[11px] text-text-muted">
                        Reads in a workflow as <span className="font-mono text-text-secondary">“{s.summary}”</span>
                      </p>
                    )}
                    {(s.fields ?? []).length > 0 && (
                      <dl className="m-0 mt-2 grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1.5 text-[12px] border-t border-border pt-2.5">
                        {s.fields!.map((f) => (
                          <div key={f.key} className="contents">
                            <dt className="text-text-primary font-medium">
                              {f.label}
                              {f.required && <span className="text-accent-red"> *</span>}
                            </dt>
                            <dd className="m-0 text-text-secondary">
                              {fieldType(f)}
                              {f.help && <span className="block text-[11px] text-text-muted">{f.help}</span>}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </Kind>
      )}

      {commands.length > 0 && (
        <Kind icon={MousePointerClick} title="Commands" count={commands.length}>
          {commands.map((cmd) => (
            <article key={cmd.id} className={`${card} space-y-2`}>
              <h4 className="m-0 text-[13px] font-bold text-text-primary">{cmd.title}</h4>
              <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-text-muted">
                <span>In</span>
                {(cmd.where?.length ? cmd.where : ['file-menu']).map((w) => (
                  <span key={w} className={`${chip} border-border text-text-secondary`}>
                    {PLACES[w] ?? w}
                  </span>
                ))}
                <span className="ml-1">for</span>
                <span className="font-mono text-text-secondary">{cmd.files?.trim() || 'any file'}</span>
                {cmd.folders && <span>and folders</span>}
              </div>
            </article>
          ))}
        </Kind>
      )}

      {previews.length > 0 && (
        <Kind icon={Eye} title="File previews" count={previews.length}>
          {previews.map((p) => (
            <article key={p.id} className={`${card} flex items-center gap-2 flex-wrap`}>
              <h4 className="m-0 text-[13px] font-bold text-text-primary mr-1">{p.title || 'Preview'}</h4>
              {p.extensions.map((x) => (
                <span key={x} className={`${chip} border-border font-mono text-text-secondary`}>
                  .{x}
                </span>
              ))}
            </article>
          ))}
        </Kind>
      )}

      {panelList.length > 0 && (
        <Kind icon={LayoutPanelLeft} title="Panels" count={panelList.length}>
          {panelList.map((p) => {
            const live = panels.some((x) => x.id === p.id);
            return (
              <article key={p.id} className={`${card} flex items-center gap-3`}>
                <span className="w-9 h-9 rounded-lg flex items-center justify-center bg-brand-500/10 text-brand-500" aria-hidden>
                  <PanelIcon name={p.icon} size={17} />
                </span>
                <div className="flex-1 min-w-0">
                  <h4 className="m-0 text-[13px] font-bold text-text-primary">{p.title}</h4>
                  <p className="m-0 text-[11px] text-text-muted">A button in the activity bar; opens in the side panel</p>
                </div>
                {live && onShowPanel && (
                  <button
                    type="button"
                    onClick={() => onShowPanel(p.id)}
                    className="h-7 px-3 rounded-lg border border-border bg-surface-2 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
                  >
                    Show
                  </button>
                )}
              </article>
            );
          })}
        </Kind>
      )}

      {manifest.protocol && (
        <Kind icon={Plug} title="Connection type" count={1}>
          <article className={`${card} flex items-center gap-3`}>
            <span className="w-9 h-9 rounded-lg flex items-center justify-center bg-sky-500/12 text-sky-500" aria-hidden>
              <Plug size={17} />
            </span>
            <div>
              <h4 className="m-0 text-[13px] font-bold text-text-primary">{manifest.protocol.name || manifest.protocol.scheme}</h4>
              <p className="m-0 text-[11px] text-text-muted">
                New connections of type <span className="font-mono">{manifest.protocol.scheme}://</span>, beside SFTP, FTP and the others
              </p>
            </div>
          </article>
        </Kind>
      )}

      {settings.length > 0 && (
        <Kind icon={Settings2} title="Settings" count={settings.length}>
          <div className={`${card} !p-0 divide-y divide-border`}>
            {settings.map((st) => (
              <div key={st.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12px]">
                <span className="text-text-primary font-medium">{st.label || st.key}</span>
                <span className="text-text-muted">
                  {st.type === 'password' ? 'Secret' : st.type === 'boolean' ? 'On or off' : st.type === 'number' ? 'Number' : 'Text'}
                  {st.default !== undefined && st.default !== '' && st.type !== 'password' && (
                    <span className="ml-2 font-mono text-text-secondary">default {String(st.default)}</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </Kind>
      )}
    </div>
  );
}

const PERMISSION_LOOK: Record<Permission, { icon: LucideIcon; more: string }> = {
  network: {
    icon: Globe,
    more: 'Its web requests go through FilePilot and reach only internet addresses: never this computer or your local network.',
  },
  'files:read': { icon: FileText, more: 'Only the files you right-click, or the places you set in its workflow steps.' },
  'files:write': {
    icon: FileOutput,
    more: 'Only next to those files or in those folders. On a production server only when the workflow is allowed to change it, or you say yes.',
  },
  ssh: {
    icon: SquareTerminal,
    more: 'Only on the server it is given. FilePilot asks you once per server, and production servers need the workflow’s consent.',
  },
};

/** What the plugin may do, and what it never can. */
export function PluginPermissionsDetail({ permissions }: { permissions: string[] }) {
  const perms = declaredPermissions({ permissions });
  const never = [
    'See your saved connections or passwords',
    'Read or change files it was not given',
    'Reach this computer or your local network',
    'Run outside its own sandbox',
    ...(perms.includes('network') ? [] : ['Use the internet']),
    ...(perms.includes('ssh') ? [] : ['Run commands on your servers']),
  ];
  return (
    <div className="space-y-6">
      <section className="space-y-2.5">
        <h3 className="m-0 text-[12px] font-bold uppercase tracking-wider text-text-muted">It may</h3>
        {perms.length === 0 ? (
          <p className="text-[13px] text-text-secondary m-0">Nothing beyond what it adds: no internet, no files, no server commands.</p>
        ) : (
          perms.map((p) => {
            const { icon: Icon, more } = PERMISSION_LOOK[p];
            return (
              <article key={p} className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
                <span className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center bg-amber-500/15 text-amber-500" aria-hidden>
                  <Icon size={17} />
                </span>
                <div className="space-y-1">
                  <h4 className="m-0 text-[13px] font-bold text-text-primary">{PERMISSION_TEXT[p].title}</h4>
                  <p className="m-0 text-[12px] text-text-secondary">{PERMISSION_TEXT[p].detail}</p>
                  <p className="m-0 text-[11px] text-text-muted">{more}</p>
                </div>
              </article>
            );
          })
        )}
      </section>
      <section className="space-y-2.5">
        <h3 className="flex items-center gap-1.5 m-0 text-[12px] font-bold uppercase tracking-wider text-text-muted">
          <ShieldCheck size={13} className="text-accent-green" aria-hidden /> It can never
        </h3>
        <ul className="m-0 p-0 list-none grid sm:grid-cols-2 gap-2">
          {never.map((n) => (
            <li key={n} className="flex items-center gap-2 rounded-lg border border-border bg-surface-1 px-3 py-2 text-[12px] text-text-secondary">
              <Check size={13} className="text-accent-green shrink-0" aria-hidden /> {n}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
