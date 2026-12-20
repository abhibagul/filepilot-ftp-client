import { useMemo, useState } from 'react';
import {
  FolderInput,
  FolderOutput,
  Folder,
  FolderOpen,
  ChevronDown,
  ChevronRight,
  Search,
  Star,
  Play,
  Pencil,
  ShieldAlert,
  Activity,
  FolderPlus,
  FolderMinus,
  Copy,
  Trash2,
  ClipboardCopy,
  MoreHorizontal,
  KeyRound,
} from 'lucide-react';
import { useConnectionStore } from '../../../stores/connectionStore';
import { useModalStore } from '../../../stores/modalStore';
import { useToastStore } from '../../../stores/toastStore';
import type { PinnedItem } from '../../../stores/bookmarkStore';
import type { ConnectionProfile } from '../../../types/connection';
import * as api from '../../../lib/tauri-api';
import { LABEL_COLORS, isFavorite, isProduction, labelColor } from '../../../lib/connectionMeta';
import {
  moveToGroup,
  profilesInGroup,
  renameGroup,
  setColor,
  setFavorite,
  setProduction,
  ungroup,
} from '../../../lib/profileActions';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { ProfileItem, PROFILE_DRAG_TYPE, openWithToast } from './ProfileItem';
import { useConnectionTestStore } from './ConnectionTestDialog';
import { useKeySetupStore } from '../../connection/SshKeySetupDialog';

const COLLAPSED_KEY = 'filepilot_collapsed_folders';
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

interface Props {
  onConnect: () => void;
  onPinClick: (pin: PinnedItem) => void;
  onImportBackup: () => void;
  onExportBackup: () => void;
}

