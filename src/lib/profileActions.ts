/**
 * Changes to saved connections from the sidebar: favourite, colour,
 * production guard, groups, and testing several connections at once.
 */
import type { ConnectionProfile } from '../types/connection';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { withFavorite, withOption } from './connectionMeta';
import { isPasswordRejected, needsPassword } from './profilePassword';

async function save(profiles: ConnectionProfile[]): Promise<void> {
  for (const p of profiles) await api.updateProfile(p);
  await useConnectionStore.getState().loadProfiles();
}

export const setFavorite = (p: ConnectionProfile, on: boolean) => save([withFavorite(p, on)]);
export const setColor = (p: ConnectionProfile, color: string) => save([withOption(p, 'ui_color', color || undefined)]);
export const setProduction = (p: ConnectionProfile, on: boolean) =>
  save([withOption(p, 'ui_production', on ? 'true' : undefined)]);

/** Put connections in a group ("" or undefined: no group). */
export function moveToGroup(profiles: ConnectionProfile[], group: string | undefined): Promise<void> {
  const folder = group?.trim().replace(/\/+$/, '') || undefined;
  return save(profiles.filter((p) => (p.folder || undefined) !== folder).map((p) => ({ ...p, folder })));
}

const inGroup = (p: ConnectionProfile, group: string) => p.folder === group || !!p.folder?.startsWith(group + '/');

/** Rename a group (and its sub-groups). */
export function renameGroup(all: ConnectionProfile[], from: string, to: string): Promise<void> {
  const target = to.trim().replace(/\/+$/, '');
  if (!target || target === from) return Promise.resolve();
  return save(all.filter((p) => inGroup(p, from)).map((p) => ({ ...p, folder: target + p.folder!.slice(from.length) })));
}

/** Remove a group; its connections stay, without a group. */
export function ungroup(all: ConnectionProfile[], group: string): Promise<void> {
  return save(all.filter((p) => inGroup(p, group)).map((p) => ({ ...p, folder: undefined })));
}

export function profilesInGroup(all: ConnectionProfile[], group: string): ConnectionProfile[] {
  return all.filter((p) => inGroup(p, group));
}

// ── Testing connections ─────────────────────────────────────────────────

export type TestStatus = 'pending' | 'ok' | 'no_password' | 'bad_password' | 'unreachable' | 'failed';

export interface TestResult {
  status: TestStatus;
  message?: string;
}

function classify(error: unknown): TestResult {
  const message = String(error).replace(/^Error:\s*/, '');
  if (isPasswordRejected(error)) return { status: 'bad_password', message };
  if (/timed? ?out|refused|unreachable|resolve|dns|no such host|network|could not connect|connection reset/i.test(message)) {
    return { status: 'unreachable', message };
  }
  return { status: 'failed', message };
}

/** Test one saved connection without opening it in a pane. */
export async function testProfile(p: ConnectionProfile, password?: string): Promise<TestResult> {
  if (!password && needsPassword(p)) return { status: 'no_password' };
  try {
    await api.testConnection({
      protocol: p.protocol,
      host: p.host,
      port: p.port,
      username: p.username,
      password: password ?? (p.credential_id || undefined),
      options: p.options,
      profile_id: p.id,
    });
    return { status: 'ok' };
  } catch (e) {
    return classify(e);
  }
}

/** Test several connections, a few at a time; `onResult` reports each. */
export async function testProfiles(
  profiles: ConnectionProfile[],
  onResult: (id: string, r: TestResult) => void,
  parallel = 3
): Promise<void> {
  const queue = [...profiles];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      onResult(p.id, { status: 'pending' });
      onResult(p.id, await testProfile(p));
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
}
