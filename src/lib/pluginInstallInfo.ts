/**
 * What the install and update dialogs show about a plugin: what it adds (by kind, in groups), what changed in
 * a version, which permissions are new, and which need more care. From the catalogue entry (FilePilot's own
 * catalogue gives features, changes and permission reasons; an older or someone else's gives only "adds")
 * and the manifest of the copy installed. No app state here, so it can be tested on its own.
 */
import { declaredPermissions, type Permission } from './pluginContributions';

/** One thing a plugin adds. */
export interface PluginFeature {
  kind: 'protocol' | 'step' | 'panel' | 'command' | 'preview';
  title: string;
  /** For commands: file-menu (right-click), palette, toolbar. */
  where?: string[];
}

/** One point of what changed in a version. */
export interface PluginChange {
  title: string;
  text: string;
}

/** The parts of a manifest this reads. */
interface ManifestLike {
  protocol?: { scheme?: string; name?: string } | null;
  panels?: Array<{ title: string }>;
  contributes?: {
    steps?: Array<{ title: string }>;
    commands?: Array<{ title: string; where?: string[] }>;
    previews?: Array<{ title?: string; extensions: string[] }>;
  };
}

/** What a manifest adds (as FilePilot's catalogue writes it in "features"). */
export function featuresOfManifest(m: ManifestLike | null | undefined): PluginFeature[] {
  if (!m) return [];
  const c = m.contributes ?? {};
  return [
    ...(m.protocol ? [{ kind: 'protocol' as const, title: m.protocol.name || m.protocol.scheme || 'Connection' }] : []),
    ...(c.steps ?? []).map((s) => ({ kind: 'step' as const, title: s.title })),
    ...(m.panels ?? []).map((p) => ({ kind: 'panel' as const, title: p.title })),
    ...(c.commands ?? []).map((s) => ({ kind: 'command' as const, title: s.title, where: s.where?.length ? s.where : ['file-menu'] })),
    ...(c.previews ?? []).map((p) => ({ kind: 'preview' as const, title: p.title || p.extensions.map((e) => `.${e}`).join(', ') })),
  ];
}

/** The catalogue's older "adds" lines ("Workflow step “Clear cache”") as features. */
export function featuresFromAdds(adds: string[] | undefined): PluginFeature[] {
  const out: PluginFeature[] = [];
  for (const line of adds ?? []) {
    const quoted = /“(.+)”/.exec(line)?.[1];
    let m: RegExpExecArray | null;
    if ((m = /^Workflow step “(.+)”$/.exec(line))) out.push({ kind: 'step', title: m[1] });
    else if ((m = /^Panel “(.+)”$/.exec(line))) out.push({ kind: 'panel', title: m[1] });
    else if ((m = /^“(.+)” in the right-click menu$/.exec(line))) out.push({ kind: 'command', title: m[1], where: ['file-menu'] });
    else if ((m = /^“(.+)” in the command palette$/.exec(line))) out.push({ kind: 'command', title: m[1], where: ['palette'] });
    else if ((m = /^Add (.+) connections$/.exec(line))) out.push({ kind: 'protocol', title: m[1] });
    else if ((m = /^Previews of (.+) files$/.exec(line))) out.push({ kind: 'preview', title: m[1] });
    else if (line.trim()) out.push({ kind: 'command', title: quoted ?? line.trim() });
  }
  return out;
}

/** How the dialogs group features: right-click items apart from commands. */
export type FeatureGroupKind = 'step' | 'panel' | 'menu' | 'command' | 'protocol' | 'preview';

export interface FeatureGroup {
  kind: FeatureGroupKind;
  /** "workflow steps", "panel", … for its count. */
  label: string;
  /** "Workflow steps", "Panels", … as a heading. */
  title: string;
  items: string[];
}

const GROUP_WORDS: Record<FeatureGroupKind, [one: string, many: string, title: string]> = {
  step: ['workflow step', 'workflow steps', 'Workflow steps'],
  panel: ['panel', 'panels', 'Panels'],
  menu: ['right-click item', 'right-click items', 'Right-click menu'],
  command: ['command', 'commands', 'Command palette'],
  protocol: ['connection type', 'connection types', 'Connection types'],
  preview: ['file preview', 'file previews', 'File previews'],
};
const GROUP_ORDER: FeatureGroupKind[] = ['step', 'panel', 'menu', 'command', 'protocol', 'preview'];

export function groupOf(f: PluginFeature): FeatureGroupKind {
  if (f.kind !== 'command') return f.kind;
  return (f.where ?? ['file-menu']).includes('file-menu') ? 'menu' : 'command';
}

