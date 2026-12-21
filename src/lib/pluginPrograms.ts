/**
 * Programs on this computer that plugins open ("programs" permission): what
 * a plugin may learn of a connection, the words it gives a program, and the
 * person's say before each program is first opened. FilePilot starts the
 * program (programs.rs); passwords and keys never reach the plugin.
 */
import * as api from './tauri-api';
import type { LaunchArg, LaunchConnection, FoundProgram } from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

import { platformName } from './platform';

export { platformName };

/** What a plugin with "programs" learns of the connection it runs on (never a password or key). */
export interface ConnectionDetails {
  protocol: string;
  host: string;
  port: number | null;
  user: string | null;
  /** How FilePilot signs in: with a private key, else a password. */
  auth: 'key' | 'password' | 'none';
  /** The key's file kind ("ppk": PuTTY's) when it signs in with one. */
  keyFormat: 'ppk' | 'openssh' | null;
  /** FilePilot has the password (it can hand it to a program: { password: true }). */
  hasPassword: boolean;
  /** The SSH host key FilePilot trusts for it, e.g. { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:…' }. */
  hostKey: { algorithm: string; fingerprint: string } | null;
  /** A jump host (bastion) it goes through. */
  jump: { host: string; port: number; user: string | null } | null;
  /** The folder it opens in, when one is set. */
  folder: string | null;
}

const DEFAULT_PORTS: Record<string, number> = { sftp: 22, ftp: 21, ftps: 21, webdav: 443 };

function sessionOf(connectionId: string) {
  return useConnectionStore.getState().sessions[connectionId];
}

/**
 * The private key a connection signs in with, as far as the page knows it:
 * its text, its file, or kept in the keychain (named in secret_options: only
 * the backend reads it).
 */
function keyOf(options: Record<string, string> | undefined): { text?: string; path?: string; inKeychain: boolean } | null {
  const text = options?.private_key?.trim();
  const path = options?.private_key_path?.trim();
  const inKeychain = (options?.secret_options ?? '').split(',').map((s) => s.trim()).includes('private_key');
  if (!text && !path && !inKeychain) return null;
  return { text: text || undefined, path: text ? undefined : path, inKeychain: !text && !path && inKeychain };
}

/** What the backend needs to find the connection's password and key (never the secrets themselves). */
export function launchConnection(connectionId: string | undefined): LaunchConnection | null {
  const session = connectionId ? sessionOf(connectionId) : undefined;
  if (!session) return null;
  return { password: session.request.password, profileId: session.profileId ?? null, options: session.request.options ?? {} };
}

export async function connectionDetails(connectionId: string): Promise<ConnectionDetails | null> {
  const session = sessionOf(connectionId);
  if (!session) return null;
  const req = session.request;
  const protocol = String(req.protocol).toLowerCase();
  const options = req.options ?? {};
  const key = keyOf(options);
  const port = req.port || DEFAULT_PORTS[protocol] || null;
  let hostKey: ConnectionDetails['hostKey'] = null;
  if (protocol === 'sftp') {
    const known = await api.listKnownHosts().catch(() => ({}) as Record<string, api.KnownHost>);
    const found = known[`[${req.host.trim().toLowerCase()}]:${port ?? 22}`];
    if (found) hostKey = { algorithm: found.algorithm, fingerprint: found.fingerprint };
  }
  const jumpHost = options.jump_host?.trim();
  const profile = useConnectionStore.getState().profiles.find((p) => p.id === session.profileId);
  return {
    protocol,
    host: req.host,
    port,
    user: req.username || null,
    auth: key ? 'key' : req.password ? 'password' : 'none',
    keyFormat: !key || key.inKeychain ? null : (key.text ?? '').startsWith('PuTTY-User-Key-File-') || /\.ppk$/i.test(key.path ?? '') ? 'ppk' : 'openssh',
    hasPassword: !!req.password,
    hostKey,
    jump: jumpHost ? { host: jumpHost, port: Number(options.jump_port) || 22, user: options.jump_username || null } : null,
    folder: profile?.folder || null,
  };
}

