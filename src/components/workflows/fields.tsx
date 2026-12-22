import { useId, useRef, useState, type ReactNode } from 'react';
import {
  BellRing, Box, Braces, Copy, FileArchive, FileText, FolderInput, FolderPlus, GitBranch, Globe, History, Link, Lock, LockOpen, MessageCircleQuestion, MessageSquare, OctagonX, PackageOpen, PencilLine, Puzzle, RefreshCcw, Repeat, ScrollText, Send, ShieldCheck, SquareTerminal, Timer, Trash2, Webhook, Workflow as WorkflowIcon,
  FolderOpen, Image as ImageIcon,
  type LucideIcon,
} from 'lucide-react';
import { Select, type SelectOption } from '../ui/Select';
import { Switch } from '../layout/settings/PreferencesCards';
import { FolderPicker } from '../layout/FolderPicker';
import { ContextMenu, type MenuItem } from '../layout/sidebar/ContextMenu';
import { useConnectionStore } from '../../stores/connectionStore';
import { usePluginStore } from '../../stores/pluginStore';
import { safeIcon } from '../../lib/pluginIcon';
import { useToastStore } from '../../stores/toastStore';
import { EVENT_FIELDS } from '../../stores/automationStore';
import { resolveConnection } from '../../lib/macroSandbox';
import { ITEM_TOKENS, TIME_TOKENS } from '../../lib/workflows/tokens';
import type { FieldSpec, StepGroup } from '../../lib/workflows/catalog';
import type { Location, Trigger, Workflow } from '../../lib/workflows/types';

// ── Look ──────────────────────────────────────────────────────────────────

export const GROUP_COLORS: Record<StepGroup, string> = {
  Files: 'text-sky-500 bg-sky-500/12',
  Find: 'text-violet-500 bg-violet-500/12',
  Logic: 'text-amber-500 bg-amber-500/12',
  Server: 'text-blue-500 bg-blue-500/12',
  Messages: 'text-pink-500 bg-pink-500/12',
  Advanced: 'text-slate-400 bg-slate-500/15',
  Plugins: 'text-teal-500 bg-teal-500/12',
};

/** Icons steps may name (catalog.ts, plugins' steps); also used for plugin icons. */
export const STEP_ICONS: Record<string, LucideIcon> = {
  BellRing, Box, Braces, Copy, FileArchive, FileText, FolderInput, FolderPlus, GitBranch, Globe, History, Link, Lock, LockOpen, MessageCircleQuestion, MessageSquare, OctagonX, PackageOpen, PencilLine, Puzzle, RefreshCcw, Repeat, ScrollText, Send, ShieldCheck, SquareTerminal, Timer, Trash2, Webhook, Workflow: WorkflowIcon, Image: ImageIcon,
};

/** The plugin of a step kind ("plugin:<id>/<step>"), or null for FilePilot's own steps. */
const pluginOfKind = (kind?: string) => (kind && kind.startsWith('plugin:') ? kind.slice(7).split('/')[0] : null);

