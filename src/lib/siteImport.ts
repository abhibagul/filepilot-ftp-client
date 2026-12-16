/**
 * Import saved sites from other file transfer clients.
 *
 * Supported: FileZilla (sitemanager.xml / exported XML), WinSCP (WinSCP.ini
 * or a registry export), PuTTY and KiTTY (registry export), Cyberduck (.duck
 * bookmarks), SecureFX / SecureCRT (session .ini files) and CSV/TSV lists with
 * a header row. Each format is parsed by its own rules; nothing is guessed
 * from arbitrary text.
 */
import type { ConnectionProfile, Protocol } from '../types/connection';

/** A saved password still locked the way the other client stored it; the
 *  backend (unlock_imported_passwords) can unlock it, some only with the
 *  client's master password. */
export type LockedPassword =
  | { kind: 'filezilla'; pubkey: string; data: string }
  | { kind: 'winscp'; value: string }
  | { kind: 'securefx_v1'; value: string }
  | { kind: 'securefx_v2'; value: string }
  | { kind: 'cyberduck'; protocol: string; host: string; port?: number; user?: string };

export interface ImportedSite {
  /** Unique within one import batch. */
  key: string;
  name: string;
  folder?: string;
  /** null when the site uses something FilePilot cannot connect to. */
  protocol: Protocol | null;
  host: string;
  port?: number;
  username?: string;
  password?: string;
  /** Set while the saved password is still locked. */
  locked?: LockedPassword;
  /** Why unlocking failed: "needs_master_password", "wrong_master_password",
   *  "not_found" or "unreadable". */
  lockError?: string;
  options: Record<string, string>;
  /** Private key file to read when importing (SFTP key logins). */
  keyFile?: string;
  /** Client the site comes from ("FileZilla", "WinSCP", …). */
  source: string;
  /** Things the user should know (password not imported, mode changed…). */
  notes: string[];
  /** Why the site cannot be imported, if it cannot. */
  unsupported?: string;
}

export interface ParseResult {
  format: string;
  sites: ImportedSite[];
}

let keySeq = 0;
const nextKey = () => `site-${++keySeq}`;

const DEFAULT_PORTS: Record<string, number> = { sftp: 22, ftp: 21, ftps: 21 };

function defaultPort(protocol: Protocol | null, options: Record<string, string>): number | undefined {
  if (protocol === 'ftps' && options.ftps_mode === 'implicit') return 990;
  return protocol ? DEFAULT_PORTS[protocol] : undefined;
}

/** "a%20b" → "a b"; leaves malformed escapes alone. */
function urlDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function utf8FromBinary(binary: string): string {
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0) & 0xff);
  return new TextDecoder().decode(bytes);
}

/** Read a file's text, honouring UTF-16 (registry exports) and UTF-8 BOMs. */
export async function readImportFile(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  return decodeBytes(buf);
}

export function decodeBytes(buf: Uint8Array): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder().decode(buf.subarray(3));
  // UTF-16LE without a BOM (e.g. some `reg export` copies): every other byte is 0.
  if (buf.length >= 4 && buf[1] === 0 && buf[3] === 0 && buf[0] !== 0) return new TextDecoder('utf-16le').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Older Windows programs (WinSCP.ini, SecureFX) write the ANSI codepage.
    return new TextDecoder('windows-1252').decode(buf);
  }
}

// ── FileZilla ───────────────────────────────────────────────────────────

function childText(el: Element, tag: string): string | undefined {
  const c = Array.from(el.children).find((x) => x.tagName === tag);
  return c?.textContent ?? undefined;
}

export function parseFileZilla(xml: string): ImportedSite[] {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The FileZilla file is not valid XML.');
  const sites: ImportedSite[] = [];

  const walk = (el: Element, folder: string[]) => {
    for (const child of Array.from(el.children)) {
      if (child.tagName === 'Folder') {
        // The folder name is the element's own text, before its children.
        const own = Array.from(child.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent || '')
          .join('')
          .trim();
        walk(child, own ? [...folder, own] : folder);
      } else if (child.tagName === 'Server') {
        sites.push(fileZillaServer(child, folder));
      } else if (child.tagName === 'Servers' || child.tagName === 'RecentServers') {
        walk(child, folder);
      }
    }
  };
  walk(doc.documentElement, []);
  return sites.filter((s) => s.host);
}

