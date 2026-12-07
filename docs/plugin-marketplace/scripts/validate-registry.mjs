// Check registry.json: every entry must download, match its SHA-256 and
// contain a manifest.json with the same id. Usage: node scripts/validate-registry.mjs
// Needs Node 18+ (fetch) and the `unzip` command.
import { readFile, writeFile, mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ID = /^[A-Za-z0-9._-]{1,128}$/;
const registry = JSON.parse(await readFile(new URL('../registry.json', import.meta.url), 'utf8'));
if (!Array.isArray(registry.plugins)) throw new Error('registry.json needs a "plugins" list');

let failed = 0;
const seen = new Set();
const fail = (id, msg) => {
  failed++;
  console.error(`✗ ${id}: ${msg}`);
};

for (const p of registry.plugins) {
  const id = p.id ?? '(no id)';
  if (!ID.test(p.id ?? '') || p.id === '.' || p.id === '..') { fail(id, 'invalid id'); continue; }
  if (seen.has(p.id)) { fail(id, 'duplicate id'); continue; }
  seen.add(p.id);
  if (!p.name || !p.version) { fail(id, 'name and version are required'); continue; }
  if (!/^https:\/\//.test(p.download ?? '')) { fail(id, 'download must be an https:// URL'); continue; }
  if (!/^[0-9a-f]{64}$/i.test(p.sha256 ?? '')) { fail(id, 'sha256 must be 64 hex characters'); continue; }

  const res = await fetch(p.download, { redirect: 'follow' });
  if (!res.ok) { fail(id, `download answered ${res.status}`); continue; }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > 25 * 1024 * 1024) { fail(id, 'zip is larger than 25 MB'); continue; }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash.toLowerCase() !== p.sha256.toLowerCase()) { fail(id, `sha256 is ${hash}`); continue; }

  const dir = await mkdtemp(join(tmpdir(), 'fp-plugin-'));
  try {
    const zip = join(dir, 'plugin.zip');
    await writeFile(zip, bytes);
    execFileSync('unzip', ['-q', zip, '-d', join(dir, 'x')]);
    let root = join(dir, 'x');
    const top = await readdir(root);
    if (!top.includes('manifest.json') && top.length === 1 && (await stat(join(root, top[0]))).isDirectory()) {
      root = join(root, top[0]);
    }
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    if (manifest.id !== p.id) { fail(id, `manifest id is "${manifest.id}"`); continue; }
    const listed = Array.isArray(p.permissions) ? p.permissions : [];
    const extra = (manifest.permissions ?? []).filter((x) => !listed.includes(x));
    if (extra.length) { fail(id, `manifest asks for permissions the catalogue does not list: ${extra.join(', ')}`); continue; }
    if (manifest.version && manifest.version !== p.version) {
      console.warn(`! ${id}: manifest version ${manifest.version} differs from the catalogue's ${p.version}`);
    }
    console.log(`✓ ${id} ${p.version}`);
  } catch (e) {
    fail(id, `could not read the plugin: ${e.message}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (failed) {
  console.error(`${failed} problem(s).`);
  process.exit(1);
}
console.log(`All ${registry.plugins.length} entries are valid.`);
