import { useState } from 'react';
import { Server, Copy, Trash2, X, Pencil, Star, ShieldAlert, StickyNote, Waypoints } from 'lucide-react';
import { routeFor, useRouteStore } from '../../../stores/routeStore';
import { useConnectionStore } from '../../../stores/connectionStore';
import { useBookmarkStore, type PinnedItem } from '../../../stores/bookmarkStore';
import { useModalStore } from '../../../stores/modalStore';
import { useToastStore } from '../../../stores/toastStore';
import type { ConnectionProfile } from '../../../types/connection';
import * as api from '../../../lib/tauri-api';
import { openProfile } from '../../../lib/openProfile';
import { ConnectCancelled } from '../../../lib/profilePassword';
import { isFavorite, isProduction, labelColor } from '../../../lib/connectionMeta';
import { setFavorite } from '../../../lib/profileActions';

export const PROFILE_DRAG_TYPE = 'application/x-filepilot-profile';

/** Open a saved connection, reporting failures (but not a cancelled password prompt). */
export async function openWithToast(profile: ConnectionProfile, path?: string): Promise<void> {
  try {
    await openProfile(profile, path);
  } catch (e) {
    if (e instanceof ConnectCancelled) return;
    useToastStore.getState().addToast(`Could not connect to ${profile.name}: ${e}`, 'error', 10000);
  }
}