function fileZillaServer(el: Element, folder: string[]): ImportedSite {
  const host = (childText(el, 'Host') || '').trim();
  const proto = parseInt(childText(el, 'Protocol') || '0', 10);
  const logon = parseInt(childText(el, 'Logontype') || '1', 10);
  const notes: string[] = [];
  const options: Record<string, string> = {};
  let protocol: Protocol | null = null;
  let unsupported: string | undefined;

  // FileZilla's protocol numbers (ServerProtocol).
  switch (proto) {
    case 0:
      // "FTP — use explicit TLS if available": FileZilla falls back to plain
      // FTP silently; FilePilot keeps the encryption.
      protocol = 'ftps';
      options.ftps_mode = 'explicit';
      notes.push('Was "explicit TLS if available": imported as FTPS. Switch to plain FTP if the server has no TLS.');
      break;
    case 1:
      protocol = 'sftp';
      break;
    case 3:
      protocol = 'ftps';
      options.ftps_mode = 'implicit';
      break;
    case 4:
      protocol = 'ftps';
      options.ftps_mode = 'explicit';
      break;
    case 6:
      protocol = 'ftp';
      notes.push('Plain FTP: the password is sent unencrypted.');
      break;
    default:
      unsupported = `FileZilla protocol #${proto} (HTTP, cloud or other) is not supported`;
  }

  let username = (childText(el, 'User') || '').trim() || undefined;
  let password: string | undefined;
  let locked: LockedPassword | undefined;
  let keyFile: string | undefined;
  const passEl = Array.from(el.children).find((x) => x.tagName === 'Pass');
  if (logon === 0) {
    username = 'anonymous';
  } else if (passEl) {
    const encoding = passEl.getAttribute('encoding');
    const content = passEl.textContent || '';
    if (encoding === 'base64') {
      try {
        password = utf8FromBinary(atob(content));
      } catch {
        notes.push('The saved password could not be decoded.');
      }
    } else if (encoding === 'crypt') {
      const pubkey = passEl.getAttribute('pubkey') || '';
      if (pubkey && content) locked = { kind: 'filezilla', pubkey, data: content.trim() };
      else notes.push('The saved password could not be read.');
    } else if (content) {
      password = content;
    }
  }
  if (logon === 2 || logon === 3) notes.push('FileZilla asked for the password at each login: none was saved.');
  if (logon === 5) {
    keyFile = (childText(el, 'Keyfile') || '').trim() || undefined;
    if (!keyFile) notes.push('Key-file login without a key file path.');
  }

  const portText = childText(el, 'Port');
  const port = portText ? parseInt(portText, 10) : defaultPort(protocol, options);
  const name = (childText(el, 'Name') || '').trim() || host;
  return {
    key: nextKey(),
    name,
    folder: folder.length ? folder.join('/') : undefined,
    protocol,
    host,
    port,
    username,
    password,
    locked,
    options,
    keyFile,
    source: 'FileZilla',
    notes,
    unsupported,
  };
}

// ── WinSCP ──────────────────────────────────────────────────────────────

/** WinSCP's stored-password obfuscation (not encryption) reversed. Returns
 *  null when the password is protected by a WinSCP master password. */
export function decodeWinScpPassword(hex: string, user: string, host: string): string | null {
  const MAGIC = 0xa3;
  const FLAG = 0xff;
  let pos = 0;
  const next = (): number => {
    if (pos + 2 > hex.length) throw new Error('truncated');
    const v = parseInt(hex.substr(pos, 2), 16);
    pos += 2;
    return ~(v ^ MAGIC) & 0xff;
  };
  try {
    const flag = next();
    let length: number;
    if (flag === FLAG) {
      next(); // format version
      length = next();
    } else {
      length = flag;
    }
    // Random padding. (Not `pos += next() * 2`: that reads `pos` before
    // next() advances it.)
    const padding = next();
    pos += padding * 2;
    const bytes: number[] = [];
    for (let i = 0; i < length; i++) bytes.push(next());
    let text = new TextDecoder().decode(new Uint8Array(bytes));
    if (flag === FLAG) {
      const key = user + host;
      if (!text.startsWith(key)) return null;
      text = text.slice(key.length);
    }
    return text;
  } catch {
    return null;
  }
}

