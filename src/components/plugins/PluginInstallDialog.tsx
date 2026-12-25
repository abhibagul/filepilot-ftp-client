/**
 * The install and update dialog (pluginInstallStore): what a plugin adds and may do, or for an update what
 * changed; then the install's steps; then what to do first. And the list of updates ("Update all").
 */
import { useId, type ReactNode } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Command,
  Download,
  FolderOpen,
  Fingerprint,
  KeyRound,
  LayoutPanelLeft,
  Lock,
  MousePointerClick,
  Package,
  Play,
  Plug,
  RefreshCw,
  ScanEye,
  ShieldCheck,
  TriangleAlert,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import { usePluginInstallStore, entryFeatures, needsTrust, sourceName, type SingleInstall, type UpdateList, type UpdateRow, type InstallStep } from '../../stores/pluginInstallStore';
import { installedOf, usePluginCatalogStore } from '../../stores/pluginCatalogStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { usePluginDetailsSection, type DetailsSection } from '../../stores/pluginDetailsSection';
import { PERMISSION_TEXT, declaredPermissions, type Permission } from '../../lib/pluginContributions';
import {
  diffFeatures,
  diffPermissions,
  featureSentence,
  featuresOfManifest,
  formatSize,
  groupFeatures,
  HIGHER_RISK,
  permissionReasons,
  type FeatureGroupKind,
  type PluginFeature,
} from '../../lib/pluginInstallInfo';
import { PERMISSION_ICON, PERMISSION_MORE } from './PluginFeatures';
import { PluginTile, pluginIconName } from './PluginParts';

const GROUP_ICON: Record<FeatureGroupKind, LucideIcon> = {
  step: Workflow,
  panel: LayoutPanelLeft,
  menu: MousePointerClick,
  command: Command,
  protocol: Plug,
  preview: ScanEye,
};
const GROUP_TONE: Record<FeatureGroupKind, string> = {
  step: 'text-sky-400',
  panel: 'text-violet-400',
  menu: 'text-amber-400',
  command: 'text-emerald-400',
  protocol: 'text-cyan-400',
  preview: 'text-text-secondary',
};

const capCls = 'm-0 text-[10.5px] font-bold uppercase tracking-wider text-text-muted';
const sectionCls = 'px-5 py-4 border-t border-border space-y-2.5';
const ghostBtn = 'h-9 px-4 rounded-lg border border-border bg-transparent hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer inline-flex items-center gap-1.5';
const goBtn =
  'h-9 px-4 rounded-lg border-none bg-accent-green hover:brightness-110 text-[#04200f] text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:brightness-100';
const linkBtn = 'bg-transparent border-none p-0 text-xs font-semibold text-accent-green hover:underline cursor-pointer';
const chipCls = 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface-2 border border-border text-[11.5px] text-text-secondary';

/** Open a plugin's details tab (at a section), closing the dialog. */
function openDetails(pluginId: string, name: string, section?: DetailsSection) {
  if (section) usePluginDetailsSection.getState().ask(pluginId, section);
  useFileSystemStore.getState().addPluginDetailsTab(pluginId, name);
  usePluginInstallStore.getState().close();
}

/** The dialog's frame: a modal with a fixed header and footer, the middle scrolls. Escape closes (or hides). */
function Frame({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  const close = usePluginInstallStore((s) => s.close);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="absolute inset-0 bg-black/55" onClick={close} />
      <div className="relative w-full max-w-[560px] max-h-[calc(100vh-32px)] flex flex-col rounded-2xl border border-border bg-surface-1 shadow-2xl text-left animate-scale-in overflow-hidden">
        {children}
      </div>
    </div>
  );
}

function Badge({ reviewed }: { reviewed: boolean }) {
  return reviewed ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-green/12 text-accent-green text-[11px] font-semibold">
      <ShieldCheck size={12} aria-hidden /> Reviewed by FilePilot
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-500 text-[11px] font-semibold">
      <TriangleAlert size={12} aria-hidden /> Not reviewed
    </span>
  );
}

