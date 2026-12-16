import { ShieldAlert } from 'lucide-react';
import { useConnectionStore } from '../../stores/connectionStore';
import { isProduction, labelColor } from '../../lib/connectionMeta';

/** A coloured line (colour label) or a red "production" strip above a pane
 *  showing a saved connection, so it is clear which server it is. */
export function PaneConnectionBanner({ connectionId }: { connectionId: string | null }) {
  const profile = useConnectionStore((s) => {
    const id = connectionId ? s.sessions[connectionId]?.profileId : null;
    return id ? s.profiles.find((p) => p.id === id) : undefined;
  });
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
