import { useEffect, useState } from 'react';
import { Plug, Server, Cloud, Loader2, ArrowRight, Star, ShieldAlert } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { openProfile } from '../../lib/openProfile';
import { ConnectCancelled } from '../../lib/profilePassword';
import { isFavorite, isProduction, labelColor, recentIds } from '../../lib/connectionMeta';
import { useRestoreStore, resumePending } from '../../lib/sessionRestore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { RotateCcw } from 'lucide-react';
import type { ConnectionProfile } from '../../types/connection';

const SERVER_PROTOCOLS = new Set(['sftp', 'ftp', 'ftps', 'webdav']);

/** What the remote pane shows before it is connected to anything. */
export function NotConnected() {
  const profiles = useConnectionStore((s) => s.profiles);
  const isConnecting = useConnectionStore((s) => s.isConnecting);
  const [opening, setOpening] = useState<string | null>(null);
  const activeTabId = useFileSystemStore((s) => s.activeTabId);
  const pending = useRestoreStore((s) => s.pending[activeTabId]);
  const pendingProfile = pending ? profiles.find((p) => p.id === pending.profileId) : undefined;

  const open = async (p: ConnectionProfile) => {
    setOpening(p.id);
    try {
      await openProfile(p);
    } catch (err) {
      if (!(err instanceof ConnectCancelled)) {
        useToastStore.getState().addToast(`Could not connect to ${p.name}: ${err}`, 'error', 8000);
      }
    } finally {
      setOpening(null);
    }
  };

  // Favourites first, then the most recently used, then the rest.
  const [recent, setRecent] = useState(recentIds);
  useEffect(() => {
    const update = () => setRecent(recentIds());
    window.addEventListener('recent-connections-changed', update);
    return () => window.removeEventListener('recent-connections-changed', update);
  }, []);
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const usedRecently = recent.map((id) => byId.get(id)).filter((p): p is ConnectionProfile => !!p);
  const favorites = profiles.filter(isFavorite);
  const seen = new Set<string>();
  const shown = [...favorites, ...usedRecently, ...profiles]
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .slice(0, 8);
  const heading = usedRecently.length ? (favorites.length ? 'Favourites and recent' : 'Recent connections') : favorites.length ? 'Favourites' : 'Saved connections';

  return (
    <div className="flex-1 flex items-center-safe justify-center p-6 overflow-auto">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-3 w-11 h-11 rounded-full bg-brand-500/10 text-brand-400 flex items-center justify-center">
          <Plug size={20} />
        </div>
        <h3 className="text-sm font-semibold text-text-primary">Not connected</h3>
        <p className="mt-1 text-xs text-text-secondary">
          Connect to a server or cloud storage to browse it here.
        </p>
        {pendingProfile && (
          <button
            type="button"
            disabled={isConnecting}
            onClick={async () => {
              setOpening(pendingProfile.id);
              try {
                await resumePending(activeTabId);
              } catch (err) {
                if (!(err instanceof ConnectCancelled)) {
                  useToastStore.getState().addToast(`Could not connect to ${pendingProfile.name}: ${err}`, 'error', 8000);
                }
              } finally {
                setOpening(null);
              }
            }}
            className="mt-4 mr-2 inline-flex items-center gap-1.5 px-4 h-8 rounded-md border border-brand-500 text-brand-500 hover:bg-brand-500/10 text-xs font-semibold bg-transparent cursor-pointer"
          >
            {opening === pendingProfile.id ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
            Reconnect to {pendingProfile.name}
          </button>
        )}
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('open-connection-modal'))}
          className="mt-4 inline-flex items-center gap-1.5 px-4 h-8 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer"
        >
          New connection
        </button>

        {shown.length > 0 && (
          <div className="mt-6 text-left">
            <div className="px-1 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              {heading}
            </div>
            <ul className="rounded-lg border border-border overflow-hidden divide-y divide-border">
              {shown.map((p) => {
                const isServer = SERVER_PROTOCOLS.has(String(p.protocol).toLowerCase());
                const label = p.options?.provider_label || String(p.protocol).toUpperCase();
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={isConnecting}
                      onClick={() => open(p)}
                      className="group w-full flex items-center gap-2.5 px-3 py-2 text-left bg-surface-1 hover:bg-surface-hover border-none cursor-pointer disabled:cursor-wait"
                    >
                      {isServer ? (
                        <Server size={14} className="text-text-muted shrink-0" style={labelColor(p) ? { color: labelColor(p) } : undefined} />
                      ) : (
                        <Cloud size={14} className="text-text-muted shrink-0" style={labelColor(p) ? { color: labelColor(p) } : undefined} />
                      )}
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-1 truncate text-xs font-medium text-text-primary">
                          <span className="truncate">{p.name}</span>
                          {isFavorite(p) && <Star size={10} className="shrink-0 text-amber-400 fill-amber-400" />}
                          {isProduction(p) && <ShieldAlert size={10} className="shrink-0 text-accent-red" />}
                        </span>
                        <span className="block truncate text-[11px] text-text-muted">
                          {label} · {p.host}
                        </span>
                      </span>
                      {opening === p.id ? (
                        <Loader2 size={13} className="animate-spin text-brand-400 shrink-0" />
                      ) : (
                        <ArrowRight size={13} className="text-text-muted opacity-0 group-hover:opacity-100 shrink-0" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