function Version({ v, tone = 'plain' }: { v: string; tone?: 'plain' | 'new' }) {
  return <span className={`px-1.5 py-px rounded font-mono text-[11px] ${tone === 'new' ? 'bg-accent-green/12 text-accent-green font-bold' : 'bg-surface-2 text-text-secondary'}`}>{v}</span>;
}

function CloseButton({ label = 'Close' }: { label?: string }) {
  const close = usePluginInstallStore((s) => s.close);
  return (
    <button type="button" aria-label={label} title={label} onClick={close} className="shrink-0 w-8 h-8 rounded-lg border-none bg-transparent hover:bg-surface-hover text-text-muted flex items-center justify-center cursor-pointer">
      <X size={16} aria-hidden />
    </button>
  );
}

/** Its icon, name, version (or from → to) and whether FilePilot reviewed it. */
function Header({ s, titleId, title }: { s: SingleInstall; titleId: string; title: string }) {
  const { id, version } = sourceName(s.source);
  const entry = s.source.kind === 'catalog' ? s.source.entry : null;
  const manifest = s.source.kind === 'folder' ? s.source.manifest : installedOf(id)?.manifest;
  const build = !!s.before && s.before.version === version;
  const author = entry?.author ?? (s.source.kind === 'folder' ? s.source.manifest.author : undefined);
  return (
    <div className="flex items-start gap-3.5 px-5 pt-5 pb-4">
      <PluginTile image={entry?.icon} icon={pluginIconName(manifest)} size={48} />
      <div className="flex-1 min-w-0 space-y-1">
        <h2 id={titleId} className="m-0 text-[17px] font-bold text-text-primary leading-snug">
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
          {s.before && !build ? (
            <span className="inline-flex items-center gap-1.5">
              <Version v={s.before.version} />
              <ArrowRight size={12} className="text-text-muted" aria-label="to" />
              <Version v={version} tone="new" />
            </span>
          ) : build ? (
            <span>New build of {version}</span>
          ) : (
            <span>{version}</span>
          )}
          {author && <span>· by {author}</span>}
          {s.source.kind === 'folder' ? <span>· from a folder</span> : entry?.size ? <span>· {formatSize(entry.size)}</span> : null}
          <Badge reviewed={!needsTrust(s.source)} />
        </div>
      </div>
      <CloseButton label={s.stage === 'working' ? 'Hide (it keeps going)' : 'Close'} />
    </div>
  );
}

