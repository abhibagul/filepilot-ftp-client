/**
 * Saved connections without a usable password: ask for it when connecting
 * (instead of failing with a login error) and, if the user wants, save it.
 */
import type { ConnectionProfile } from '../types/connection';
import * as api from './tauri-api';
import { usePasswordPromptStore } from '../stores/passwordPromptStore';

/** Protocols that log in with a user name and password. */
const PASSWORD_PROTOCOLS = new Set(['ftp', 'ftps', 'sftp', 'webdav']);

function usesPassword(p: ConnectionProfile): boolean {
  if (!PASSWORD_PROTOCOLS.has(p.protocol)) return false;
  if (p.protocol === 'sftp' && (p.options?.private_key || p.options?.private_key_path)) return false;
  if ((p.username || '').trim().toLowerCase() === 'anonymous') return false;
  return true;
}

/** True when connecting would need a password the profile does not have. */
export function needsPassword(p: ConnectionProfile): boolean {
  return usesPassword(p) && !p.credential_id;
}

/** True for "the server rejected the user name or password" errors (not key,
 *  host key or network problems). */
export function isPasswordRejected(error: unknown): boolean {
  const m = String(error);
  if (/Authentication failed/i.test(m)) return !/\b(key|bastion|host key)\b/i.test(m);
  return /\b530\b|login incorrect|401 unauthorized|access denied/i.test(m);
}

export class ConnectCancelled extends Error {
  constructor() {
    super('Connection cancelled.');
  }
}

function account(p: ConnectionProfile): string {
  const host = p.host.replace(/^https?:\/\//, '').split('/')[0];
  return p.username ? `${p.username} @ ${host}` : host;
}

/**
 * Run `attempt` (a connect) with the profile's password, asking for it first
 * when there is none, and again (up to twice) when the server rejects it.
 * `attempt` gets the typed password, or undefined to use the saved one.
 */
export async function withPasswordPrompt<T>(
  profile: ConnectionProfile,
  attempt: (password: string | undefined) => Promise<T>,
  onSaved?: () => void | Promise<void>
): Promise<T> {
  const ask = usePasswordPromptStore.getState().ask;
  let typed: string | undefined;
  let remember = false;

  if (needsPassword(profile)) {
    const answer = await ask({
      title: `Connect to ${profile.name}`,
      message: 'No password is saved for this connection.',
      account: account(profile),
      rejected: false,
    });
    if (!answer) throw new ConnectCancelled();
    typed = answer.password;
    remember = answer.remember;
  }

  for (let retries = 0; ; retries++) {
    try {
      const result = await attempt(typed);
      if (typed !== undefined && remember) {
        try {
          await api.updateProfile(profile, typed);
          await onSaved?.();
        } catch {
          // Connected anyway; the password is just not remembered.
        }
      }
      return result;
    } catch (error) {
      if (retries >= 2 || !usesPassword(profile) || !isPasswordRejected(error)) throw error;
      const answer = await ask({
        title: `Connect to ${profile.name}`,
        message: 'The server did not accept the password. Enter it again.',
        account: account(profile),
        rejected: true,
      });
      if (!answer) throw error;
      typed = answer.password;
      remember = answer.remember;
    }
  }
}