function winScpSession(sessionName: string, v: Record<string, string>): ImportedSite | null {
  const fullName = urlDecode(sessionName);
  if (fullName === 'Default Settings') return null;
  const host = urlDecode(v.hostname || '').trim();
  if (!host) return null;
  const parts = fullName.split('/');
  const name = parts.pop() || host;
  const folder = parts.length ? parts.join('/') : undefined;
  const username = urlDecode(v.username || '').trim() || undefined;
  const notes: string[] = [];
  const options: Record<string, string> = {};
  let protocol: Protocol | null = null;
  let unsupported: string | undefined;
  let siteHost = host;

  // TFSProtocol; absent means the default, SFTP.
  const fs = v.fsprotocol === undefined ? 1 : parseInt(v.fsprotocol, 10);
  const ftps = parseInt(v.ftps || '0', 10); // 0 none, 1 implicit, 2/3 explicit
  if (fs === 0 || fs === 1 || fs === 2) {
    protocol = 'sftp';
    if (fs === 0) notes.push('Was SCP: imported as SFTP (most SSH servers support both).');
  } else if (fs === 5) {
    if (ftps === 1) {
      protocol = 'ftps';
      options.ftps_mode = 'implicit';
    } else if (ftps === 2 || ftps === 3) {
      protocol = 'ftps';
      options.ftps_mode = 'explicit';
    } else {
      protocol = 'ftp';
      notes.push('Plain FTP: the password is sent unencrypted.');
    }
  } else if (fs === 6) {
    protocol = 'webdav';
    const scheme = ftps ? 'https' : 'http';
    const port = v.portnumber ? parseInt(v.portnumber, 10) : undefined;
    const defaultWebPort = scheme === 'https' ? 443 : 80;
    const dir = urlDecode(v.remotedirectory || '');
    siteHost = `${scheme}://${host}${port && port !== defaultWebPort ? `:${port}` : ''}${dir.startsWith('/') ? dir : ''}`;
  } else if (fs === 7) {
    const dir = urlDecode(v.remotedirectory || '').replace(/^\/+/, '');
    const bucket = dir.split('/')[0];
    if (!bucket) {
      unsupported = 'S3 session without a bucket in its remote directory';
    } else {
      protocol = 's3';
      siteHost = bucket;
      const prefix = dir.split('/').slice(1).join('/');
      if (prefix) options.root = prefix;
      if (!/amazonaws\.com$/i.test(host)) options.endpoint = `https://${host}`;
      if (v.s3defaultregion) options.region = urlDecode(v.s3defaultregion);
    }
  } else {
    unsupported = `WinSCP protocol #${fs} is not supported`;
  }

  let password: string | undefined;
  let locked: LockedPassword | undefined;
  if (v.password) {
    if (/^a35d/i.test(v.password)) {
      // Saved with WinSCP's master password.
      locked = { kind: 'winscp', value: v.password };
    } else {
      const decoded = decodeWinScpPassword(v.password, username || '', host);
      if (decoded === null) notes.push('The saved password could not be read.');
      else if (decoded) password = decoded;
    }
  }
  const keyFile = v.publickeyfile ? urlDecode(v.publickeyfile) : undefined;
  const port = protocol === 'webdav' || protocol === 's3' ? undefined : v.portnumber ? parseInt(v.portnumber, 10) : defaultPort(protocol, options);
  return {
    key: nextKey(),
    name,
    folder,
    protocol,
    host: siteHost,
    port,
    username,
    password,
    locked,
    options,
    keyFile: protocol === 'sftp' ? keyFile : undefined,
    source: 'WinSCP',
    notes,
    unsupported,
  };
}

/** Parse "key=value" INI text into sections (keys lower-cased). */
function parseIni(text: string): { name: string; values: Record<string, string> }[] {
  const sections: { name: string; values: Record<string, string> }[] = [];
  let current: { name: string; values: Record<string, string> } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = { name: line.slice(1, -1), values: {} };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && current) current.values[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
  }
  return sections;
}