/** What it adds: a tile per kind with its count, then each kind's names. */
function FeatureSummary({ features }: { features: PluginFeature[] }) {
  const groups = groupFeatures(features);
  if (!groups.length) return <p className="m-0 text-xs text-text-secondary">Nothing you can see: it works behind the scenes.</p>;
  return (
    <>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(4, groups.length)}, minmax(0, 1fr))` }}>
        {groups.slice(0, 4).map((g) => {
          const Icon = GROUP_ICON[g.kind];
          return (
            <div key={g.kind} className="flex flex-col gap-1 p-2.5 rounded-xl bg-surface-3 border border-border">
              <Icon size={15} className={GROUP_TONE[g.kind]} aria-hidden />
              <b className="text-lg leading-tight text-text-primary">{g.items.length}</b>
              <span className="text-[11px] text-text-secondary leading-tight">{g.label}</span>
            </div>
          );
        })}
      </div>
      {groups.map((g, i) => (
        <details key={g.kind} open={i === 0 && g.items.length > 1} className="group rounded-xl bg-surface-2 border border-border">
          <summary className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-text-secondary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            {g.title}
            <span className="text-text-muted font-normal">{g.items.length}</span>
            <span className="flex-1" />
            <ChevronDown size={14} className="text-text-muted -rotate-90 group-open:rotate-0 transition-transform" aria-hidden />
          </summary>
          <div className="flex flex-wrap gap-1.5 px-3 pb-3">
            {g.items.map((t, j) => (
              <span key={`${t}-${j}`} className={chipCls}>
                {t}
              </span>
            ))}
          </div>
        </details>
      ))}
    </>
  );
}

/** One permission: what it is, why the plugin asks (its own words, when it says), and what FilePilot keeps it to. */
function PermissionCard({ p, reason, isNew }: { p: Permission; reason?: string; isNew?: boolean }) {
  const Icon = PERMISSION_ICON[p];
  const risky = HIGHER_RISK.has(p);
  return (
    <li className={`flex items-start gap-3 p-3 rounded-xl bg-surface-3 border ${risky ? 'border-red-500/35' : 'border-border'}`}>
      <span className={`shrink-0 w-8 h-8 rounded-lg flex items-center justify-center ${risky ? 'bg-red-500/12 text-red-400' : 'bg-amber-500/12 text-amber-500'}`} aria-hidden>
        <Icon size={15} />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <b className="text-[13px] font-semibold text-text-primary">{PERMISSION_TEXT[p].title}</b>
          {isNew && <span className="px-1.5 py-px rounded-full bg-amber-500/15 text-amber-500 text-[10.5px] font-bold">New</span>}
          {risky && <span className="px-1.5 py-px rounded-full bg-red-500/12 text-red-400 text-[10.5px] font-bold">Higher risk</span>}
        </div>
        {reason && <p className="m-0 text-xs leading-snug text-text-secondary">{reason}</p>}
        <p className={`m-0 leading-snug ${reason ? 'text-[11px] text-text-muted' : 'text-xs text-text-secondary'}`}>{PERMISSION_MORE[p]}</p>
      </div>
    </li>
  );
}

const SANDBOX = 'Runs in its own sandbox. Never sees your passwords, saved connections or the contents of files it was not given.';

function SandboxLine() {
  return (
    <p className="m-0 flex items-start gap-2 p-2.5 rounded-xl bg-accent-green/8 border border-accent-green/25 text-xs text-text-secondary">
      <Lock size={14} className="shrink-0 mt-px text-accent-green" aria-hidden />
      {SANDBOX}
    </p>
  );
}

/** Install: what it is, adds and may do. */
function InstallBody({ s }: { s: SingleInstall }) {
  const entry = s.source.kind === 'catalog' ? s.source.entry : null;
  const manifest = s.source.kind === 'folder' ? s.source.manifest : null;
  const features = entry ? entryFeatures(entry) : featuresOfManifest(manifest);
  const permissions = declaredPermissions({ permissions: entry?.permissions ?? manifest?.permissions ?? [] });
  const reasons = permissionReasons(entry?.permission_reasons ?? manifest?.permission_reasons, permissions);
  const description = entry?.description ?? manifest?.description;
  return (
    <>
      {needsTrust(s.source) && (
        <div className="mx-5 mb-3 flex items-start gap-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs leading-relaxed text-text-primary">
          <TriangleAlert size={15} className="shrink-0 mt-px text-amber-500" aria-hidden />
          <span>FilePilot’s maintainers have not looked at this plugin. Install it only if you trust where it came from.</span>
        </div>
      )}
      {s.source.kind === 'folder' && (
        <p className="mx-5 mb-3 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-surface-2 font-mono text-[11px] text-text-secondary break-all">
          <FolderOpen size={13} className="shrink-0 text-text-muted" aria-hidden />
          {s.source.path}
        </p>
      )}
      {description && <p className="m-0 px-5 pb-4 text-[13px] leading-relaxed text-text-secondary">{description}</p>}
      <section className={sectionCls} aria-label="What it adds">
        <h3 className={capCls}>What it adds</h3>
        <FeatureSummary features={features} />
      </section>
      <section className={sectionCls} aria-label="What it can do">
        <h3 className={capCls}>What it can do</h3>
        {permissions.length ? (
          <ul className="m-0 p-0 list-none space-y-2">
            {permissions.map((p) => (
              <PermissionCard key={p} p={p} reason={reasons[p]} />
            ))}
          </ul>
        ) : (
          <p className="m-0 flex items-center gap-2 text-xs text-text-secondary">
            <ShieldCheck size={14} className="text-accent-green" aria-hidden /> It asks for nothing extra: no internet, no files, no server commands.
          </p>
        )}
        <SandboxLine />
      </section>
    </>
  );
}

/** Update: what changed, which permissions are new, what it adds now. */
function UpdateBody({ s }: { s: SingleInstall }) {
  if (s.source.kind !== 'catalog' || !s.before) return null;
  const entry = s.source.entry;
  const build = s.before.version === entry.version;
  const perms = diffPermissions(s.before.permissions, entry.permissions);
  const reasons = permissionReasons(entry.permission_reasons, entry.permissions);
  const features = entryFeatures(entry);
  const diff = diffFeatures(s.before.features, features);
  return (
    <>
      <section className={sectionCls} aria-label="What’s new">
        <div className="flex items-center gap-2">
          <h3 className={`${capCls} flex-1`}>{build ? `What’s in ${entry.version}` : 'What’s new'}</h3>
          <button type="button" className={linkBtn} onClick={() => openDetails(entry.id, entry.name, 'changes')}>
            Full changelog
          </button>
        </div>
        {build && <p className="m-0 text-xs text-text-secondary">The same version, built again: its file changed in the catalogue.</p>}
        {s.changes === null ? (
          <p className="m-0 text-xs text-text-muted" role="status">
            Reading what changed…
          </p>
        ) : s.changes.length ? (
          <ul className="m-0 p-3 list-none space-y-3 rounded-xl bg-surface-3 border border-border">
            {s.changes.map((c, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span className="shrink-0 mt-[5px] w-1.5 h-1.5 rounded-full bg-accent-green" aria-hidden />
                <span className="min-w-0 text-xs leading-snug text-text-secondary">
                  {c.title && <b className="block text-[13px] font-semibold text-text-primary">{c.title}</b>}
                  <span className="line-clamp-3">{c.text}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          !build && <p className="m-0 text-xs text-text-muted">Its changelog says nothing about {entry.version}.</p>
        )}
      </section>
      <section className={sectionCls} aria-label="Permissions">
        <h3 className={capCls}>Permissions</h3>
        {perms.added.length ? (
          <>
            <p className="m-0 flex items-center gap-2 text-xs font-semibold text-amber-500">
              <CircleAlert size={14} aria-hidden /> This update asks for more than the version you have.
            </p>
            <ul className="m-0 p-0 list-none space-y-2">
              {perms.added.map((p) => (
                <PermissionCard key={p} p={p} reason={reasons[p]} isNew />
              ))}
            </ul>
          </>
        ) : (
          <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-accent-green/8 border border-accent-green/25">
            <span className="shrink-0 w-7 h-7 rounded-full bg-accent-green/15 text-accent-green flex items-center justify-center" aria-hidden>
              <Check size={15} />
            </span>
            <span className="text-xs text-text-secondary">
              <b className="block text-[13px] text-text-primary">Asks for nothing new</b>The same as the version you have.
            </span>
          </div>
        )}
        {perms.kept.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] text-text-muted mr-0.5">Already allowed:</span>
            {perms.kept.map((p) => {
              const Icon = PERMISSION_ICON[p];
              return (
                <span key={p} className={chipCls} title={PERMISSION_TEXT[p].title}>
                  <Icon size={12} className="text-text-muted" aria-hidden />
                  {PERMISSION_TEXT[p].title}
                </span>
              );
            })}
          </div>
        )}
      </section>
      <section className={sectionCls} aria-label="What it adds">
        <h3 className={capCls}>What it adds</h3>
        {diff.added.length || diff.removed.length ? (
          <div className="space-y-2">
            {diff.added.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-accent-green mr-0.5">New:</span>
                {diff.added.map((f, i) => (
                  <span key={i} className={chipCls}>
                    {f.title}
                  </span>
                ))}
              </div>
            )}
            {diff.removed.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-text-muted mr-0.5">No longer:</span>
                {diff.removed.map((f, i) => (
                  <span key={i} className={`${chipCls} line-through`}>
                    {f.title}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="m-0 text-xs text-text-secondary">No change{features.length ? `: ${featureSentence(features)}, as before` : ''}.</p>
        )}
      </section>
    </>
  );
}

const STEP_TEXT: Record<InstallStep, { now: string; done: string; icon: LucideIcon }> = {
  download: { now: 'Downloading', done: 'Downloaded', icon: Download },
  check: { now: 'Checking it is the catalogue’s copy', done: 'Checked it is the catalogue’s copy', icon: Fingerprint },
  install: { now: 'Installing', done: 'Installed', icon: Package },
  start: { now: 'Starting it', done: 'Started', icon: Play },
};

/** The install's steps: done, now (with the download's progress), next; a failure at the step it stopped. */
function Steps({ s }: { s: SingleInstall }) {
  const steps: InstallStep[] = s.source.kind === 'catalog' ? ['download', 'check', 'install', 'start'] : ['install', 'start'];
  const at = steps.indexOf(s.step);
  const share = s.step === 'download' && s.total ? Math.min(1, s.received / s.total) : null;
  const overall = Math.round(((Math.max(0, at) + (share ?? (s.stage === 'working' ? 0.5 : 0))) / steps.length) * 100);
  return (
    <div className="px-5 pb-5 space-y-3.5">
      {s.stage === 'working' && (
        <div className="h-1.5 rounded-full bg-surface-2 overflow-hidden" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={overall}>
          <div className="h-full rounded-full bg-accent-green transition-[width] duration-300" style={{ width: `${overall}%` }} />
        </div>
      )}
      <ol className="m-0 p-0 list-none space-y-3">
        {steps.map((step, i) => {
          const t = STEP_TEXT[step];
          const state = i < at ? 'done' : i === at ? (s.stage === 'failed' ? 'failed' : 'now') : 'next';
          return (
            <li key={step} className="flex items-center gap-3" aria-current={state === 'now' ? 'step' : undefined}>
              {state === 'done' ? (
                <span className="shrink-0 w-6 h-6 rounded-full bg-accent-green/15 text-accent-green flex items-center justify-center" aria-label="Done">
                  <Check size={13} />
                </span>
              ) : state === 'now' ? (
                <span className="shrink-0 w-6 h-6 rounded-full border-2 border-accent-green border-r-transparent animate-spin" aria-label="Now" />
              ) : state === 'failed' ? (
                <span className="shrink-0 w-6 h-6 rounded-full bg-red-500/15 text-red-400 flex items-center justify-center" aria-label="Failed">
                  <X size={13} />
                </span>
              ) : (
                <span className="shrink-0 w-6 h-6 rounded-full border-2 border-border" aria-label="Next" />
              )}
              <span className={`flex-1 min-w-0 text-[13px] ${state === 'next' ? 'text-text-muted' : 'text-text-primary font-semibold'}`}>
                {state === 'done' ? t.done : t.now}
                {state === 'now' && step === 'download' && s.received > 0 && (
                  <span className="ml-2 text-[11.5px] font-normal text-text-muted">
                    {formatSize(s.received)}
                    {s.total ? ` of ${formatSize(s.total)}` : ''}
                  </span>
                )}
              </span>
              <t.icon size={14} className="shrink-0 text-text-muted" aria-hidden />
            </li>
          );
        })}
      </ol>
      {s.stage === 'failed' && s.error && (
        <p role="alert" className="m-0 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs leading-relaxed text-text-primary break-words">
          {s.error}
        </p>
      )}
    </div>
  );
}

/** Installed: what it added, and what to do first. */
function Ready({ s, titleId }: { s: SingleInstall; titleId: string }) {
  const { id, name, version } = sourceName(s.source);
  const features = s.source.kind === 'catalog' ? entryFeatures(s.source.entry) : featuresOfManifest(s.source.manifest);
  const next = s.next;
  const close = usePluginInstallStore((st) => st.close);
  const action = 'flex items-center gap-2.5 p-3 rounded-xl bg-surface-3 border border-border hover:border-text-muted/40 text-left text-xs font-semibold text-text-primary cursor-pointer';
  return (
    <>
      <div className="flex flex-col items-center text-center gap-2 px-5 pt-7 pb-5">
        <span className="w-14 h-14 rounded-full bg-accent-green/15 text-accent-green flex items-center justify-center ring-8 ring-accent-green/8" aria-hidden>
          <Check size={28} strokeWidth={2.6} />
        </span>
        <h2 id={titleId} className="m-0 mt-2 text-lg font-bold text-text-primary">
          {s.before ? `${name} is now ${version}` : `${name} is ready`}
        </h2>
        {!s.before && features.length > 0 && <p className="m-0 text-[13px] text-text-secondary">Added {featureSentence(features)}.</p>}
      </div>
      {next && (next.missing.length > 0 || next.panel || next.steps) && (
        <section className={sectionCls} aria-label="Next">
          <h3 className={capCls}>Next</h3>
          {next.missing.length > 0 && (
            <button type="button" className={`${action} w-full border-amber-500/40`} onClick={() => openDetails(id, name, 'settings')}>
              <span className="shrink-0 w-8 h-8 rounded-lg bg-amber-500/12 text-amber-500 flex items-center justify-center" aria-hidden>
                <KeyRound size={15} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-[13px]">Set it up</span>
                <span className="block font-normal text-text-secondary">It needs: {next.missing.join(', ')}.</span>
              </span>
              <ArrowRight size={14} className="text-text-muted" aria-hidden />
            </button>
          )}
          {(next.panel || next.steps) && (
            <div className="grid grid-cols-2 gap-2">
              {next.panel && (
                <button
                  type="button"
                  className={action}
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${id}:${next.panel!.id}` }));
                    close();
                  }}
                >
                  <LayoutPanelLeft size={15} className="text-violet-400" aria-hidden />
                  Open {next.panel.title}
                </button>
              )}
              {next.steps && (
                <button
                  type="button"
                  className={action}
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: 'workflows' }));
                    close();
                  }}
                >
                  <Workflow size={15} className="text-sky-400" aria-hidden />
                  Use it in a workflow
                </button>
              )}
            </div>
          )}
        </section>
      )}
      <footer className="flex items-center gap-2 px-5 py-3.5 border-t border-border bg-surface-2">
        <button type="button" className={linkBtn} onClick={() => openDetails(id, name)}>
          See its page
        </button>
        <span className="flex-1" />
        <button type="button" className={goBtn} onClick={close} autoFocus>
          Done
        </button>
      </footer>
    </>
  );
}