/** Features in groups, in a fixed order; empty groups left out. */
export function groupFeatures(list: PluginFeature[]): FeatureGroup[] {
  return GROUP_ORDER.map((kind) => {
    const items = list.filter((f) => groupOf(f) === kind).map((f) => f.title);
    const [one, many, title] = GROUP_WORDS[kind];
    return { kind, label: items.length === 1 ? one : many, title, items };
  }).filter((g) => g.items.length > 0);
}

/** "10 workflow steps, a panel, 2 right-click items and a command". */
export function featureSentence(list: PluginFeature[]): string {
  const parts = groupFeatures(list).map((g) => (g.items.length === 1 ? `${/^[aeiou]/.test(g.label) ? 'an' : 'a'} ${g.label}` : `${g.items.length} ${g.label}`));
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const featureKey = (f: PluginFeature) => `${groupOf(f)}\u0000${f.title}`;

/** What an update adds and takes away. */
export function diffFeatures(before: PluginFeature[], after: PluginFeature[]): { added: PluginFeature[]; removed: PluginFeature[] } {
  const had = new Set(before.map(featureKey));
  const has = new Set(after.map(featureKey));
  return { added: after.filter((f) => !had.has(featureKey(f))), removed: before.filter((f) => !has.has(featureKey(f))) };
}

/** Permissions that let a plugin change things or run things: marked "Higher risk". */
export const HIGHER_RISK: ReadonlySet<Permission> = new Set<Permission>(['ssh', 'programs', 'files:write', 'database', 'sockets']);

/** An update's permissions: those new since the installed copy, and those it already had. */
export function diffPermissions(installed: string[] | undefined, next: string[] | undefined): { added: Permission[]; kept: Permission[] } {
  const had = new Set(declaredPermissions({ permissions: installed ?? [] }));
  const all = declaredPermissions({ permissions: next ?? [] });
  return { added: all.filter((p) => !had.has(p)), kept: all.filter((p) => had.has(p)) };
}

/** Its reasons for its permissions, only short text for permissions it asks for. */
export function permissionReasons(reasons: unknown, permissions: string[] | undefined): Partial<Record<Permission, string>> {
  const out: Partial<Record<Permission, string>> = {};
  if (!reasons || typeof reasons !== 'object') return out;
  for (const p of declaredPermissions({ permissions: permissions ?? [] })) {
    const why = (reasons as Record<string, unknown>)[p];
    if (typeof why === 'string' && why.trim()) out[p] = why.trim().slice(0, 200);
  }
  return out;
}

const plain = (s: string) =>
  s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * What changed in `version`, from a CHANGELOG.md: the top-level points of its "## <version>" section, at most
 * 6; a point's leading **bold words** are its title. As the catalogue's "changes" (scripts/catalogue.mjs).
 */
export function changesOf(md: string | null | undefined, version: string): PluginChange[] {
  const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
  const heading = new RegExp(`^##\\s+v?${version.replace(/[.+]/g, (c) => `\\${c}`)}(?![\\w.])`);
  const at = lines.findIndex((l) => heading.test(l.trim()));
  if (at < 0) return [];
  const points: string[] = [];
  let nested = false;
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const top = /^[-*]\s+(.*)$/.exec(line);
    if (top) {
      points.push(top[1]);
      nested = false;
    } else if (/^\s+[-*]\s/.test(line)) nested = true;
    else if (/^\s+\S/.test(line) && points.length && !nested) points[points.length - 1] += ` ${line.trim()}`;
  }
  return points
    .slice(0, 6)
    .map((point) => {
      const bold = /^\*\*(.+?)\*\*(.*)$/.exec(point);
      const title = bold ? plain(bold[1]).replace(/[:.]$/, '') : '';
      let text = plain(bold ? bold[2] : point).replace(/^[\s,.:;–—-]+/, '');
      text = text.charAt(0).toUpperCase() + text.slice(1);
      if (text.length > 220) text = `${text.slice(0, 217).replace(/[\s,;:]+\S*$/, '')}…`;
      return { title, text };
    })
    .filter((c) => c.title || c.text);
}

/** The catalogue's "changes", cleaned: at most 6 points of short text. */
export function cleanChanges(raw: unknown): PluginChange[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 6)
    .map((c) => ({ title: typeof c?.title === 'string' ? c.title.slice(0, 120) : '', text: typeof c?.text === 'string' ? c.text.slice(0, 240) : '' }))
    .filter((c) => c.title || c.text);
}

/** "1.2 MB", "214 KB". */
export function formatSize(bytes: number | null | undefined): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