export function parseWinScpIni(text: string): ImportedSite[] {
  return parseIni(text)
    .filter((s) => s.name.startsWith('Sessions\\'))
    .map((s) => winScpSession(s.name.slice('Sessions\\'.length), s.values))
    .filter((s): s is ImportedSite => s !== null);
}

// ── Windows registry exports (WinSCP, PuTTY, KiTTY) ─────────────────────

const REG_WINSCP = '\\software\\martin prikryl\\winscp 2\\sessions\\';
const REG_PUTTY = '\\software\\simontatham\\putty\\sessions\\';
const REG_KITTY = '\\software\\9bis.com\\kitty\\sessions\\';

/** Sessions of a .reg export: key path → values (names lower-cased). */
function parseRegExport(text: string): { key: string; values: Record<string, string> }[] {
  const out: { key: string; values: Record<string, string> }[] = [];
  let current: { key: string; values: Record<string, string> } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      current = { key: line.slice(1, -1), values: {} };
      out.push(current);
      continue;
    }
    if (!current) continue;
    const m = line.match(/^"((?:[^"\\]|\\.)*)"=(.*)$/);
    if (!m) continue;
    const name = m[1].replace(/\\(.)/g, '$1').toLowerCase();
    const value = m[2];
    if (value.startsWith('"')) {
      const s = value.match(/^"((?:[^"\\]|\\.)*)"/);
      if (s) current.values[name] = s[1].replace(/\\(.)/g, '$1');
    } else if (value.startsWith('dword:')) {
      current.values[name] = String(parseInt(value.slice(6), 16));
    }
  }
  return out;
}

function puttySession(sessionName: string, v: Record<string, string>, source: string): ImportedSite | null {
  const name = urlDecode(sessionName);
  if (name === 'Default Settings') return null;
  let host = (v.hostname || '').trim();
  if (!host) return null;
  let username = (v.username || '').trim() || undefined;
  const at = host.lastIndexOf('@');
  if (at > 0) {
    username = username || host.slice(0, at);
    host = host.slice(at + 1);
  }
  const proto = (v.protocol || 'ssh').toLowerCase();
  const notes: string[] = [];
  const keyFile = v.publickeyfile || undefined;
  if (keyFile && /\.ppk$/i.test(keyFile)) {
    notes.push('PuTTY key (.ppk): convert it to OpenSSH format with PuTTYgen and add it to the profile.');
  }
  return {
    key: nextKey(),
    name,
    protocol: proto === 'ssh' ? 'sftp' : null,
    host,
    port: v.portnumber ? parseInt(v.portnumber, 10) : 22,
    username,
    options: {},
    keyFile: keyFile && !/\.ppk$/i.test(keyFile) ? keyFile : undefined,
    source,
    notes,
    unsupported: proto === 'ssh' ? undefined : `${source} ${proto} sessions are not file transfer connections`,
  };
}

export function parseRegistry(text: string): ImportedSite[] {
  const sites: ImportedSite[] = [];
  for (const { key, values } of parseRegExport(text)) {
    const lower = key.toLowerCase();
    for (const [marker, kind] of [
      [REG_WINSCP, 'WinSCP'],
      [REG_PUTTY, 'PuTTY'],
      [REG_KITTY, 'KiTTY'],
    ] as const) {
      const i = lower.indexOf(marker);
      if (i < 0) continue;
      const sessionName = key.slice(i + marker.length);
      if (!sessionName || sessionName.includes('\\')) continue; // a sub-key, not a session
      const site = kind === 'WinSCP' ? winScpSession(sessionName, values) : puttySession(sessionName, values, kind);
      if (site) sites.push(site);
    }
  }
  return sites;
}

// ── Cyberduck ───────────────────────────────────────────────────────────