function AutoUpdateToggle() {
  const on = usePluginCatalogStore((s) => s.autoUpdate);
  return (
    <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
      <input type="checkbox" checked={on} onChange={(e) => void usePluginCatalogStore.getState().setAutoUpdate(e.target.checked)} className="w-3.5 h-3.5 m-0 accent-accent-green" />
      Update plugins by themselves
    </label>
  );
}

function SingleDialog({ s }: { s: SingleInstall }) {
  const titleId = useId();
  const { confirm, close, setTrusted } = usePluginInstallStore.getState();
  const { name, version } = sourceName(s.source);
  const update = !!s.before;
  const build = update && s.before!.version === version;
  const trust = needsTrust(s.source);
  if (s.stage === 'ready') {
    return (
      <Frame labelledBy={titleId}>
        <Ready s={s} titleId={titleId} />
      </Frame>
    );
  }
  const title =
    s.stage === 'working' ? `${update ? 'Updating' : 'Installing'} ${name}…` : s.stage === 'failed' ? `Could not ${update ? 'update' : 'install'} ${name}` : `${update ? 'Update' : 'Install'} ${name}`;
  return (
    <Frame labelledBy={titleId}>
      <Header s={s} titleId={titleId} title={title} />
      <div className="flex-1 min-h-0 overflow-y-auto">{s.stage === 'review' ? update ? <UpdateBody s={s} /> : <InstallBody s={s} /> : <Steps s={s} />}</div>
      <footer className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-t border-border bg-surface-2">
        {s.stage === 'review' && trust && (
          <label className="flex items-center gap-2 text-xs text-text-primary cursor-pointer select-none">
            <input type="checkbox" checked={s.trusted} onChange={(e) => setTrusted(e.target.checked)} className="w-3.5 h-3.5 m-0 accent-amber-500" />I trust where it came from
          </label>
        )}
        {s.stage === 'review' && !trust && update && <AutoUpdateToggle />}
        {s.stage === 'review' && !trust && !update && s.source.kind === 'catalog' && (
          <button type="button" className={linkBtn} onClick={() => openDetails(s.source.kind === 'catalog' ? s.source.entry.id : '', name)}>
            Read more
          </button>
        )}
        {s.stage === 'working' && <span className="text-xs text-text-muted">You can close this: it keeps going.</span>}
        <span className="flex-1" />
        {s.stage === 'working' ? (
          <button type="button" className={ghostBtn} onClick={close}>
            Hide
          </button>
        ) : (
          <>
            <button type="button" className={ghostBtn} onClick={close}>
              {s.stage === 'failed' ? 'Close' : update ? 'Later' : 'Cancel'}
            </button>
            <button type="button" className={goBtn} disabled={trust && !s.trusted} onClick={() => void confirm()}>
              {s.stage === 'failed' ? (
                <>
                  <RefreshCw size={14} aria-hidden /> Try again
                </>
              ) : update ? (
                <>
                  <RefreshCw size={14} aria-hidden /> {build ? 'Update' : `Update to ${version}`}
                </>
              ) : (
                <>
                  <Download size={14} aria-hidden /> {trust ? 'Install anyway' : 'Install'}
                </>
              )}
            </button>
          </>
        )}
      </footer>
    </Frame>
  );
}