export function SavedConnections({ onConnect, onPinClick, onImportBackup, onExportBackup }: Props) {
  const profiles = useConnectionStore((s) => s.profiles);
  const activeProfileId = useConnectionStore((s) => s.activeProfileId);
  const { prompt, confirm } = useModalStore();
  const toast = useToastStore((s) => s.addToast);

  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '{}');
    } catch {
      return {};
    }
  });
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      return next;
    });

  const regular = useMemo(() => profiles.filter((p) => !p.tags?.includes('enterprise')), [profiles]);
  const groupNames = useMemo(
    () => Array.from(new Set(regular.map((p) => p.folder?.trim()).filter((f): f is string => !!f))).sort(byName),
    [regular]
  );

  const fail = (what: string) => (err: unknown) => toast(`${what}: ${err}`, 'error', 8000);

  // ── Menus ─────────────────────────────────────────────────────────────

  const askGroupName = async (title: string, current = '') => {
    const name = await prompt(title, 'Group name. Use "/" for a sub-group, e.g. Clients/Acme.', current, 'Group name');
    return name === null ? null : name.trim();
  };

  const profileMenu = (e: React.MouseEvent, p: ConnectionProfile) => {
    const fav = isFavorite(p);
    const prod = isProduction(p);
    const items: MenuItem[] = [
      { kind: 'item', label: 'Connect', icon: <Play size={12} />, onSelect: () => openWithToast(p) },
      {
        kind: 'item',
        label: 'Edit…',
        icon: <Pencil size={12} />,
        onSelect: () => window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: p.id })),
      },
      {
        kind: 'item',
        label: fav ? 'Remove from favourites' : 'Add to favourites',
        icon: <Star size={12} className={fav ? 'fill-amber-400 text-amber-400' : ''} />,
        onSelect: () => setFavorite(p, !fav).catch(fail('Could not change the favourite')),
      },
      { kind: 'separator' },
      { kind: 'header', label: 'Move to group' },
      ...groupNames
        .filter((g) => g !== p.folder)
        .slice(0, 8)
        .map<MenuItem>((g) => ({
          kind: 'item',
          label: g,
          icon: <Folder size={12} />,
          onSelect: () => moveToGroup([p], g).catch(fail('Could not move the connection')),
        })),
      {
        kind: 'item',
        label: 'New group…',
        icon: <FolderPlus size={12} />,
        onSelect: async () => {
          const name = await askGroupName(`Move “${p.name}” to a new group`);
          if (name) await moveToGroup([p], name).catch(fail('Could not move the connection'));
        },
      },
      ...(p.folder
        ? [
            {
              kind: 'item',
              label: 'Remove from group',
              icon: <FolderMinus size={12} />,
              onSelect: () => moveToGroup([p], undefined).catch(fail('Could not move the connection')),
            } as MenuItem,
          ]
        : []),
      { kind: 'separator' },
      {
        kind: 'custom',
        render: (close) => (
          <div className="px-3 py-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1">Colour</div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => {
                  close();
                  setColor(p, '').catch(fail('Could not change the colour'));
                }}
                className="h-4 px-1.5 rounded-full border border-border text-[10px] text-text-muted bg-transparent cursor-pointer"
              >
                None
              </button>
              {LABEL_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  title={c.label}
                  aria-label={`Colour ${c.label}`}
                  onClick={() => {
                    close();
                    setColor(p, c.id).catch(fail('Could not change the colour'));
                  }}
                  className={`w-4 h-4 rounded-full cursor-pointer border-2 ${p.options?.ui_color === c.id ? 'border-text-primary' : 'border-transparent'}`}
                  style={{ background: c.hex }}
                />
              ))}
            </div>
          </div>
        ),
      },
      {
        kind: 'item',
        label: prod ? 'Unmark production server' : 'Mark as production server',
        icon: <ShieldAlert size={12} className="text-accent-red" />,
        checked: prod,
        onSelect: () => setProduction(p, !prod).catch(fail('Could not change the connection')),
      },
      { kind: 'separator' },
      ...(p.protocol === 'sftp'
        ? [
            {
              kind: 'item',
              label: p.options?.private_key_path || p.options?.private_key ? 'Set up key login again…' : 'Set up key login…',
              icon: <KeyRound size={12} />,
              onSelect: () => useKeySetupStore.getState().open(p),
            } as MenuItem,
          ]
        : []),
      {
        kind: 'item',
        label: 'Test connection',
        icon: <Activity size={12} />,
        onSelect: () => useConnectionTestStore.getState().open(p.name, [p]),
      },
      {
        kind: 'item',
        label: 'Copy address',
        icon: <ClipboardCopy size={12} />,
        onSelect: () => {
          const addr = `${p.protocol}://${p.username ? `${p.username}@` : ''}${p.host}${p.port ? `:${p.port}` : ''}`;
          navigator.clipboard.writeText(addr).then(() => toast('Address copied.', 'success', 2000));
        },
      },
      {
        kind: 'item',
        label: 'Duplicate',
        icon: <Copy size={12} />,
        onSelect: () =>
          api
            .duplicateProfile(p.id)
            .then(() => useConnectionStore.getState().loadProfiles())
            .catch(fail('Could not duplicate')),
      },
      {
        kind: 'item',
        label: 'Delete…',
        icon: <Trash2 size={12} />,
        danger: true,
        onSelect: async () => {
          if (await confirm('Delete connection', `Delete the saved connection “${p.name}”?`)) {
            await useConnectionStore.getState().deleteProfile(p.id).catch(fail('Could not delete'));
          }
        },
      },
    ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const groupMenu = (e: React.MouseEvent, group: string) => {
    const inGroup = profilesInGroup(regular, group);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          kind: 'item',
          label: `Test ${inGroup.length} connection${inGroup.length !== 1 ? 's' : ''}`,
          icon: <Activity size={12} />,
          onSelect: () => useConnectionTestStore.getState().open(group, inGroup),
        },
        {
          kind: 'item',
          label: 'Rename group…',
          icon: <Pencil size={12} />,
          onSelect: async () => {
            const name = await askGroupName('Rename group', group);
            if (name) await renameGroup(regular, group, name).catch(fail('Could not rename the group'));
          },
        },
        {
          kind: 'item',
          label: 'Remove group (keep connections)',
          icon: <FolderMinus size={12} />,
          onSelect: () => ungroup(regular, group).catch(fail('Could not remove the group')),
        },
      ],
    });
  };

  const headerMenu = (e: React.MouseEvent) =>
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          kind: 'item',
          label: regular.length === 1 ? 'Test the connection' : `Test all ${regular.length} connections`,
          icon: <Activity size={12} />,
          onSelect: () => useConnectionTestStore.getState().open('All connections', regular),
        },
        {
          kind: 'item',
          label: 'Expand all groups',
          icon: <FolderOpen size={12} />,
          onSelect: () => {
            setCollapsed({});
            localStorage.setItem(COLLAPSED_KEY, '{}');
          },
        },
        {
          kind: 'item',
          label: 'Collapse all groups',
          icon: <Folder size={12} />,
          onSelect: () => {
            const all = Object.fromEntries(['__favorites', ...groupNames].map((g) => [g, true]));
            setCollapsed(all);
            localStorage.setItem(COLLAPSED_KEY, JSON.stringify(all));
          },
        },
        { kind: 'separator' },
        { kind: 'item', label: 'Import encrypted backup…', icon: <FolderInput size={12} />, onSelect: onImportBackup },
        { kind: 'item', label: 'Export encrypted backup…', icon: <FolderOutput size={12} />, onSelect: onExportBackup },
      ],
    });

  // ── Drag and drop into groups ─────────────────────────────────────────

  const dropProps = (group: string | undefined) => {
    const key = group ?? '__none';
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(PROFILE_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropTarget !== key) setDropTarget(key);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget((t) => (t === key ? null : t));
      },
      onDrop: (e: React.DragEvent) => {
        const id = e.dataTransfer.getData(PROFILE_DRAG_TYPE);
        setDropTarget(null);
        setDragging(false);
        const p = regular.find((x) => x.id === id);
        if (!p) return;
        e.preventDefault();
        moveToGroup([p], group).catch(fail('Could not move the connection'));
      },
    };
  };

  // ── List ──────────────────────────────────────────────────────────────

  if (regular.length === 0) {
    return (
      <div className="space-y-1">
        <div className="px-2 py-1 text-left text-[11px] text-text-muted">
          No saved connections yet.{' '}
          <button type="button" onClick={onConnect} className="text-brand-400 hover:underline bg-transparent border-none cursor-pointer p-0 text-[11px]">
            Add one
          </button>
        </div>
      </div>
    );
  }

  // Every word must appear in the name, host, user, type, group or tags.
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;
  const matches = (p: ConnectionProfile) => {
    const hay = [p.name, p.host, p.username, p.protocol, p.folder, p.options?.provider_label, p.options?.ui_notes, ...(p.tags || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  };
  const filtered = regular.filter(matches).sort((a, b) => byName(a.name, b.name));
  const favorites = filtered.filter(isFavorite);
  const groups = new Map<string, ConnectionProfile[]>();
  for (const p of filtered) {
    const folder = p.folder?.trim() || '';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder)!.push(p);
  }
  const folderNames = Array.from(groups.keys())
    .filter(Boolean)
    .sort(byName);
  const ungrouped = groups.get('') || [];

  const item = (profile: ConnectionProfile) => (
    <div key={profile.id} onDragStart={() => setDragging(true)} onDragEnd={() => { setDragging(false); setDropTarget(null); }}>
      <ProfileItem profile={profile} isActive={activeProfileId === profile.id} onPinClick={onPinClick} onMenu={profileMenu} />
    </div>
  );

  const groupHeader = (key: string, label: React.ReactNode, count: number, opts: { group?: string; icon: React.ReactNode }) => {
    const isCollapsed = !searching && !!collapsed[key];
    const highlighted = opts.group !== undefined && dropTarget === opts.group;
    return (
      <button
        type="button"
        onClick={() => toggle(key)}
        onContextMenu={
          opts.group
            ? (e) => {
                e.preventDefault();
                groupMenu(e, opts.group!);
              }
            : undefined
        }
        aria-expanded={!isCollapsed}
        {...(opts.group !== undefined ? dropProps(opts.group) : {})}
        className={`flex items-center gap-1 w-full px-1.5 py-1 rounded text-left text-[11px] font-semibold border bg-transparent cursor-pointer transition-colors ${
          highlighted ? 'border-brand-500 bg-brand-500/10 text-brand-400' : 'border-transparent text-text-secondary hover:bg-surface-hover'
        }`}
      >
        {isCollapsed ? <ChevronRight size={11} className="shrink-0" /> : <ChevronDown size={11} className="shrink-0" />}
        {opts.icon}
        <span className="truncate">{label}</span>
        <span className="ml-auto text-text-muted font-normal">{count}</span>
      </button>
    );
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-[11px] font-semibold text-text-muted">
          {regular.length} saved{groupNames.length ? ` · ${groupNames.length} group${groupNames.length !== 1 ? 's' : ''}` : ''}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => useConnectionTestStore.getState().open('All connections', regular)}
            title="Test all connections"
            aria-label="Test all connections"
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
          >
            <Activity size={11} />
          </button>
          <button
            onClick={headerMenu}
            title="More"
            aria-label="More connection actions"
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors cursor-pointer border-none bg-transparent"
          >
            <MoreHorizontal size={11} />
          </button>
        </div>
      </div>

      {regular.length > 3 && (
        <div className="relative px-1">
          <Search size={11} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setQuery('');
              } else if (e.key === 'Enter' && filtered.length > 0) {
                openWithToast(filtered[0]);
              }
            }}
            placeholder={regular.length === 1 ? 'Search 1 connection' : `Search ${regular.length} connections`}
            aria-label="Search saved connections"
            className="w-full h-7 pl-6 pr-2 bg-surface-1 border border-border rounded-md text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
          />
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="text-[11px] text-text-muted px-2 py-1 text-left">No connections match “{query.trim()}”.</p>
      ) : (
        <div className="space-y-0.5">
          {favorites.length > 0 && !searching && (
            <div>
              {groupHeader('__favorites', 'Favourites', favorites.length, {
                icon: <Star size={11} className="shrink-0 text-amber-400 fill-amber-400" />,
              })}
              {!collapsed.__favorites && <div className="pl-2.5 space-y-0.5">{favorites.map(item)}</div>}
            </div>
          )}
          {folderNames.map((folder) => {
            const items = groups.get(folder)!;
            const isCollapsed = !searching && !!collapsed[folder];
            const color = items.length && items.every((p) => labelColor(p) === labelColor(items[0])) ? labelColor(items[0]) : undefined;
            return (
              <div key={`folder:${folder}`}>
                {groupHeader(folder, folder, items.length, {
                  group: folder,
                  icon: <Folder size={11} className="shrink-0 text-text-muted" style={color ? { color } : undefined} />,
                })}
                {!isCollapsed && <div className="pl-2.5 space-y-0.5">{items.map(item)}</div>}
              </div>
            );
          })}
          {folderNames.length > 0 && (ungrouped.length > 0 || dragging) && (
            <div
              {...dropProps(undefined)}
              className={`px-1.5 pt-1 text-[10px] uppercase tracking-wider font-semibold rounded border ${
                dropTarget === '__none' ? 'border-brand-500 bg-brand-500/10 text-brand-400' : 'border-transparent text-text-muted'
              }`}
            >
              {dragging ? 'Drop here for no group' : 'Not in a group'}
            </div>
          )}
          {ungrouped.map(item)}
          {regular.length > 1 && folderNames.length === 0 && !searching && (
            <p className="px-2 pt-1 text-[10px] text-text-muted text-left">Tip: right-click a connection to group, colour or favourite it.</p>
          )}
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
