// Pack the plugin into dist/<id>-<version>.zip, as FilePilot installs it,
// and print its entry for a plugin catalogue (registry.json).
// Usage: node scripts/package.mjs [download URL of the zip]
//
// The zip holds manifest.json, the entry file, README.md and LICENSE, plus
// any folders listed in FILES below (images, fonts, …). Never tests or
// node_modules.
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
/** Extra files or folders to ship, e.g. ['assets']. */
const FILES = [];

// ── A small zip writer (stored, no compression: plugins are a few KB) ──────
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  // A fixed date (1 Jan 2026) so the same files give the same zip and hash.
  const time = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, data] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

async function collect(path, out) {
  const full = join(root, path);
  if ((await stat(full)).isDirectory()) {
    for (const name of (await readdir(full)).sort()) await collect(join(path, name), out);
  } else {
    out.push([relative(root, full).replace(/\\/g, '/'), await readFile(full)]);
  }
}

const names = ['manifest.json', manifest.entry || 'index.js', 'README.md', 'LICENSE', ...FILES];
const files = [];
for (const name of names) {
  await stat(join(root, name)).then(
    () => collect(name, files),
    () => {
      if (name === 'manifest.json' || name === (manifest.entry || 'index.js')) throw new Error(`${name} is missing`);
    },
  );
}
const bytes = zip(files);
const file = `${manifest.id}-${manifest.version}.zip`;
await mkdir(join(root, 'dist'), { recursive: true });
await writeFile(join(root, 'dist', file), bytes);

/** What a plugin adds, in the words FilePilot uses. */
const c = manifest.contributes || {};
const adds = [
  ...(manifest.protocol ? [`Add ${manifest.protocol.name || manifest.protocol.scheme} connections`] : []),
  ...(c.steps || []).map((s) => `Workflow step “${s.title}”`),
  ...(c.commands || []).map((s) => `“${s.title}” in the right-click menu`),
  ...(c.previews || []).map((p) => `Previews of ${p.extensions.map((e) => `.${e}`).join(', ')} files`),
];
const entry = {
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  description: manifest.description,
  author: manifest.author,
  homepage: manifest.homepage,
  download: process.argv[2] || `https://…/${file}`,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  tags: manifest.tags || [],
  min_app_version: manifest.min_app_version,
  permissions: manifest.permissions || [],
  adds,
};
await writeFile(join(root, 'dist', 'registry-entry.json'), `${JSON.stringify(entry, null, 2)}\n`);
console.log(`dist/${file} (${files.map(([n]) => n).join(', ')})`);
console.log(`SHA-256 ${entry.sha256}`);
console.log('Catalogue entry: dist/registry-entry.json');
