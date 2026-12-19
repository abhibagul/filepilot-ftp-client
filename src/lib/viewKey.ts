import { useConnectionStore } from '../stores/connectionStore';

/**
 * What view settings (such as hidden files) are remembered under: the saved
 * connection, or the host for a quick connection, or "local" for this
 * computer. Connection ids change every time, so they are not used.
 */
export function viewKeyFor(connId: string | null | undefined): string {
  if (!connId || connId === 'local') return 'local';
  const s = useConnectionStore.getState().sessions[connId];
  if (s?.profileId) return `p:${s.profileId}`;
  return `h:${s?.info.host ?? connId}`;
}
