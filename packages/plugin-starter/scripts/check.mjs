// Checks manifest.json and the code before you publish: what FilePilot would refuse, what it registers,
// and the permissions: asked for but never used, used but not asked for, or without a reason people read.
// Usage: npm run check (after the type check)
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const entry = manifest.entry || 'index.js';
let code = '';
try {
  code = await readFile(join(root, entry), 'utf8');
} catch {
  // Said below.
}

const errors = [];
const warnings = [];
const ok = [];

// ── The manifest ──
const PERMISSIONS = ['network', 'files:read', 'files:write', 'ssh', 'uploads', 'programs', 'proxy', 'git', 'database', 'sockets'];
if (!/^[A-Za-z0-9._-]{3,128}$/.test(manifest.id ?? '')) errors.push('"id": 3 to 128 letters, digits, . _ - (e.g. com.yourname.tool)');
if (String(manifest.id).startsWith('local.') || String(manifest.id).startsWith('com.example.')) warnings.push(`"id" is ${manifest.id}: give it one of your own (com.yourname.tool) before publishing`);
if (!manifest.name) errors.push('"name" is missing');
if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? '')) errors.push('"version": three numbers, e.g. 1.0.0');
if (!manifest.description) warnings.push('"description" is empty: one line saying what it does');
if (!code) errors.push(`The entry file ${entry} is missing or empty`);
if (manifest.accent && !/^#[0-9a-fA-F]{6}$/.test(manifest.accent)) errors.push('"accent": a colour as #rrggbb');
const asked = manifest.permissions ?? [];
for (const p of asked) if (!PERMISSIONS.includes(p)) errors.push(`Unknown permission "${p}": ${PERMISSIONS.join(', ')}`);
if (manifest.icon && /\.(png|svg)$/i.test(manifest.icon)) {
  const s = await stat(join(root, manifest.icon)).catch(() => null);
  if (!s) errors.push(`"icon": ${manifest.icon} is not in the folder`);
  else if (s.size > 64 * 1024) errors.push(`"icon": ${manifest.icon} is ${Math.round(s.size / 1024)} KB; at most 64 KB`);
}
if (!errors.length) ok.push('manifest.json is complete');

// ── What it registers ──
const registered = (fn, id) => new RegExp(`${fn}\\(\\s*['"\`]${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`).test(code);
const lists = [
  ['steps', 'registerStep', manifest.contributes?.steps],
  ['commands', 'registerCommand', manifest.contributes?.commands],
  ['previews', 'registerPreview', manifest.contributes?.previews],
  ['folderViews', 'registerFolderView', manifest.contributes?.folderViews],
  ['panels', 'registerPanel', manifest.panels],
];
for (const [what, fn, list] of lists) for (const { id } of list ?? []) if (!registered(fn, id)) errors.push(`manifest.json lists ${what} "${id}", but ${entry} never calls ${fn}('${id}', …)`);
if (manifest.protocol && !/registerProtocol\(/.test(code)) errors.push('manifest.json has "protocol", but the code never calls registerProtocol');
if (!errors.length) ok.push('the code registers what manifest.json lists');

// ── Permissions ──
const USES = {
  network: /FilePilotAPI\.http\(|\bfetch\(/,
  sockets: /FilePilotAPI\.net\b/,
  'files:read': /\b(readFile|readText|localCopy|pickFile|pickFolder|registerDecorations|registerPreview)\(|ctx\.list\(|events\.on\(\s*['"](folder|selection)-changed/,
  'files:write': /\b(writeFile|saveFile)\(/,
  ssh: /\.ssh\(|\.terminal\(|\.openFolder\(|openConnection\(/,
  uploads: /\bonUpload\(|\bonChange\(/,
  programs: /\b(launch|findProgram|startProgram|programStatus|stopProgram|dataFolder)\(/,
  proxy: /\b(setRoute|probeProxy|tryConnection|reconnect)\(|FilePilotAPI\.connections\(/,
  git: /ctx\.git\(/,
  database: /FilePilotAPI\.(db|mongo)\b|\b(openDatabase|openMongo|dumpDatabase|importDatabase|copyDatabase|mongoBackup)\(/,
};
const reasons = manifest.permission_reasons ?? {};
for (const p of asked) {
  if (USES[p] && !USES[p].test(code)) warnings.push(`"${p}" is asked for, but the code never seems to use it: people see every permission before they install`);
  if (!reasons[p]) warnings.push(`"${p}" has no reason in "permission_reasons": a sentence people read before installing`);
}
for (const [p, re] of Object.entries(USES)) if (!asked.includes(p) && re.test(code)) errors.push(`The code seems to use "${p}", which manifest.json does not ask for: FilePilot will refuse those calls`);
if (!warnings.some((w) => w.includes('asked for')) && !errors.some((e) => e.includes('does not ask for'))) ok.push(asked.length ? `every permission is used (${asked.join(', ')})` : 'it asks for no permissions');

for (const line of ok) console.log(`✔ ${line}`);
for (const line of warnings) console.log(`! ${line}`);
for (const line of errors) console.log(`✖ ${line}`);
if (errors.length) process.exit(1);
