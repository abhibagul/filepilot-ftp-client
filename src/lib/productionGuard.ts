/**
 * Connections marked "production server" ask before files there are deleted,
 * overwritten, renamed or moved.
 */
import type { ConnectionProfile } from '../types/connection';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { isProduction } from './connectionMeta';
import { setRenameGuard } from './tauri-api';

/** The saved connection of an open connection, if it is a production server. */
export function productionProfile(connectionId: string | null | undefined): ConnectionProfile | null {
  if (!connectionId) return null;
  const cs = useConnectionStore.getState();
  const profileId = cs.sessions[connectionId]?.profileId;
  const profile = profileId ? cs.profiles.find((p) => p.id === profileId) : undefined;
  return profile && isProduction(profile) ? profile : null;
}

/** Text added to a confirmation on a production server, or "". */
export function productionWarning(connectionId: string | null | undefined): string {
  const p = productionProfile(connectionId);
  return p ? `\n\n⚠ “${p.name}” is a PRODUCTION server.` : '';
}

// One "yes" covers the rest of a batch (renaming 30 files asks once).
const approvedUntil = new Map<string, number>();
const BATCH_MS = 15_000;

/** Ask once per batch before `action` ("rename", "move", "overwrite") on a
 *  production server. True when allowed (or not a production server). */
export async function guardProduction(connectionId: string | null | undefined, action: string, detail: string): Promise<boolean> {
  const p = productionProfile(connectionId);
  if (!p) return true;
  const key = `${connectionId}:${action}`;
  if ((approvedUntil.get(key) || 0) > Date.now()) return true;
  const ok = await useModalStore
    .getState()
    .confirm(`Production server: ${p.name}`, `${detail}\n\n⚠ “${p.name}” is marked as a production server. Continue?`, {
      danger: true,
      confirmLabel: `Yes, ${action}`,
    });
  if (ok) approvedUntil.set(key, Date.now() + BATCH_MS);
  return ok;
}

/** Rename/move on a production server asks first (installed once at start). */
export function installProductionGuard(): void {
  setRenameGuard(async (connectionId, oldPath, newPath) => {
    const sameFolder = oldPath.replace(/[^/]*$/, '') === newPath.replace(/[^/]*$/, '');
    const verb = sameFolder ? 'rename' : 'move';
    return guardProduction(connectionId, verb, `${sameFolder ? 'Rename' : 'Move'} “${oldPath}” to “${newPath}”.`);
  });
}