/** A step's icon: a plugin's step shows its plugin's own picture, when it has one. */
export function StepIcon({ name, group, size = 14, kind }: { name: string; group: StepGroup; size?: number; kind?: string }) {
  const pluginId = pluginOfKind(kind);
  const picture = usePluginStore((s) => (pluginId ? safeIcon(s.plugins.find((p) => p.manifest.id === pluginId)?.icon) : undefined));
  if (picture) {
    return <img src={picture} alt="" aria-hidden draggable={false} className="shrink-0 w-7 h-7 rounded-lg object-contain bg-white/90 p-0.5" />;
  }
  const Icon = STEP_ICONS[name] ?? Box;
  return (
    <span className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center ${GROUP_COLORS[group]}`} aria-hidden>
      <Icon size={size} />
    </span>
  );
}

export const inputCls =
  'w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';

export function FieldLabel({ id, label, help, children }: { id?: string; label: string; help?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[11px] font-semibold text-text-secondary">
        {label}
      </label>
      {children}
      {help && <p className="text-[11px] text-text-muted leading-snug">{help}</p>}
    </div>
  );
}

// ── Tokens ────────────────────────────────────────────────────────────────

/** What {tokens} a field can use where it is. */
export interface TokenContext {
  trigger: Trigger;
  /** Inside a "For each". */
  inLoop: boolean;
  inputs: Workflow['inputs'];
  /** Values the workflow's steps give later ones (plugin steps' outputs). */
  outputs?: { key: string; label: string }[];
}

const FIELD_LABELS: Record<string, string> = {
  file: 'File name',
  path: 'Path of the file',
  localPath: 'Path on this computer',
  remotePath: 'Path on the server',
  size: 'Size in bytes',
  server: 'Server name',
  host: 'Server address',
  protocol: 'Protocol',
  connectionId: 'Connection id',
  error: 'Error message',
  job: 'Job name',
  status: 'Job result',
  message: 'Job message',
  conflicts: 'Conflicts',
  time: 'When it happened',
};

export function tokenGroups(ctx: TokenContext): { title: string; tokens: { token: string; label: string }[] }[] {
  const groups = [{ title: 'Date and time', tokens: TIME_TOKENS }];
  if (ctx.inLoop) groups.unshift({ title: 'The file (For each)', tokens: ITEM_TOKENS });
  if (ctx.trigger.type === 'event') {
    groups.push({
      title: 'What happened',
      tokens: EVENT_FIELDS[ctx.trigger.event].filter((f) => f !== 'connectionId').map((f) => ({ token: `{${f}}`, label: FIELD_LABELS[f] ?? f })),
    });
  } else if (ctx.trigger.type === 'folder') {
    groups.push({
      title: 'The file that appeared',
      tokens: [
        { token: '{file}', label: 'File name' },
        { token: '{path}', label: 'Path of the file' },
        { token: '{folder}', label: 'The folder it is in' },
        { token: '{size}', label: 'Size in bytes' },
        ...(ctx.trigger.folder.connection !== 'local' ? [{ token: '{server}', label: 'Server name' }] : []),
      ],
    });
  } else if (ctx.trigger.type === 'manual' && ctx.trigger.inFileMenu) {
    groups.push({
      title: 'The file it runs on',
      tokens: ['file', 'path', 'server'].map((f) => ({ token: `{${f}}`, label: FIELD_LABELS[f] })),
    });
  }
  if (ctx.inputs?.length) groups.push({ title: 'Asked when run', tokens: ctx.inputs.map((i) => ({ token: `{input.${i.key}}`, label: i.label })) });
  groups.push({
    title: 'From earlier steps',
    tokens: [
      { token: '{workflow}', label: 'Name of this workflow' },
      { token: '{archive}', label: 'Archive made by "Pack"' },
      { token: '{link}', label: 'Download link made by "Share link"' },
      { token: '{output}', label: 'What the last SSH command printed' },
      ...(ctx.outputs ?? []).map((o) => ({ token: `{${o.key}}`, label: o.label })),
    ],
  });
  return groups;
}

/** A text field with a button that inserts {tokens}. */
export function TokenInput({
  id,
  value,
  onChange,
  placeholder,
  multiline,
  mono,
  ctx,
  ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  mono?: boolean;
  ctx: TokenContext | null;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const insert = (token: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const items: MenuItem[] = ctx
    ? tokenGroups(ctx).flatMap((g) => [
        { kind: 'header' as const, label: g.title },
        ...g.tokens.map((t) => ({ kind: 'item' as const, label: `${t.token}  ${t.label}`, onSelect: () => insert(t.token) })),
      ])
    : [];
  const cls = `${inputCls} ${mono ? 'font-mono' : ''} ${ctx ? 'pr-9' : ''}`;
  return (
    <div className="relative">
      {multiline ? (
        <textarea
          id={id}
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          rows={4}
          spellCheck={false}
          className={`${cls} h-auto py-2 resize-y min-h-[72px]`}
        />
      ) : (
        <input
          id={id}
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          spellCheck={false}
          className={cls}
        />
      )}
      {ctx && (
        <button
          type="button"
          title="Insert a value, e.g. today's date or the file's name"
          aria-label="Insert a value"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 4 });
          }}
          className="absolute right-1 top-1 w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-brand-500 hover:bg-surface-hover border-none bg-transparent cursor-pointer"
        >
          <Braces size={13} />
        </button>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </div>
  );
}

// ── Places ────────────────────────────────────────────────────────────────

export interface PlaceContext {
  /** The trigger gives a connection ({server}, upload events…). */
  hasTriggerConnection: boolean;
  inLoop: boolean;
}

export function triggerHasConnection(trigger: Trigger): boolean {
  if (trigger.type === 'folder') return trigger.folder.connection !== 'local';
  return trigger.type === 'event'
    ? ['connected', 'disconnected', 'upload_completed', 'download_completed', 'transfer_failed'].includes(trigger.event)
    : trigger.type === 'manual' && !!trigger.inFileMenu;
}

function connectionOptions(place: PlaceContext, sshOnly = false, local = true, active = true): SelectOption<string>[] {
  const profiles = useConnectionStore.getState().profiles;
  const ssh = (p: { protocol: string }) => ['sftp', 'ssh', 'scp'].includes(String(p.protocol).toLowerCase());
  const opts: SelectOption<string>[] = [];
  if (local) opts.push({ value: 'local', label: 'This computer' });
  if (place.inLoop) opts.push({ value: 'item', label: 'Where the file is (For each)' });
  if (place.hasTriggerConnection) opts.push({ value: 'trigger', label: "The trigger's server" });
  if (active) opts.push({ value: 'active', label: 'The server in the tab in front' });
  for (const p of profiles) {
    if (sshOnly && !ssh(p)) continue;
    opts.push({ value: p.id, label: p.name, description: `${String(p.protocol).toUpperCase()} · ${p.host}`, group: 'Saved connections' });
  }
  return opts;
}

export function LocationField({
  value,
  onChange,
  label,
  help,
  pick,
  place,
  ctx,
  noActive,
}: {
  value: Location | undefined;
  onChange: (v: Location) => void;
  label: string;
  help?: string;
  pick: 'file' | 'folder' | 'any';
  place: PlaceContext;
  ctx: TokenContext;
  /** Leave out "The server in the tab in front" (e.g. for a trigger). */
  noActive?: boolean;
}) {
  const id = useId();
  const loc: Location = value ?? { connection: 'local', path: '' };
  const [picker, setPicker] = useState<{ connectionId: string | null } | null>(null);
  const canBrowse = loc.connection === 'local' || !['item', 'trigger', 'active'].includes(loc.connection);
  const browse = async () => {
    try {
      const id = loc.connection === 'local' ? 'local' : await resolveConnection(loc.connection);
      setPicker({ connectionId: id === 'local' ? null : id });
    } catch (err) {
      useToastStore.getState().addToast(`Could not open the connection: ${err instanceof Error ? err.message : err}`, 'error');
    }
  };
  return (
    <FieldLabel id={id} label={label} help={help}>
      <div className="space-y-1.5">
        <Select
          value={loc.connection}
          onChange={(connection) =>
            onChange({ connection, path: connection === 'item' && !loc.path ? '{item.path}' : loc.path })
          }
          options={connectionOptions(place, false, true, !noActive)}
          size="sm"
          aria-label={`${label}: where`}
        />
        <div className="flex gap-1.5">
          <div className="flex-1 min-w-0">
            <TokenInput
              id={id}
              value={loc.path}
              onChange={(path) => onChange({ ...loc, path })}
              placeholder={pick === 'folder' ? (loc.connection === 'local' ? 'C:\\Backups' : '/var/www') : loc.connection === 'item' ? '{item.path}' : 'Path'}
              ctx={ctx}
              mono
            />
          </div>
          {canBrowse && pick !== 'file' && (
            <button
              type="button"
              onClick={browse}
              title="Choose a folder"
              aria-label={`${label}: choose a folder`}
              className="shrink-0 w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary flex items-center justify-center cursor-pointer"
            >
              <FolderOpen size={14} />
            </button>
          )}
        </div>
      </div>
      {picker && (
        <FolderPicker
          connectionId={picker.connectionId}
          initialPath={loc.path.includes('{') ? '' : loc.path}
          title={label}
          onPick={(path) => {
            onChange({ ...loc, path });
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </FieldLabel>
  );
}

// ── One field of a step ───────────────────────────────────────────────────

export function StepField({
  field,
  value,
  onChange,
  params,
  place,
  ctx,
  workflows,
  selfId,
}: {
  field: FieldSpec;
  value: unknown;
  onChange: (v: unknown) => void;
  params: Record<string, unknown>;
  place: PlaceContext;
  ctx: TokenContext;
  workflows: Workflow[];
  selfId: string;
}) {
  const id = useId();
  if (field.showIf && !field.showIf(params)) return null;
  const str = value === undefined || value === null ? '' : String(value);
  switch (field.type) {
    case 'location':
      return <LocationField value={value as Location} onChange={onChange} label={field.label} help={field.help} pick={field.pick} place={place} ctx={ctx} />;
    case 'text':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <TokenInput id={id} value={str} onChange={onChange} placeholder={field.placeholder} ctx={field.tokens ? ctx : null} />
        </FieldLabel>
      );
    case 'textarea':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <TokenInput id={id} value={str} onChange={onChange} placeholder={field.placeholder} multiline mono={field.mono} ctx={field.tokens ? ctx : null} />
        </FieldLabel>
      );
    case 'secret':
      return (
        <FieldLabel id={id} label={field.label} help={field.help ?? 'Saved with the workflow on this computer.'}>
          <input id={id} type="password" value={str} onChange={(e) => onChange(e.target.value)} className={inputCls} autoComplete="new-password" />
        </FieldLabel>
      );
    case 'number':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <div className="flex items-center gap-2">
            <input
              id={id}
              type="number"
              value={str}
              min={field.min}
              max={field.max}
              placeholder={field.optional ? 'Any' : undefined}
              onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
              className={`${inputCls} w-28`}
            />
            {field.unit && <span className="text-xs text-text-secondary">{field.unit}</span>}
          </div>
        </FieldLabel>
      );
    case 'select':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <Select value={str || field.default || field.options[0].value} onChange={onChange} options={field.options} size="sm" aria-label={field.label} />
        </FieldLabel>
      );
    case 'toggle':
      return (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold text-text-secondary">{field.label}</span>
            {field.help && <span className="block text-[11px] text-text-muted leading-snug mt-0.5">{field.help}</span>}
          </div>
          <Switch checked={!!value} onChange={onChange} label={field.label} />
        </div>
      );
    case 'connection':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <Select
            value={str}
            onChange={onChange}
            options={connectionOptions(place, field.sshOnly, false)}
            placeholder="Choose a server"
            size="sm"
            aria-label={field.label}
          />
        </FieldLabel>
      );
    case 'workflow':
      return (
        <FieldLabel id={id} label={field.label} help={field.help}>
          <Select
            value={str}
            onChange={onChange}
            options={workflows.filter((w) => w.id !== selfId).map((w) => ({ value: w.id, label: w.name }))}
            placeholder="Choose a workflow"
            size="sm"
            aria-label={field.label}
          />
        </FieldLabel>
      );
    case 'code':
      return null; // Shown by the inspector with the code editor.
  }
}
