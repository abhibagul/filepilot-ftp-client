/**
 * The calls a script can make (`await fp.name(...)`), described once. The
 * code editor's suggestions and types, the guide's reference and the list
 * of calls the sandbox accepts all come from here.
 */

export interface FpParam {
  name: string;
  /** TypeScript type, for the editor. */
  type: string;
  description: string;
  optional?: boolean;
}

export interface FpCall {
  name: string;
  group: 'Basics' | 'Connections' | 'Files' | 'Server' | 'Messages';
  description: string;
  params: FpParam[];
  /** TypeScript type of what it resolves to. */
  returns: string;
  example: string;
  /** Changes something: a test run reports it instead of doing it. */
  changes?: boolean;
  /** Not a promise (log, toast). */
  sync?: boolean;
}

/** Where a call works: a saved connection's name, an id, or this computer. */
const WHERE =
  "Where: a saved connection's name (e.g. 'Shop server'), a connection id, or null / 'local' for this computer";

const where = (name = 'where'): FpParam => ({ name, type: 'Where', description: WHERE });

export const FP_API: FpCall[] = [
  {
    name: 'log',
    group: 'Basics',
    description: 'Write a line to the run log.',
    params: [{ name: 'parts', type: '...unknown[]', description: 'Text or values to write' }],
    returns: 'void',
    example: "fp.log('Found', files.length, 'files');",
    sync: true,
  },
  {
    name: 'sleep',
    group: 'Basics',
    description: 'Wait before going on.',
    params: [{ name: 'ms', type: 'number', description: 'Milliseconds' }],
    returns: 'void',
    example: 'await fp.sleep(2000); // 2 seconds',
  },
  {
    name: 'connections',
    group: 'Connections',
    description: 'The connections that are open now.',
    params: [],
    returns: '{ id: string; name: string; host: string; protocol: string }[]',
    example: "const open = await fp.connections();\nfp.log(open.map((c) => c.name).join(', '));",
  },
  {
    name: 'connect',
    group: 'Connections',
    description:
      'Open a saved connection by its name and return its id. Other calls connect by name on their own, so this is only needed to connect early.',
    params: [{ name: 'name', type: 'string', description: "Name of a saved connection, e.g. 'Shop server'" }],
    returns: 'string',
    example: "const shop = await fp.connect('Shop server');",
  },
  {
    name: 'list',
    group: 'Files',
    description: 'The files and folders in a folder.',
    params: [where(), { name: 'folder', type: 'string', description: 'Folder path' }],
    returns: '{ name: string; path: string; isDir: boolean; size: number; modified: string | null }[]',
    example:
      "const files = await fp.list('Shop server', '/var/www/uploads');\nfor (const f of files) fp.log(f.name, f.size);",
  },
  {
    name: 'copy',
    group: 'Files',
    description:
      'Copy a file or folder, also between servers. Files the destination already has (same size, not older) are skipped. Waits until done.',
    params: [
      where('from'),
      { name: 'fromPath', type: 'string', description: 'File or folder to copy' },
      where('to'),
      { name: 'toPath', type: 'string', description: 'Where to put it (full path)' },
    ],
    returns: 'true',
    example: "await fp.copy(null, 'C:/Reports', 'Shop server', '/backups/reports');",
    changes: true,
  },
  {
    name: 'move',
    group: 'Files',
    description: 'Move a file or folder (copy, then delete the original). Waits until done.',
    params: [
      where('from'),
      { name: 'fromPath', type: 'string', description: 'File or folder to move' },
      where('to'),
      { name: 'toPath', type: 'string', description: 'Where to put it (full path)' },
    ],
    returns: 'true',
    example: "await fp.move('Shop server', '/incoming/data.csv', 'Shop server', '/processed/data.csv');",
    changes: true,
  },
  {
    name: 'delete',
    group: 'Files',
    description: 'Delete a file, or a folder with everything in it.',
    params: [where(), { name: 'path', type: 'string', description: 'File or folder to delete' }],
    returns: 'true',
    example: "await fp.delete('Shop server', '/tmp/old-export.zip');",
    changes: true,
  },
  {
    name: 'rename',
    group: 'Files',
    description: 'Rename a file or folder in the same folder. Returns the new path.',
    params: [
      where(),
      { name: 'path', type: 'string', description: 'File or folder to rename' },
      { name: 'newName', type: 'string', description: 'New name (no slashes)' },
    ],
    returns: 'string',
    example: "await fp.rename(null, 'C:/Photos/IMG_0001.jpg', '2026-12-16 beach.jpg');",
    changes: true,
  },
  {
    name: 'mkdir',
    group: 'Files',
    description: 'Create a folder, and the folders above it that are missing.',
    params: [where(), { name: 'folder', type: 'string', description: 'Folder to create' }],
    returns: 'true',
    example: "await fp.mkdir('Shop server', '/backups/' + new Date().toISOString().slice(0, 10));",
    changes: true,
  },
  {
    name: 'chmod',
    group: 'Files',
    description: 'Set Unix permissions of a file or folder on a server.',
    params: [where(), { name: 'path', type: 'string', description: 'File or folder' }, { name: 'mode', type: 'string', description: "e.g. '644' or '755'" }],
    returns: 'true',
    example: "await fp.chmod('Shop server', '/var/www/index.php', '644');",
    changes: true,
  },
  {
    name: 'exists',
    group: 'Files',
    description: 'Whether a file or folder exists.',
    params: [where(), { name: 'path', type: 'string', description: 'File or folder' }],
    returns: 'boolean',
    example: "if (await fp.exists('Shop server', '/var/www/maintenance.flag')) fp.log('In maintenance');",
  },
  {
    name: 'stat',
    group: 'Files',
    description: 'Details of a file or folder, or null if there is none.',
    params: [where(), { name: 'path', type: 'string', description: 'File or folder' }],
    returns: '{ name: string; path: string; isDir: boolean; size: number; modified: string | null } | null',
    example: "const f = await fp.stat(null, 'C:/backups/site.zip');\nif (f) fp.log(f.size, 'bytes');",
  },
  {
    name: 'find',
    group: 'Files',
    description: 'Files (or folders) in a folder that match, newest first. Looks at up to 2000 folders and returns up to 10000 items.',
    params: [
      where(),
      { name: 'folder', type: 'string', description: 'Folder to look in' },
      {
        name: 'options',
        type: "{ pattern?: string; what?: 'files' | 'folders' | 'both'; recursive?: boolean; olderThanDays?: number; newerThanDays?: number; minBytes?: number; maxBytes?: number }",
        description: "pattern like '*.log, *.tmp'; recursive to look in subfolders; olderThanDays / newerThanDays by last change",
        optional: true,
      },
    ],
    returns: '{ name: string; path: string; isDir: boolean; size: number; modified: string | null }[]',
    example: "const old = await fp.find('Shop server', '/var/log/app', { pattern: '*.log', olderThanDays: 30 });\nfor (const f of old) await fp.delete('Shop server', f.path);",
  },
  {
    name: 'keepNewest',
    group: 'Files',
    description: 'Keep the newest items of a folder and delete the rest, e.g. old backups. Returns the deleted paths.',
    params: [
      where(),
      { name: 'folder', type: 'string', description: 'Folder' },
      { name: 'count', type: 'number', description: 'How many to keep' },
      { name: 'options', type: "{ pattern?: string; what?: 'files' | 'folders' | 'both' }", description: "Only items matching, e.g. '*.zip'", optional: true },
    ],
    returns: 'string[]',
    example: "await fp.keepNewest(null, 'D:/Backups/site', 7, { pattern: '*.zip' });",
    changes: true,
  },
  {
    name: 'sync',
    group: 'Files',
    description:
      'Bring a folder up to date with another: copies only new and changed files (nothing is deleted), with the same engine as scheduled jobs. Shows in the Transfers panel.',
    params: [
      where('from'),
      { name: 'fromFolder', type: 'string', description: 'Folder to copy from' },
      where('to'),
      { name: 'toFolder', type: 'string', description: 'Folder to bring up to date' },
      { name: 'options', type: '{ exclude?: string[] }', description: "Leave out, e.g. ['node_modules', '*.tmp']", optional: true },
    ],
    returns: '{ status: string; message: string; jobId?: string }',
    example: "await fp.sync(null, 'C:/Projects/site/dist', 'Shop server', '/var/www/html', { exclude: ['*.map'] });",
    changes: true,
  },
  {
    name: 'zip',
    group: 'Files',
    description: 'Pack a file or folder into an archive (.zip, .tar.gz) next to it. On servers this needs an SFTP connection. Returns the archive path.',
    params: [
      where(),
      { name: 'path', type: 'string', description: 'File or folder to pack' },
      { name: 'archiveName', type: 'string', description: "Name of the archive, e.g. 'site-2026-12-16.zip'" },
    ],
    returns: 'string',
    example: "const zip = await fp.zip('Shop server', '/var/www/html', 'site.tar.gz');",
    changes: true,
  },
  {
    name: 'unzip',
    group: 'Files',
    description: 'Unpack a .zip or .tar.gz archive into a folder.',
    params: [where(), { name: 'archive', type: 'string', description: 'Archive' }, { name: 'folder', type: 'string', description: 'Folder to unpack into' }],
    returns: 'true',
    example: "await fp.unzip(null, 'C:/Downloads/latest.zip', 'C:/Sites/wordpress');",
    changes: true,
  },
  {
    name: 'readText',
    group: 'Files',
    description: 'Read a text file.',
    params: [where(), { name: 'path', type: 'string', description: 'File to read' }],
    returns: 'string',
    example: "const config = await fp.readText('Shop server', '/var/www/.env');",
  },
  {
    name: 'writeText',
    group: 'Files',
    description: 'Write a text file (replaces it if it exists).',
    params: [where(), { name: 'path', type: 'string', description: 'File to write' }, { name: 'text', type: 'string', description: 'Its new content' }],
    returns: 'true',
    example: "await fp.writeText(null, 'C:/logs/last-backup.txt', new Date().toString());",
    changes: true,
  },
  {
    name: 'shareLink',
    group: 'Files',
    description:
      'Make a link anyone can use to download a file for a while, without logging in. Only for cloud storage (S3 and similar), not FTP or SFTP.',
    params: [
      where(),
      { name: 'path', type: 'string', description: 'The file' },
      { name: 'hours', type: 'number', description: 'How long the link works, 1 to 168 hours (default 24)', optional: true },
    ],
    returns: 'string',
    example: "const link = await fp.shareLink('Client files', '/deliveries/report.pdf', 48);",
    changes: false,
  },
  {
    name: 'downloadUrl',
    group: 'Files',
    description: 'Download a web address into a folder.',
    params: [
      { name: 'url', type: 'string', description: 'https://… address' },
      where('to'),
      { name: 'folder', type: 'string', description: 'Folder to save it in' },
    ],
    returns: 'string',
    example: "await fp.downloadUrl('https://wordpress.org/latest.zip', null, 'C:/Downloads');",
    changes: true,
  },
  {
    name: 'encrypt',
    group: 'Files',
    description: 'Encrypt a file on this computer with a password (AES-256).',
    params: [
      { name: 'path', type: 'string', description: 'File to encrypt' },
      { name: 'toPath', type: 'string', description: 'Encrypted file to create' },
      { name: 'password', type: 'string', description: 'Password' },
    ],
    returns: 'unknown',
    example: "await fp.encrypt('C:/docs/contract.pdf', 'C:/docs/contract.pdf.enc', PASSWORD);",
    changes: true,
  },
  {
    name: 'decrypt',
    group: 'Files',
    description: 'Decrypt a file encrypted by FilePilot.',
    params: [
      { name: 'path', type: 'string', description: 'Encrypted file' },
      { name: 'toPath', type: 'string', description: 'File to create' },
      { name: 'password', type: 'string', description: 'Password' },
    ],
    returns: 'unknown',
    example: "await fp.decrypt('C:/docs/contract.pdf.enc', 'C:/docs/contract.pdf', PASSWORD);",
    changes: true,
  },
  {
    name: 'ssh',
    group: 'Server',
    description: 'Run a command on a server over SSH and return what it printed.',
    params: [
      { name: 'server', type: 'string', description: "Name of a saved SFTP/SSH connection, e.g. 'Shop server'" },
      { name: 'command', type: 'string', description: 'Shell command' },
    ],
    returns: 'string',
    example: "const out = await fp.ssh('Shop server', 'df -h /');\nfp.log(out);",
    changes: true,
  },
  {
    name: 'http',
    group: 'Server',
    description: 'Call a web address (an API, a cache purge, a health check). Fails when the answer is not 2xx.',
    params: [
      { name: 'url', type: 'string', description: 'https://… address' },
      { name: 'options', type: '{ method?: string; headers?: Record<string, string>; body?: string }', description: "method defaults to 'GET'", optional: true },
    ],
    returns: '{ status: number; ok: boolean; body: string }',
    example: "const res = await fp.http('https://example.com/health');\nfp.log(res.status);",
    changes: true,
  },
  {
    name: 'desktopNotify',
    group: 'Messages',
    description: 'Show a system notification (also when FilePilot is in the background).',
    params: [
      { name: 'title', type: 'string', description: 'Title' },
      { name: 'message', type: 'string', description: 'Text' },
    ],
    returns: 'true',
    example: "await fp.desktopNotify('Backup', 'Finished without problems');",
    changes: true,
  },
  {
    name: 'notify',
    group: 'Messages',
    description: 'Post a message to a Slack, Discord or Teams webhook.',
    params: [
      { name: 'webhookUrl', type: 'string', description: 'The webhook address from Slack, Discord or Teams' },
      { name: 'message', type: 'string', description: 'Text to post' },
    ],
    returns: 'true',
    example: "await fp.notify(WEBHOOK, 'Backup finished');",
    changes: true,
  },
  {
    name: 'toast',
    group: 'Messages',
    description: 'Show a message in FilePilot.',
    params: [
      { name: 'message', type: 'string', description: 'Text' },
      { name: 'type', type: "'info' | 'success' | 'warning' | 'error'", description: 'Colour', optional: true },
    ],
    returns: 'true',
    example: "fp.toast('Backup finished', 'success');",
    sync: true,
  },
];