/** Top-level key/value pairs of an XML property list dictionary. */
function plistDict(xml: string): Record<string, string> {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const dict = doc.querySelector('plist > dict');
  const out: Record<string, string> = {};
  if (!dict) return out;
  const kids = Array.from(dict.children);
  for (let i = 0; i < kids.length - 1; i++) {
    if (kids[i].tagName !== 'key') continue;
    const value = kids[i + 1];
    if (['string', 'integer', 'real'].includes(value.tagName)) out[kids[i].textContent || ''] = value.textContent || '';
    else if (value.tagName === 'true' || value.tagName === 'false') out[kids[i].textContent || ''] = value.tagName;
  }
  return out;
}

export function parseCyberduck(xml: string): ImportedSite[] {
  if (xml.startsWith('bplist')) throw new Error('Binary property lists are not supported; export the bookmark again from Cyberduck.');
  const d = plistDict(xml);
  const host = (d.Hostname || '').trim();
  if (!host) return [];
  const proto = (d.Protocol || '').toLowerCase();
  const notes: string[] = [];
  const options: Record<string, string> = {};
  let protocol: Protocol | null = null;
  let unsupported: string | undefined;
  let siteHost = host;
  const port = d.Port ? parseInt(d.Port, 10) : undefined;
  const path = d.Path || '';

  if (proto === 'sftp') protocol = 'sftp';
  else if (proto === 'ftp') {
    protocol = 'ftp';
    notes.push('Plain FTP: the password is sent unencrypted.');
  } else if (proto === 'ftps') {
    protocol = 'ftps';
    options.ftps_mode = 'explicit';
  } else if (proto === 'dav' || proto === 'davs') {
    protocol = 'webdav';
    const scheme = proto === 'davs' ? 'https' : 'http';
    const def = scheme === 'https' ? 443 : 80;
    siteHost = `${scheme}://${host}${port && port !== def ? `:${port}` : ''}${path.startsWith('/') ? path : ''}`;
  } else if (proto === 's3') {
    const bucket = path.replace(/^\/+/, '').split('/')[0];
    if (!bucket) {
      unsupported = 'S3 bookmark without a bucket';
    } else {
      protocol = 's3';
      siteHost = bucket;
      const prefix = path.replace(/^\/+/, '').split('/').slice(1).join('/');
      if (prefix) options.root = prefix;
      if (!/amazonaws\.com$/i.test(host)) options.endpoint = `https://${host}`;
    }
  } else {
    unsupported = `Cyberduck "${d.Protocol || 'unknown'}" bookmarks are not supported`;
  }
  return [
    {
      key: nextKey(),
      name: d.Nickname || host,
      protocol,
      host: siteHost,
      port: protocol === 'webdav' || protocol === 's3' ? undefined : port ?? defaultPort(protocol, options),
      username: d.Username || undefined,
      // The password is in Windows Credential Manager / the macOS keychain.
      locked: protocol ? { kind: 'cyberduck', protocol: proto, host, port, user: d.Username || undefined } : undefined,
      options,
      source: 'Cyberduck',
      notes,
      unsupported,
    },
  ];
}

// ── SecureFX / SecureCRT ────────────────────────────────────────────────

export function parseSecureFx(text: string, fileName: string): ImportedSite[] {
  const v: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(/^([SDBZ]):"([^"]+)"=(.*)$/);
    if (!m) continue;
    v[m[2].toLowerCase()] = m[1] === 'D' ? String(parseInt(m[3], 16)) : m[3];
  }
  const host = (v.hostname || '').trim();
  if (!host) return [];
  const proto = (v['protocol name'] || '').toUpperCase();
  let protocol: Protocol | null = null;
  const options: Record<string, string> = {};
  if (proto.includes('SFTP') || proto.includes('SSH')) protocol = 'sftp';
  else if (proto.includes('FTPS') || proto.includes('SSL') || proto.includes('TLS')) {
    protocol = 'ftps';
    options.ftps_mode = proto.includes('IMPLICIT') ? 'implicit' : 'explicit';
  } else if (proto.includes('FTP')) protocol = 'ftp';
  const portKey = protocol === 'sftp' ? v['[ssh2] port'] ?? v.port : v.port ?? v['[ftp] port'];
  const v2 = (v['password v2'] || '').trim();
  const v1 = (v.password || '').trim();
  const locked: LockedPassword | undefined = /^0[23]:[0-9a-f]+$/i.test(v2)
    ? { kind: 'securefx_v2', value: v2 }
    : /^u[0-9a-f]+$/i.test(v1)
      ? { kind: 'securefx_v1', value: v1 }
      : undefined;
  return [
    {
      key: nextKey(),
      name: fileName.replace(/\.ini$/i, ''),
      protocol,
      host,
      port: portKey ? parseInt(portKey, 10) : defaultPort(protocol, options),
      username: (v.username || '').trim() || undefined,
      locked,
      options,
      source: 'SecureFX',
      notes: [],
      unsupported: protocol ? undefined : `SecureFX protocol "${v['protocol name'] || 'unknown'}" is not supported`,
    },
  ];
}