/** A command line's words as a plugin gives them, made ready to start, and as shown to the person. */
export function launchArgs(raw: unknown, connectionId: string | undefined): { args: LaunchArg[]; shown: string[] } {
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw new Error('launch(program, args): args is a list');
  const list = (raw as unknown[] | undefined) ?? [];
  if (list.length > 200) throw new Error('launch: too many arguments');
  const args: LaunchArg[] = [];
  const shown: string[] = [];
  const session = connectionId ? sessionOf(connectionId) : undefined;
  for (const a of list) {
    if (typeof a === 'string' || typeof a === 'number') {
      args.push({ kind: 'text', value: String(a) });
      shown.push(String(a));
      continue;
    }
    const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    if (o.password === true) {
      // A typed password or the keychain reference of a saved one: the backend looks it up.
      if (!session?.request.password) throw new Error('This connection has no password FilePilot could hand over');
      args.push({ kind: 'password' });
      shown.push('(a file with the password)');
    } else if (typeof o.file === 'string') {
      const name = typeof o.name === 'string' ? o.name : undefined;
      if (o.file.length > 256 * 1024) throw new Error('launch: a file is limited to 256 KB');
      // {{keyFile}} in the text: the path of the connection's key, made for this start.
      let keyFormat: 'ppk' | 'openssh' | undefined;
      if (o.file.includes('{{keyFile}}')) {
        if (!keyOf(session?.request.options)) throw new Error('This connection signs in without a private key');
        keyFormat = o.key === 'ppk' ? 'ppk' : 'openssh';
      }
      args.push({ kind: 'tempFile', text: o.file, name, executable: o.executable === true, ...(keyFormat ? { keyFormat } : {}) });
      shown.push(`(a file${name ? ` ${name}` : ''}: ${o.file.replace(/\s+/g, ' ').slice(0, 80)}${o.file.length > 80 ? '…' : ''})`);
    } else if (o.key === 'ppk' || o.key === 'openssh') {
      const key = keyOf(session?.request.options);
      if (!key) throw new Error('This connection signs in without a private key');
      args.push({ kind: 'key', format: o.key });
      shown.push(key.path && !key.text ? key.path : `(the private key, as ${o.key === 'ppk' ? 'a .ppk file' : 'an OpenSSH file'})`);
    } else {
      throw new Error('launch: each argument is text, { password: true }, { key: "ppk" | "openssh" } or { file: text, name?, executable?, key? }');
    }
  }
  return { args, shown };
}

/** Programs that run whatever they are told (a shell, a script host): said when asking. */
const RUNS_ANYTHING = /^(cmd|powershell|pwsh|bash|sh|zsh|fish|dash|ksh|wsl|wt|windowsterminal|osascript|python\d*(\.\d+)?|pythonw|py|node|deno|bun|perl|ruby|php|wscript|cscript|mshta|rundll32|regsvr32|conhost|terminal|iterm|iterm2|open|xdg-open|env|sudo|x-terminal-emulator|gnome-terminal|konsole|xterm|kitty|alacritty)$/i;

export const runsAnything = (p: FoundProgram) => RUNS_ANYTHING.test(p.name.replace(/\.app$/i, ''));

/** Where consents are kept: not under plugin:<id>: (a plugin can save settings there). */
const consentKey = (pluginId: string) => `plugin-consent:${pluginId}:programs`;
const samePath = (a: string, b: string) => (platformName() === 'windows' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The programs a plugin may open (the person allowed them). */
export async function allowedPrograms(pluginId: string): Promise<string[]> {
  try {
    const raw = await api.getSetting(consentKey(pluginId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function forgetProgram(pluginId: string, path: string): Promise<void> {
  const list = (await allowedPrograms(pluginId)).filter((p) => !samePath(p, path));
  await api.saveSetting(consentKey(pluginId), JSON.stringify(list));
}

/** Ask the person before a plugin first opens a program; remembered when they allow it. */
export async function programConsent(pluginId: string, pluginName: string, program: FoundProgram, shown: string[], interactive: boolean): Promise<void> {
  const list = await allowedPrograms(pluginId);
  if (list.some((p) => samePath(p, program.path))) return;
  if (!interactive) throw new Error(`${pluginName} has not been allowed to open ${program.name} yet: run it once by hand to allow it`);
  // The program as its file is called, e.g. putty.exe, PuTTY.app.
  const file = program.path.split(/[\\/]/).pop() || program.name;
  const line = [program.name, ...shown.map((w) => (/\s/.test(w) && !w.startsWith('(') ? `"${w}"` : w))].join(' ');
  const message = [
    `“${pluginName}” wants to open ${file}:`,
    program.path,
    `It would start it like this:\n${line.length > 500 ? `${line.slice(0, 500)}…` : line}`,
    runsAnything(program)
      ? `${file} can run any command on this computer. Allow it only if you trust ${pluginName}.`
      : `Allow ${pluginName} to open ${file} from now on? (Plugins view → ${pluginName} lists the programs it may open.)`,
  ].join('\n\n');
  const ok = await useModalStore.getState().confirm(`Open ${file}?`, message, { confirmLabel: 'Allow', danger: runsAnything(program) });
  if (!ok) throw new Error(`You did not allow ${pluginName} to open ${file}`);
  await api.saveSetting(consentKey(pluginId), JSON.stringify([...list, program.path]));
}
