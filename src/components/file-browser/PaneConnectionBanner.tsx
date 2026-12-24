import { Info, Loader2, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { isProduction, labelColor } from '../../lib/connectionMeta';
import { usePluginConnections, runBannerAction } from '../../lib/pluginConnections';
import { sendConnectionAction } from '../../stores/pluginStore';

/** A coloured line (colour label) or a red "production" strip above a pane
 *  showing a saved connection, so it is clear which server it is; and the
 *  note a plugin connection shows (a container's files: what is kept). */
export function PaneConnectionBanner({ connectionId }: { connectionId: string | null }) {
  const profile = useConnectionStore((s) => {
    const id = connectionId ? s.sessions[connectionId]?.profileId : null;
    return id ? s.profiles.find((p) => p.id === id) : undefined;
  });
  const note = usePluginConnections((s) => (connectionId ? s.banners[connectionId] : undefined));
  const busy = usePluginConnections((s) => (connectionId ? s.busy[connectionId] : undefined));
  if (note && connectionId) {
    const warn = note.tone === 'warn';
    return (
      <div
        role="note"
        className={`flex items-start gap-2 px-3 py-1.5 text-[11.5px] leading-snug shrink-0 border-b ${
          warn ? 'bg-accent-amber/10 border-accent-amber/30 text-text-primary' : 'bg-brand/10 border-brand/25 text-text-primary'
        }`}
      >
        {warn ? <TriangleAlert size={13} className="mt-[1px] shrink-0 text-accent-amber" /> : <Info size={13} className="mt-[1px] shrink-0 text-brand" />}
        <span className="min-w-0 flex-1">{note.text}</span>
        {note.actions.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={!!busy}
            onClick={() => void runBannerAction(connectionId, a, sendConnectionAction)}
            className="shrink-0 inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-[1px] text-[11px] font-semibold hover:bg-surface-hover disabled:opacity-60"
          >
            {busy === a.id && <Loader2 size={11} className="animate-spin" />}
            {a.label}
          </button>
        ))}
      </div>
    );
  }
  if (!profile) return null;
  if (isProduction(profile)) {
    return (
      <div
        role="note"
        className="flex items-center gap-1.5 px-3 py-1 text-[11px] font-semibold text-white bg-red-600/90 shrink-0"
        title="Deleting, overwriting, renaming and moving files here ask first."
      >
        <ShieldAlert size={12} />
        PRODUCTION · {profile.name}
      </div>
    );
  }
  const color = labelColor(profile);
  return color ? <div aria-hidden className="h-[3px] shrink-0" style={{ background: color }} /> : null;
}