// ── CSV / TSV ───────────────────────────────────────────────────────────

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const CSV_PROTOCOLS = new Set(['sftp', 'ftp', 'ftps', 'webdav', 's3']);

export function parseCsv(text: string): ImportedSite[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return [];
  const header = lines[0];
  const sep = ['\t', ';', ','].sort((a, b) => header.split(b).length - header.split(a).length)[0];
  const cols = splitCsvLine(header, sep).map((c) => c.toLowerCase());
  const col = (...names: string[]) => cols.findIndex((c) => names.includes(c));
  const iHost = col('host', 'hostname', 'server', 'address');
  if (iHost < 0) throw new Error('The list needs a header row with a "host" column (plus optional name, protocol, port, username, password, folder).');
  const iName = col('name', 'site', 'label');
  const iProto = col('protocol', 'type');
  const iPort = col('port');
  const iUser = col('username', 'user', 'login');
  const iPass = col('password', 'pass');
  const iFolder = col('folder', 'group');
  return lines.slice(1).map((line) => {
    const f = splitCsvLine(line, sep);
    const get = (i: number) => (i >= 0 ? f[i] || '' : '');
    const host = get(iHost);
    const port = parseInt(get(iPort), 10) || undefined;
    let proto = get(iProto).toLowerCase();
    if (!proto) proto = port === 22 ? 'sftp' : 'ftp';
    const options: Record<string, string> = proto === 'ftps' ? { ftps_mode: 'explicit' } : {};
    const ok = CSV_PROTOCOLS.has(proto);
    return {
      key: nextKey(),
      name: get(iName) || host,
      folder: get(iFolder) || undefined,
      protocol: ok ? proto : null,
      host,
      port: port ?? defaultPort(ok ? proto : null, options),
      username: get(iUser) || undefined,
      password: get(iPass) || undefined,
      options,
      source: 'CSV',
      notes: [],
      unsupported: ok ? undefined : `Protocol "${proto}" is not supported`,
    } as ImportedSite;
  }).filter((s) => s.host);
}

// ── Format detection ────────────────────────────────────────────────────

/** Parse one file of any supported format. */
// ── OpenSSH client config (~/.ssh/config) ───────────────────────────────

/** ssh_config host patterns: * and ? wildcards, ! negation. */
function sshPatternMatches(patterns: string[], alias: string): boolean {
  let matched = false;
  for (const raw of patterns) {
    const neg = raw.startsWith('!');
    const pat = neg ? raw.slice(1) : raw;
    const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
    if (re.test(alias)) {
      if (neg) return false;
      matched = true;
    }
  }
  return matched;
}

/**
 * Hosts of an OpenSSH client config. Each named Host (no wildcards) becomes
 * an SFTP site; settings of matching blocks (e.g. "Host *") fill in what it
 * leaves out, first value wins, as in ssh. `home` expands "~" in key paths.
 */
