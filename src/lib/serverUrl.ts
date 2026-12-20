/**
 * Server links: sftp://user@host:2222/var/www, ftp://, ftps:// (TLS from the
 * start, port 990) and ftpes:// (TLS after connecting, port 21), as
 * FileZilla and WinSCP write them. ssh:// and scp:// mean SFTP.
 */
import type { ConnectionProfile } from '../types/connection';

export interface ServerUrl {
  mode: 'sftp' | 'ftp' | 'ftps';
  ftpsMode?: 'explicit' | 'implicit';
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** Folder to open (decoded), if the link names one. */
  path?: string;
}

const SCHEMES: Record<string, { mode: ServerUrl['mode']; port: number; ftpsMode?: 'explicit' | 'implicit' }> = {
  sftp: { mode: 'sftp', port: 22 },
  ssh: { mode: 'sftp', port: 22 },
  scp: { mode: 'sftp', port: 22 },
  ftp: { mode: 'ftp', port: 21 },
  ftps: { mode: 'ftps', port: 990, ftpsMode: 'implicit' },
  ftpes: { mode: 'ftps', port: 21, ftpsMode: 'explicit' },
};

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Read a server link; null for anything else (a plain host name included). */
export function parseServerUrl(text: string): ServerUrl | null {
  if (typeof text !== 'string') return null;
  const m = /^([a-z]+):\/\/(?:([^@/]*)@)?(\[[^\]]+\]|[^:/?#]+)(?::(\d{1,5}))?(\/[^?#]*)?/i.exec(text.trim());
  if (!m) return null;
  const scheme = SCHEMES[m[1].toLowerCase()];
  if (!scheme) return null;
  const [, , auth, rawHost, rawPort, rawPath] = m;
  const host = rawHost.replace(/^\[|\]$/g, '');
  if (!host) return null;
  const port = rawPort ? Number(rawPort) : scheme.port;
  if (!(port > 0 && port < 65536)) return null;
  let username: string | undefined;
  let password: string | undefined;
  if (auth) {
    // WinSCP adds ";fingerprint=…" to the user part: not part of the name.
    const [user, pass] = auth.split(/:(.*)/s);
    username = decode(user.split(';')[0]) || undefined;
    password = pass !== undefined ? decode(pass) : undefined;
  }
  const path = rawPath && rawPath !== '/' ? decode(rawPath) : undefined;
  return { mode: scheme.mode, ftpsMode: scheme.ftpsMode, host, port, username, password, path };
}

/** A saved connection for the same server and user, if there is one. */
export function matchingProfile(url: ServerUrl, profiles: ConnectionProfile[]): ConnectionProfile | undefined {
  const defaultPort = url.mode === 'sftp' ? 22 : url.ftpsMode === 'implicit' ? 990 : 21;
  return profiles.find(
    (p) =>
      p.protocol === url.mode &&
      p.host.toLowerCase() === url.host.toLowerCase() &&
      (p.port ?? defaultPort) === url.port &&
      (!url.username || p.username === url.username)
  );
}