/** One plugin in the list of updates. */
function UpdateRowView({ r, stage }: { r: UpdateRow; stage: UpdateList['stage'] }) {
  const { toggleUpdate, reviewUpdate } = usePluginInstallStore.getState();
  const first = r.entry.changes?.[0];
  const line = first ? (first.title ? `${first.title}${first.text ? `: ${first.text}` : ''}` : first.text) : r.entry.description;
  const share = r.state === 'working' && r.total ? Math.min(1, r.received / r.total) : null;
  return (
    <li className={`flex items-center gap-3 p-3 rounded-xl border ${r.asksMore ? 'bg-amber-500/6 border-amber-500/35' : 'bg-surface-3 border-border'}`}>
      {stage === 'review' ? (
        <input
          type="checkbox"
          checked={r.selected}
          disabled={r.asksMore}
          onChange={() => toggleUpdate(r.entry.id)}
          aria-label={`Update ${r.entry.name}`}
          className="shrink-0 w-4 h-4 m-0 accent-accent-green"
        />
      ) : r.state === 'done' ? (
        <Check size={16} className="shrink-0 text-accent-green" aria-label="Updated" />
      ) : r.state === 'failed' ? (
        <X size={16} className="shrink-0 text-red-400" aria-label="Failed" />
      ) : r.state === 'working' ? (
        <span className="shrink-0 w-4 h-4 rounded-full border-2 border-accent-green border-r-transparent animate-spin" aria-label="Updating" />
      ) : (
        <span className="shrink-0 w-4 h-4 rounded-full border-2 border-border" aria-label={r.selected ? 'Waiting' : 'Left out'} />
      )}
      <PluginTile image={r.entry.icon} icon={pluginIconName(installedOf(r.entry.id)?.manifest)} size={34} />
      <div className="flex-1 min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <b className="text-[13px] font-semibold text-text-primary mr-0.5">{r.entry.name}</b>
          {r.kind === 'build' ? (
            <>
              <Version v={r.entry.version} />
              <span className="px-1.5 py-px rounded-full bg-surface-2 border border-border text-[10.5px] font-semibold text-text-secondary">New build</span>
            </>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Version v={r.from} />
              <ArrowRight size={11} className="text-text-muted" aria-label="to" />
              <Version v={r.entry.version} tone="new" />
            </span>
          )}
          {r.asksMore && <span className="px-1.5 py-px rounded-full bg-amber-500/15 text-amber-500 text-[10.5px] font-bold">Asks for more</span>}
        </div>
        {r.state === 'failed' && r.error ? (
          <p className="m-0 text-xs leading-snug text-red-400 break-words">{r.error}</p>
        ) : r.asksMore ? (
          <p className="m-0 text-xs leading-snug text-text-secondary">Review what it now asks for before updating it.</p>
        ) : (
          line && <p className="m-0 text-xs leading-snug text-text-secondary line-clamp-2">{line}</p>
        )}
        {share !== null && (
          <div className="h-1 mt-1 rounded-full bg-surface-2 overflow-hidden">
            <div className="h-full bg-accent-green transition-[width] duration-300" style={{ width: `${Math.round(share * 100)}%` }} />
          </div>
        )}
      </div>
      {r.asksMore ? (
        <button
          type="button"
          disabled={stage === 'working'}
          onClick={() => reviewUpdate(r.entry.id)}
          className="shrink-0 h-8 px-3 rounded-lg border border-amber-500/50 bg-amber-500/10 text-amber-500 text-xs font-semibold cursor-pointer disabled:opacity-50"
        >
          Review
        </button>
      ) : stage === 'review' ? (
        <button type="button" className={`${linkBtn} shrink-0`} onClick={() => openDetails(r.entry.id, r.entry.name, 'changes')}>
          What’s new
        </button>
      ) : null}
    </li>
  );
}

