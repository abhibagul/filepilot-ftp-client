import { useState } from 'react';
import { Plug, Server, Cloud, Loader2, ArrowRight } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { openProfile } from '../../lib/openProfile';
import type { ConnectionProfile } from '../../types/connection';

const SERVER_PROTOCOLS = new Set(['sftp', 'ftp', 'ftps', 'webdav']);

/** What the remote pane shows before it is connected to anything. */
export function NotConnected() {
  const profiles = useConnectionStore((s) => s.profiles);
  const isConnecting = useConnectionStore((s) => s.isConnecting);
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (p: ConnectionProfile) => {
    setOpening(p.id);
    try {
      await openProfile(p);
    } catch (err) {
      useToastStore.getState().addToast(`Could not connect to ${p.name}: ${err}`, 'error', 8000);
    } finally {
      setOpening(null);
    }
  };

  const recent = profiles.slice(0, 6);

  return (
    <div className="flex-1 flex items-center justify-center p-6 overflow-auto">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-3 w-11 h-11 rounded-full bg-brand-500/10 text-brand-400 flex items-center justify-center">
          <Plug size={20} />
        </div>
        <h3 className="text-sm font-semibold text-text-primary">Not connected</h3>
        <p className="mt-1 text-xs text-text-secondary">
          Connect to a server or cloud storage to browse it here.
        </p>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('open-connection-modal'))}
          className="mt-4 inline-flex items-center gap-1.5 px-4 h-8 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer"
        >
          New connection
        </button>

        {recent.length > 0 && (
          <div className="mt-6 text-left">
            <div className="px-1 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Saved connections
            </div>
            <ul className="rounded-lg border border-border overflow-hidden divide-y divide-border">
              {recent.map((p) => {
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
                        <Server size={14} className="text-text-muted shrink-0" />
                      ) : (
                        <Cloud size={14} className="text-text-muted shrink-0" />
                      )}
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-xs font-medium text-text-primary">{p.name}</span>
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