/** Calls the sandbox accepts (plus `event`, which is a value). */
export const FP_CALL_NAMES = FP_API.map((c) => c.name);

export function signature(call: FpCall): string {
  return `fp.${call.name}(${call.params.map((p) => p.name + (p.optional ? '?' : '')).join(', ')})`;
}

/** Type declarations for the code editor: hover help and checking. */
export function fpTypeDeclarations(eventFields: Record<string, string[]>): string {
  const doc = (text: string) => `  /** ${text.replace(/\*\//g, '* /')} */\n`;
  const lines: string[] = [
    "/** A saved connection's name (e.g. 'Shop server'), a connection id, or null / 'local' for this computer. */",
    "type Where = string | null;",
    'interface FilePilotScriptApi {',
  ];
  for (const c of FP_API) {
    const params = c.params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
    const ret = c.sync ? c.returns : `Promise<${c.returns}>`;
    const paramDocs = c.params.map((p) => `\n   * @param ${p.name.replace('...', '')} ${p.description}`).join('');
    lines.push(`  /** ${c.description}${paramDocs}\n   * @example ${c.example.split('\n')[0]} */`);
    lines.push(`  ${c.name}(${params}): ${ret};`);
  }
  const fields = Array.from(new Set(Object.values(eventFields).flat()));
  lines.push(doc('What started this run, when an automation or a workflow trigger runs the script; null when run by hand.'));
  lines.push(`  readonly event: null | { type: string; ${fields.map((f) => `${f}?: any;`).join(' ')} };`);
  lines.push('}');
  lines.push('declare const fp: FilePilotScriptApi;');
  return lines.join('\n');
}