export function ProfileItem({
  profile,
  isActive,
  onPinClick,
  isSuspended,
  onMenu,
}: {
  profile: ConnectionProfile;
  isActive: boolean;
  onPinClick: (pin: PinnedItem) => void;
  isSuspended?: boolean;
  /** Right-click menu (regular connections only). */
  onMenu?: (e: React.MouseEvent, profile: ConnectionProfile) => void;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const deleteProfile = useConnectionStore((s) => s.deleteProfile);
  const loadProfiles = useConnectionStore((s) => s.loadProfiles);
  const pinnedItems = useBookmarkStore((s) => s.pinnedItems);
  const unpinItem = useBookmarkStore((s) => s.unpinItem);
  const confirm = useModalStore((s) => s.confirm);

  const isEnterprise = profile.tags.includes('enterprise');
  const favorite = isFavorite(profile);
  const production = isProduction(profile);
  // Connects through a plugin's route (Tor).
  const route = useRouteStore((s) => routeFor(profile.id, s.routes));
  const color = labelColor(profile) || (production ? '#ef4444' : undefined);
  const profilePins = pinnedItems.filter((p) => !p.isLocal && (p.connectionId === profile.id || p.host === profile.host));

  const handleClick = async () => {
    if (isSuspended) {
      useToastStore.getState().addToast('Connection blocked: this corporate integration is suspended by your administrator.', 'error', 8000);
      return;
    }
    setIsExpanded(!isExpanded);
    // Collapsing the bookmark list of the server already shown: nothing to do.
    if (isActive && isExpanded) return;
    await openWithToast(profile);
  };

  const handleDuplicate = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.duplicateProfile(profile.id);
      await loadProfiles();
    } catch (err) {
      useToastStore.getState().addToast('Failed to duplicate profile: ' + err, 'error', 6000);
    }
  };

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (await confirm('Delete Connection Profile', `Are you sure you want to delete connection profile "${profile.name}"?`)) {
      try {
        await deleteProfile(profile.id);
      } catch (err) {
        useToastStore.getState().addToast('Failed to delete profile: ' + err, 'error', 6000);
      }
    }
  };

  const toggleFavorite = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await setFavorite(profile, !favorite).catch((err) =>
      useToastStore.getState().addToast('Could not change the favourite: ' + err, 'error', 6000)
    );
  };

  return (
    <div className="space-y-0.5">
      <div
        onClick={handleClick}
        onContextMenu={
          onMenu && !isEnterprise
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onMenu(e, profile);
              }
            : undefined
        }
        draggable={!isEnterprise}
        onDragStart={(e) => {
          e.dataTransfer.setData(PROFILE_DRAG_TYPE, profile.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        title={production ? `${profile.name} — production server` : undefined}
        className={`relative flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-left
                    transition-all duration-100 group cursor-pointer
                    ${isSuspended ? 'opacity-50 grayscale cursor-not-allowed bg-surface-3/50' : ''}
                    ${isActive
                      ? 'bg-brand-600/15 text-brand-400 border border-brand-500/20'
                      : 'hover:bg-surface-hover text-text-secondary hover:text-text-primary border border-transparent'
                    }`}
      >
        {color && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full" style={{ background: color }} />}
        <Server
          size={13}
          style={color ? { color } : undefined}
          className={isActive ? 'text-brand-400 shrink-0' : 'text-text-muted group-hover:text-text-secondary shrink-0'}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 justify-between">
            <span className="text-xs font-semibold truncate">{profile.name}</span>
            <div className="flex items-center gap-1 shrink-0">
              {production && (
                <span className="inline-flex items-center gap-0.5 px-1 rounded bg-accent-red/15 text-accent-red text-[10px] font-bold uppercase tracking-wider">
                  <ShieldAlert size={9} /> Prod
                </span>
              )}
              {route && (
                <span
                  className="inline-flex items-center gap-0.5 px-1 rounded bg-violet-500/15 text-violet-300 text-[10px] font-bold"
                  title={`Connects through ${route.label}: servers see its address, not yours`}
                >
                  <Waypoints size={9} aria-hidden /> {route.label}
                </span>
              )}
              {isEnterprise && (
                <span className={`px-1 py-0.5 rounded font-bold text-[11px] uppercase tracking-wider shrink-0
                                  ${isSuspended ? 'bg-accent-red/20 text-accent-red' : 'bg-brand-600/20 text-brand-400'}`}>
                  {isSuspended ? 'Access Suspended by Admin' : 'Org'}
                </span>
              )}
              {profile.options?.ui_notes && (
                <span title={profile.options.ui_notes} aria-label="Has notes" className="text-text-muted group-hover:hidden">
                  <StickyNote size={10} />
                </span>
              )}
              {favorite && <Star size={10} className="text-amber-400 fill-amber-400 group-hover:hidden" aria-label="Favourite" />}
              {profilePins.length > 0 && (
                <span className="text-[11px] text-text-muted font-mono font-semibold" title="Pinned folders">
                  ({profilePins.length})
                </span>
              )}
            </div>
          </div>
          <div className="text-[11px] text-text-muted truncate mt-0.5">
            {profile.options?.provider_label || profile.protocol.toUpperCase()} · {profile.host}
          </div>
        </div>

        {/* Hover actions */}
        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          {!isEnterprise && (
            <>
              <button
                onClick={toggleFavorite}
                title={favorite ? 'Remove from favourites' : 'Add to favourites'}
                aria-label={favorite ? `Remove ${profile.name} from favourites` : `Add ${profile.name} to favourites`}
                aria-pressed={favorite}
                className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-amber-400 transition-colors border-none bg-transparent cursor-pointer"
              >
                <Star size={11} className={favorite ? 'text-amber-400 fill-amber-400' : ''} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: profile.id }));
                }}
                title="Edit connection"
                aria-label={`Edit ${profile.name}`}
                className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
              >
                <Pencil size={11} />
              </button>
            </>
          )}
          <button
            onClick={handleDuplicate}
            title="Duplicate connection profile"
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-brand-400 transition-colors border-none bg-transparent cursor-pointer"
          >
            <Copy size={11} />
          </button>
          <button
            onClick={handleDelete}
            title="Delete connection profile"
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer"
          >
            <Trash2 size={11} />
          </button>
        </div>

        {isActive && (
          <div className="w-1.5 h-1.5 rounded-full bg-accent-green shrink-0 animate-pulse group-hover:hidden" />
        )}
      </div>

      {isExpanded && (
        <div className="space-y-0.5 mt-0.5 border-l border-border/30 ml-3.5 pl-2 animate-fade-in text-left">
          {profile.options?.ui_notes && (
            <p className="px-2 py-1 text-[11px] text-text-secondary whitespace-pre-wrap break-words bg-surface-2 rounded">{profile.options.ui_notes}</p>
          )}
          {profilePins.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-text-muted italic">No remote pinned folders</div>
          ) : (
            profilePins.map((pin) => (
              <div
                key={pin.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onPinClick(pin);
                }}
                className="flex items-center justify-between w-full px-2 py-1 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary text-[11px] group cursor-pointer transition-colors"
              >
                <span className="truncate font-semibold flex-1 py-0.5">{pin.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    unpinItem(pin.id);
                  }}
                  className="hidden group-hover:block p-0.5 rounded text-text-muted hover:text-accent-red transition-colors border-none bg-transparent cursor-pointer"
                  title="Remove Bookmark"
                >
                  <X size={10} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