function UpdatesDialog({ u }: { u: UpdateList }) {
  const titleId = useId();
  const { close, runUpdates } = usePluginInstallStore.getState();
  const ready = u.rows.filter((r) => !r.asksMore);
  const chosen = u.rows.filter((r) => r.selected && !r.asksMore).length;
  const more = u.rows.length - ready.length;
  const done = u.rows.filter((r) => r.state === 'done').length;
  const failed = u.rows.filter((r) => r.state === 'failed').length;
  const sub =
    u.stage === 'done'
      ? `${done} updated${failed ? `, ${failed} could not be` : ''}.`
      : u.stage === 'working'
        ? 'Updating, one after the other…'
        : u.rows.length === 0
          ? 'Every plugin is up to date.'
          : `${ready.length} ${ready.length === 1 ? 'is' : 'are'} ready.${more ? ` ${more === 1 ? 'One asks' : `${more} ask`} for more, so ${more === 1 ? 'it waits' : 'they wait'} for you.` : ''}`;
  return (
    <Frame labelledBy={titleId}>
      <div className="flex items-center gap-3.5 px-5 pt-5 pb-4">
        <span className="shrink-0 w-12 h-12 rounded-xl bg-cyan-500/12 text-cyan-400 flex items-center justify-center" aria-hidden>
          <RefreshCw size={22} />
        </span>
        <div className="flex-1 min-w-0">
          <h2 id={titleId} className="m-0 text-[17px] font-bold text-text-primary">
            {u.rows.length === 1 ? '1 plugin update' : `${u.rows.length} plugin updates`}
          </h2>
          <p className="m-0 text-xs text-text-secondary" role="status">
            {sub}
          </p>
        </div>
        <CloseButton label={u.stage === 'working' ? 'Hide (it keeps going)' : 'Close'} />
      </div>
      <ul className="flex-1 min-h-0 overflow-y-auto m-0 px-5 pb-5 list-none space-y-2">
        {u.rows.map((r) => (
          <UpdateRowView key={r.entry.id} r={r} stage={u.stage} />
        ))}
      </ul>
      <footer className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-t border-border bg-surface-2">
        <AutoUpdateToggle />
        <span className="flex-1" />
        {u.stage === 'done' ? (
          <button type="button" className={goBtn} onClick={close} autoFocus>
            Done
          </button>
        ) : u.stage === 'working' ? (
          <button type="button" className={ghostBtn} onClick={close}>
            Hide
          </button>
        ) : (
          <>
            <button type="button" className={ghostBtn} onClick={close}>
              Later
            </button>
            <button type="button" className={goBtn} disabled={!chosen} onClick={() => void runUpdates()}>
              <RefreshCw size={14} aria-hidden /> {chosen === ready.length ? `Update ${chosen === 1 ? '' : chosen === 2 ? 'both' : `all ${chosen}`}`.trim() : `Update ${chosen}`}
            </button>
          </>
        )}
      </footer>
    </Frame>
  );
}

/** The dialog, wherever an install or update was asked for. */
export function PluginInstallHost() {
  const single = usePluginInstallStore((s) => s.single);
  const updates = usePluginInstallStore((s) => s.updates);
  if (single && !single.hidden) return <SingleDialog s={single} />;
  if (updates && !updates.hidden) return <UpdatesDialog u={updates} />;
  return null;
}