export function parseSshConfig(text: string, home = ''): ImportedSite[] {
  type Block = { patterns: string[]; values: Record<string, string> };
  const blocks: Block[] = [];
  let current: Block = { patterns: ['*'], values: {} }; // lines before the first Host apply to all
  blocks.push(current);
  let sawInclude = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\S+?)\s*(?:=\s*|\s+)(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim().replace(/^"(.*)"$/, '$1');
    if (key === 'host') {
      current = { patterns: value.split(/\s+/).filter(Boolean), values: {} };
      blocks.push(current);
    } else if (key === 'match') {
      current = { patterns: [], values: {} }; // conditions are not evaluated
      blocks.push(current);
    } else if (key === 'include') {
      sawInclude = true;
    } else if (!(key in current.values)) {
      current.values[key] = value;
    }
  }

  const expand = (p: string) => (home && p.startsWith('~') ? home.replace(/[\\/]+$/, '') + p.slice(1) : p);
  const sites: ImportedSite[] = [];
  const seen = new Set<string>();
  for (const b of blocks) {
    for (const alias of b.patterns) {
      if (/[*?!]/.test(alias) || seen.has(alias.toLowerCase())) continue;
      seen.add(alias.toLowerCase());
      const v: Record<string, string> = {};
      for (const other of blocks) {
        if (!sshPatternMatches(other.patterns, alias)) continue;
        for (const [k, val] of Object.entries(other.values)) if (!(k in v)) v[k] = val;
      }
      const host = (v.hostname || alias).replace(/%h/g, alias);
      const options: Record<string, string> = {};
      const notes: string[] = [];
      if (v.proxyjump && v.proxyjump.toLowerCase() !== 'none') {
        const hop = v.proxyjump.split(',')[0];
        const jm = hop.match(/^(?:([^@]+)@)?([^:]+)(?::(\d+))?$/);
        if (jm) {
          options.jump_host = jm[2];
          options.jump_port = jm[3] || '22';
          if (jm[1]) options.jump_username = jm[1];
          notes.push(`Uses ${hop} as a jump server: check its login under the connection's bastion settings.`);
        }
      }
      if (v.proxycommand) notes.push('ProxyCommand is not supported; connect through a jump server instead.');
      if (sawInclude) notes.push('Your config has Include lines; hosts from included files are not listed.');
      const keyFile = v.identityfile ? expand(v.identityfile) : undefined;
      sites.push({
        key: nextKey(),
        name: alias,
        protocol: 'sftp',
        host,
        port: v.port ? parseInt(v.port, 10) : 22,
        username: v.user || undefined,
        options,
        keyFile,
        source: 'SSH config',
        notes,
      });
    }
  }
  return sites;
}

export function parseImportFile(text: string, fileName: string): ParseResult {
  const t = text.replace(/^﻿/, '').trimStart();
  const lower = fileName.toLowerCase();
  if (t.startsWith('bplist')) throw new Error(`${fileName}: binary property lists are not supported.`);
  if (t.startsWith('<')) {
    if (/<FileZilla3[\s>]/.test(t)) return { format: 'FileZilla', sites: parseFileZilla(t) };
    if (/<plist[\s>]/.test(t)) return { format: 'Cyberduck', sites: parseCyberduck(t) };
    throw new Error(`${fileName}: unknown XML format (expected a FileZilla site manager file or a Cyberduck bookmark).`);
  }
  if (/^(Windows Registry Editor|REGEDIT4)/.test(t)) return { format: 'Registry export', sites: parseRegistry(t) };
  if (/^\[Sessions\\/m.test(t)) return { format: 'WinSCP', sites: parseWinScpIni(t) };
  if (/^[SD]:"/m.test(t)) return { format: 'SecureFX', sites: parseSecureFx(t, fileName) };
  if (/^\s*Host\s+\S/im.test(t) && (lower === 'config' || lower.endsWith('.conf') || lower === 'ssh_config' || !/[,;\t]/.test(t.split('\n')[0]))) {
    return { format: 'SSH config', sites: parseSshConfig(t) };
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) return { format: 'CSV', sites: parseCsv(t) };
  throw new Error(`${fileName}: not a supported format.`);
}

// ── Matching with existing profiles ─────────────────────────────────────

/** Same server and account as an existing profile. */
export function findDuplicate(site: ImportedSite, profiles: ConnectionProfile[]): ConnectionProfile | undefined {
  const host = site.host.toLowerCase();
  const port = site.port ?? defaultPort(site.protocol, site.options);
  return profiles.find(
    (p) =>
      p.protocol === site.protocol &&
      p.host.toLowerCase() === host &&
      (p.port ?? defaultPort(p.protocol, p.options || {})) === port &&
      (p.username || '') === (site.username || '')
  );
}
