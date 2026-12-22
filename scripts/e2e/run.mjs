// End-to-end tests: the real FilePilot app runs workflows against real servers.
//
// The app is a build with the test hooks (src/e2e/hooks.ts) and its own
// identifier, so it never shares data with an installed FilePilot:
//   npm run tauri build -- --debug --no-bundle --config '{"identifier":"com.filepilot.e2e","build":{"beforeBuildCommand":"npm run build:e2e"}}'
// The servers come from tests/servers/docker-compose.yml. Then:
//   FILEPILOT_APP=target/debug/filepilot node scripts/e2e/run.mjs
//
// Settings (environment):
//   FILEPILOT_APP    the app to test (required)
//   E2E_SERVERS      which test servers to use: sftp,ftp,ftps,s3 (default all;
//                    "none" for this computer only)
//   TAURI_DRIVER     the tauri-driver command (default: tauri-driver)
//   NATIVE_DRIVER    on Windows: path of msedgedriver.exe for tauri-driver
//   E2E_WORDPRESS_PLUGIN  folder of the WordPress helper plugin
//                    (filepilot-plugins/plugins/wordpress): also test it against
//                    the "wordpress" servers of the compose file
//
// The tests talk WebDriver (https://www.w3.org/TR/webdriver2/) to
// tauri-driver, find the main window and call window.__filepilotTest there.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = process.env.FILEPILOT_APP;
if (!APP) {
  console.error('Set FILEPILOT_APP to the FilePilot build to test (see the top of this file).');
  process.exit(2);
}
// The app keeps its data in a folder of its own (see core/src/paths.rs).
const dataDir = mkdtempSync(join(tmpdir(), 'filepilot-e2e-data-'));
process.env.FILEPILOT_DATA_DIR = dataDir;
const PORT = 4444;
const WD = `http://127.0.0.1:${PORT}`;
const RUN = Date.now().toString(36);

// ── The test servers (tests/servers/docker-compose.yml) ───────────────────

const SERVERS = {
  sftp: {
    profile: { name: 'E2E SFTP', protocol: 'sftp', host: '127.0.0.1', port: 2222, username: 'tester', options: { host_key_policy: 'accept_any' } },
    password: 'password',
    base: `/upload/e2e-${RUN}`,
    // atmoz/sftp: the login folder belongs to root, only upload/ is writable,
    // so the bin goes at the top of upload/.
    binIn: '/upload/.filepilot-bin',
  },
  ftp: {
    profile: { name: 'E2E FTP', protocol: 'ftp', host: '127.0.0.1', port: 2121, username: 'tester', options: {} },
    password: 'password',
    base: `/e2e-ftp-${RUN}`,
  },
  ftps: {
    profile: {
      name: 'E2E FTPS',
      protocol: 'ftps',
      host: '127.0.0.1',
      port: 2121,
      username: 'tester',
      options: { ftps_mode: 'explicit', ftps_accept_invalid_certs: 'true' },
    },
    password: 'password',
    base: `/e2e-ftps-${RUN}`,
  },
  s3: {
    profile: {
      name: 'E2E S3',
      protocol: 's3',
      host: 'filepilot-test',
      port: 9090,
      username: 'tester',
      options: { endpoint: 'http://127.0.0.1:9090', region: 'us-east-1' },
    },
    password: 'password123',
    base: `/e2e-${RUN}`,
  },
};
const wanted = (process.env.E2E_SERVERS ?? 'sftp,ftp,ftps,s3')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s && s !== 'none');
for (const s of wanted) if (!SERVERS[s]) throw new Error(`Unknown test server ${s}`);

// ── WebDriver ─────────────────────────────────────────────────────────────

async function wd(method, path, body) {
  const res = await fetch(`${WD}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WebDriver ${method} ${path}: ${res.status} ${JSON.stringify(json.value ?? json).slice(0, 500)}`);
  return json.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startDriver() {
  const args = ['--port', String(PORT)];
  if (process.env.NATIVE_DRIVER) args.push('--native-driver', process.env.NATIVE_DRIVER);
  const driver = spawn(process.env.TAURI_DRIVER || 'tauri-driver', args, { stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 60; i++) {
    try {
      await wd('GET', '/status');
      return driver;
    } catch {
      await sleep(500);
    }
  }
  driver.kill();
  throw new Error('tauri-driver did not start');
}

let session;
/** Call window.__filepilotTest in the app; resolves with what it returns. */
async function app(name, ...args) {
  const out = await wd('POST', `/session/${session}/execute/sync`, {
    script:
      'return window.__filepilotTest.call(arguments[0], arguments[1]).then(' +
      '(r) => ({ ok: true, r: r === undefined ? null : r }),' +
      '(e) => ({ ok: false, e: String((e && e.message) || e) }))',
    args: [name, args],
  });
  if (!out?.ok) throw new Error(`${name}: ${out?.e ?? JSON.stringify(out)}`);
  return out.r;
}

/** Switch to the window with the test hooks (the splash screen has none). */
async function findMainWindow() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    for (const handle of await wd('GET', `/session/${session}/window/handles`).catch(() => [])) {
      await wd('POST', `/session/${session}/window`, { handle }).catch(() => {});
      const ready = await wd('POST', `/session/${session}/execute/sync`, {
        script: 'return !!window.__filepilotTest && window.__filepilotTest.call("ready")',
        args: [],
      }).catch(() => false);
      if (ready === true) return;
    }
    await sleep(1000);
  }
  throw new Error('The FilePilot window with the test hooks did not appear (is FILEPILOT_APP an e2e build?)');
}

// ── Tests ─────────────────────────────────────────────────────────────────

const results = [];
async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✓ ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    console.log(`✗ ${name}\n    ${String(e.stack || e).split('\n').join('\n    ')}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

let stepNo = 0;
const step = (kind, params, extra = {}) => ({ id: `s${++stepNo}`, kind, params, enabled: true, onError: 'stop', ...extra });
const at = (connection, path) => ({ connection, path });
function workflow(name, steps, extra = {}) {
  const now = new Date().toISOString();
  return { id: `e2e-${++stepNo}`, name, enabled: true, trigger: { type: 'manual' }, mode: 'blocks', steps, createdAt: now, updatedAt: now, ...extra };
}
/** Run and expect a status; returns the run. */
async function run(wf, expected = 'success', options = {}) {
  const r = await app('run', wf, options);
  const steps = r.steps.map((s) => `${s.status}: ${s.message ?? ''}`).join(' | ');
  assert(r.status === expected, `“${wf.name}” ended “${r.status}: ${r.message}”, expected ${expected}. Steps: ${steps}\nLog:\n  ${r.log.join('\n  ')}`);
  return r;
}
/** Wait until a saved workflow has `count` finished runs (newest first). */
async function waitForRuns(id, count, seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const runs = await app('runs', id);
    if (runs.length >= count) return runs;
    if (Date.now() > deadline) throw new Error(`Only ${runs.length} run(s) of ${count} after ${seconds} s`);
    await sleep(2000);
  }
}
const names = async (conn, folder) => ((await app('fp', 'list', [conn, folder])) ?? []).map((e) => e.name).sort();
const exists = (conn, path) => app('fp', 'exists', [conn, path]);
const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Files on this computer, made by the test.
const local = mkdtempSync(join(tmpdir(), 'filepilot-e2e-'));
const site = join(local, 'site');
mkdirSync(join(site, 'css'), { recursive: true });
writeFileSync(join(site, 'index.html'), '<h1>Hello from FilePilot</h1>\n');
writeFileSync(join(site, 'css', 'site.css'), 'h1 { color: green }\n');
writeFileSync(join(site, 'draft.tmp'), 'not for the server\n');
writeFileSync(join(local, 'report.txt'), 'quarterly numbers\n');

async function serverTests(key) {
  const s = SERVERS[key];
  const id = await app('saveProfile', s.profile, s.password);
  const base = s.base;
  const label = s.profile.name.replace('E2E ', '');

  await test(`${label}: copy up and down, rename, write, delete`, async () => {
    const down = join(local, `down-${key}`);
    await run(
      workflow(`${label} files`, [
        step('mkdir', { folder: at(id, base) }),
        step('copy', { from: at('local', join(local, 'report.txt')), to: at(id, base) }),
        step('copy', { from: at('local', site), to: at(id, base) }),
        step('rename', { target: at(id, `${base}/report.txt`), newName: 'renamed.txt' }),
        step('write-text', { file: at(id, `${base}/note.txt`), text: '{workflow} wrote this' }),
        step('mkdir', { folder: at('local', down) }),
        step('copy', { from: at(id, `${base}/site`), to: at('local', down) }),
      ])
    );
    const top = await names(id, base);
    assert(sameList(top, ['note.txt', 'renamed.txt', 'site']), `On the server: ${top.join(', ')}`);
    const note = await app('fp', 'readText', [id, `${base}/note.txt`]);
    assert(note === `${label} files wrote this`, `note.txt says “${note}”`);
    const back = readFileSync(join(down, 'site', 'css', 'site.css'), 'utf8');
    assert(back === 'h1 { color: green }\n', `site.css came back as ${JSON.stringify(back)} (${back.length} bytes)`);

    await run(workflow(`${label} delete`, [step('delete', { target: at(id, `${base}/renamed.txt`) })]));
    assert(!(await exists(id, `${base}/renamed.txt`)), 'renamed.txt is still there');
  });

  await test(`${label}: delete moves to the bin, and it comes back`, async () => {
    await run(workflow(`${label} bin setup`, [step('write-text', { file: at(id, `${base}/binned.txt`), text: 'keep me' })]));
    const del = await app('bin', id, 'delete', [`${base}/binned.txt`]);
    assert(del[0]?.item && !del[0].error, `Not moved to the bin: ${JSON.stringify(del)}`);
    if (s.binIn) assert(del[0].item.bin === s.binIn, `In the wrong bin: ${del[0].item.bin}, expected ${s.binIn}`);
    assert(!(await exists(id, `${base}/binned.txt`)), 'binned.txt is still in its folder');
    const listing = await app('bin', id, 'list');
    const it = listing.items.find((i) => i.name === 'binned.txt');
    assert(it && it.original_path.endsWith(`${base}/binned.txt`), `Not listed in the bin: ${JSON.stringify(listing)}`);
    const back = await app('bin', id, 'restore', [it.id]);
    assert(back[0]?.restored_to?.endsWith(`${base}/binned.txt`), `Not put back: ${JSON.stringify(back)}`);
    const text = await app('fp', 'readText', [id, `${base}/binned.txt`]);
    assert(text === 'keep me', `binned.txt came back as “${text}”`);
    // Gone from the bin, which can be emptied.
    const after = await app('bin', id, 'list');
    assert(!after.items.some((i) => i.id === it.id), 'Still in the bin after restoring');
    assert((await app('bin', id, 'delete', [`${base}/binned.txt`]))[0]?.item, 'Not moved to the bin the second time');
    await app('bin', id, 'erase', []);
    assert((await app('bin', id, 'list')).items.length === 0, 'The bin is not empty after emptying it');
  });

  if (key === 'ftp') {
    await test('FTP: a paste copy says the server cannot copy (the app transfers instead)', async () => {
      assert((await app('server', id, 'copyWithin', [`${base}/renamed.txt`, `${base}/renamed - Copy.txt`])) === false, 'FTP claimed to copy on the server');
    });
  }

  await test(`${label}: a test run changes nothing`, async () => {
    const r = await run(
      workflow(`${label} test run`, [
        step('mkdir', { folder: at(id, `${base}/never`) }),
        step('copy', { from: at('local', join(local, 'report.txt')), to: at(id, `${base}/never`) }),
        step('delete', { target: at(id, `${base}/note.txt`) }),
      ]),
      'success',
      { testRun: true }
    );
    assert(r.testRun, 'The run is not marked as a test run');
    assert(!(await exists(id, `${base}/never`)), 'The test run created a folder');
    assert(await exists(id, `${base}/note.txt`), 'The test run deleted note.txt');
  });

  await test(`${label}: a failing step stops the run`, async () => {
    const r = await run(
      workflow(`${label} failure`, [
        step('copy', { from: at(id, `${base}/no-such-file.txt`), to: at('local', local) }),
        step('write-text', { file: at(id, `${base}/after-failure.txt`), text: 'should not exist' }),
      ]),
      'failed'
    );
    assert(r.steps[1]?.status !== 'ok', 'The step after the failure ran');
    assert(!(await exists(id, `${base}/after-failure.txt`)), 'The step after the failure wrote its file');
  });

  await test(`${label}: deploy and nightly backup recipes`, async () => {
    const deploy = await app(
      'recipe',
      'deploy-site',
      { project: site, server: id, remote: `${base}/www`, exclude: '*.tmp', after: '', webhook: '' },
      `${label} deploy`
    );
    // The recipe ends with a desktop notification; leave it out where none can be shown.
    if (process.env.E2E_NO_NOTIFICATIONS) deploy.steps = deploy.steps.filter((x) => x.kind !== 'desktop-notify');
    await run(deploy, 'success', { answer: true });
    const www = await names(id, `${base}/www`);
    assert(sameList(www, ['css', 'index.html']), `Deployed: ${www.join(', ')} (draft.tmp must be left out)`);

    // A second deploy finds nothing new.
    const again = await run(deploy, 'success', { answer: true });
    const sync = again.steps.find((x) => /^0 files copied\b.*\bunchanged/.test(x.message ?? ''));
    assert(sync, `The second deploy did not report “nothing new”: ${again.steps.map((x) => x.message).join(' | ')}`);

    const backups = join(local, `backups-${key}`);
    const backup = await app(
      'recipe',
      'nightly-backup',
      { server: id, remote: `${base}/www`, backups, keep: '2', time: '02:00', webhook: '' },
      `${label} backup`
    );
    await run(backup);
    const dated = readdirSync(backups);
    assert(dated.length === 1, `Backups: ${dated.join(', ')}`);
    assert(existsSync(join(backups, dated[0], 'www', 'index.html')), `The backup has no www/index.html: ${readdirSync(join(backups, dated[0])).join(', ')}`);
  });

  await test(`${label}: share link`, async () => {
    const wf = workflow(`${label} share`, [
      step('write-text', { file: at(id, `${base}/share.txt`), text: 'shared with a link' }),
      step('share-link', { file: at(id, `${base}/share.txt`), hours: 1 }),
    ]);
    if (s.profile.protocol === 's3') {
      const r = await run(wf);
      const url = r.steps[1].message;
      const res = await fetch(url);
      const body = await res.text();
      assert(res.ok && body === 'shared with a link', `The link ${url} answered ${res.status}: ${body.slice(0, 200)}`);
    } else {
      const r = await run(wf, 'failed');
      assert(/only cloud storage/.test(r.message), `Refused for another reason: ${r.message}`);
    }
  });

  if (key === 'sftp') {
    await test(`${label}: a file appearing in a server folder starts a run`, async () => {
      const inbox = `${base}/inbox`;
      await app('fp', 'mkdir', [id, inbox]);
      await app('fp', 'writeText', [id, `${inbox}/there-before.csv`, 'old']);
      const wf = workflow(
        `${label} inbox`,
        [step('write-text', { file: at('trigger', `${base}/{file}.done`), text: '{path} on {server}' })],
        { trigger: { type: 'folder', folder: { connection: id, path: inbox }, pattern: '*.csv', everyMinutes: 1 } }
      );
      await app('saveWorkflow', wf);
      try {
        await sleep(8000); // the first check notes what is there
        await app('fp', 'writeText', [id, `${inbox}/new.csv`, 'new']);
        const runs = await waitForRuns(wf.id, 1, 200);
        assert(runs[0].status === 'success', `The run ended “${runs[0].status}: ${runs[0].message}”`);
        assert(runs[0].trigger === 'A file appeared: new.csv', `Started by “${runs[0].trigger}”`);
        const done = await app('fp', 'readText', [id, `${base}/new.csv.done`]);
        assert(done === `${inbox}/new.csv on E2E SFTP`, `new.csv.done says “${done}”`);
        assert(!(await exists(id, `${base}/there-before.csv.done`)), 'The file that was there before started a run');
      } finally {
        await app('removeWorkflow', wf.id);
      }
    });

    await test(`${label}: a sync notices files changed on both sides`, async () => {
      const src = join(local, 'sync-src');
      mkdirSync(src);
      writeFileSync(join(src, 'page.txt'), 'version 1');
      const wf = workflow(`${label} sync`, [step('sync', { from: at('local', src), to: at(id, `${base}/sync-dest`), exclude: '' })]);
      const first = await run(wf);
      const jobId = first.steps[0].sync?.jobId;
      assert(jobId, 'The sync step has no sync id');
      await sleep(1500);
      writeFileSync(join(src, 'page.txt'), 'version 2, changed here');
      await app('fp', 'writeText', [id, `${base}/sync-dest/page.txt`, 'version 2, changed on the server']);
      const second = await run(wf);
      assert(second.steps[0].sync?.jobId === jobId, 'The second sync has another id: its history is lost');
      assert(/1 conflict/.test(second.steps[0].message ?? ''), `The second sync said: ${second.steps[0].message}`);
      const conflicts = (await app('conflicts')).filter((c) => c.job_id === jobId);
      assert(conflicts.length === 1 && conflicts[0].file_path.endsWith('page.txt'), `Conflicts: ${JSON.stringify(conflicts)}`);
      const kept = await app('fp', 'readText', [id, `${base}/sync-dest/page.txt`]);
      assert(kept === 'version 2, changed on the server', `The server's copy was overwritten: ${kept}`);
    });

    await test(`${label}: production servers need the workflow's consent`, async () => {
      const prodId = await app('saveProfile', { ...s.profile, name: 'E2E production', options: { ...s.profile.options, ui_production: 'true' } }, s.password);
      const write = (allow) =>
        workflow(`Production ${allow ? 'allowed' : 'refused'}`, [step('write-text', { file: at(prodId, `${base}/prod.txt`), text: 'changed' })], {
          allowProduction: allow,
        });
      const refused = await run(write(false), 'failed');
      assert(/production/i.test(refused.message + refused.steps.map((x) => x.message).join(' ')), `Refused for another reason: ${refused.message}`);
      assert(!(await exists(prodId, `${base}/prod.txt`)), 'The refused workflow wrote anyway');
      await run(write(true));
      assert(await exists(prodId, `${base}/prod.txt`), 'The allowed workflow did not write');
    });
  }

  await test(`${label}: clean up`, async () => {
    await run(workflow(`${label} clean up`, [step('delete', { target: at(id, base) })]));
    assert(!(await exists(id, base)), 'The test folder is still there');
  });
}

async function localTests() {
  await test('This computer: a file appearing in a folder starts one run', async () => {
    const inbox = join(local, 'inbox');
    const out = join(local, 'processed');
    mkdirSync(inbox);
    mkdirSync(out);
    writeFileSync(join(inbox, 'there-before.csv'), 'old');
    const wf = workflow('Local inbox', [step('write-text', { file: at('local', join(out, '{file}.done')), text: '{path}' })], {
      trigger: { type: 'folder', folder: { connection: 'local', path: inbox }, pattern: '*.csv' },
    });
    await app('saveWorkflow', wf);
    try {
      await sleep(8000); // the first check notes what is there
      writeFileSync(join(inbox, 'new.csv'), 'new');
      writeFileSync(join(inbox, 'notes.txt'), 'not a csv');
      const runs = await waitForRuns(wf.id, 1, 90);
      await sleep(20_000); // no second run for the same file
      const all = await app('runs', wf.id);
      assert(all.length === 1, `${all.length} runs: ${all.map((r) => r.trigger).join(', ')}`);
      assert(runs[0].status === 'success' && runs[0].trigger === 'A file appeared: new.csv', `Run: ${runs[0].trigger}, ${runs[0].status}: ${runs[0].message}`);
      assert(readFileSync(join(out, 'new.csv.done'), 'utf8') === join(inbox, 'new.csv'), 'new.csv.done has the wrong path');
      assert(readdirSync(out).length === 1, `Processed: ${readdirSync(out).join(', ')}`);
    } finally {
      await app('removeWorkflow', wf.id);
    }
  });


  await test('This computer: copy, zip, unzip, keep newest', async () => {
    const out = join(local, 'out');
    await run(
      workflow('Local files', [
        step('mkdir', { folder: at('local', join(out, 'a')) }),
        step('mkdir', { folder: at('local', join(out, 'b')) }),
        step('mkdir', { folder: at('local', join(out, 'c')) }),
        step('copy', { from: at('local', site), to: at('local', out) }),
        step('zip', { target: at('local', join(out, 'site')), archiveName: 'site.zip' }),
        step('mkdir', { folder: at('local', join(out, 'unpacked')) }),
        step('unzip', { archive: at('local', join(out, 'site.zip')), folder: join(out, 'unpacked') }),
      ])
    );
    assert(existsSync(join(out, 'site', 'css', 'site.css')), 'The copy is missing site/css/site.css');
    const unpacked = readdirSync(join(out, 'unpacked'));
    assert(unpacked.length > 0, 'Nothing was unpacked');

    // Folders a, b, c: keep the newest 1 of the folders named like "?".
    await run(workflow('Keep newest', [step('keep-newest', { in: at('local', out), count: 1, pattern: '?', what: 'folders' })]));
    const left = readdirSync(out).filter((n) => n.length === 1);
    assert(left.length === 1, `Single-letter folders left: ${left.join(', ')}`);
  });
}

/** What SSH servers with a shell offer (0.5.0), on the WordPress container. */
async function sshTests(id) {
  const base = `/home/tester/e2e-${RUN}`;
  const write = async (path, text) => {
    await app('fp', 'mkdir', [id, path.slice(0, path.lastIndexOf('/'))]);
    return app('fp', 'writeText', [id, path, text]);
  };

  await test('SSH: owner and group names', async () => {
    const names = await app('server', id, 'idNames');
    assert(Object.values(names.users).includes('tester'), `No user "tester": ${JSON.stringify(names).slice(0, 300)}`);
    assert(Object.keys(names.groups).length > 0, 'No groups');
  });

  await test('SSH: find what changed, and flag a date set back', async () => {
    await write(`${base}/changed/new.txt`, 'new');
    await write(`${base}/changed/deep/inner.txt`, 'inner');
    await write(`${base}/changed/back.txt`, 'hidden change');
    // Back-dated, as a hack hides a file: changed now, dated 2020.
    await app('fp', 'ssh', [id, `touch -d '2020-01-01 00:00:00' '${base}/changed/back.txt'`]);
    const r = await app('server', id, 'findChanged', [`${base}/changed`, 60]);
    const paths = r.files.map((f) => f.path);
    for (const name of ['new.txt', 'deep/inner.txt', 'back.txt']) {
      assert(paths.includes(`${base}/changed/${name}`), `${name} is missing from ${JSON.stringify(paths)}`);
    }
    assert(r.by_server, 'The server did not search itself (find)');
    const back = r.files.find((f) => f.path.endsWith('/back.txt'));
    assert(new Date(back.modified).getUTCFullYear() === 2020 && Date.now() - new Date(back.changed) < 3_600_000, `Dates of back.txt: ${JSON.stringify(back)}`);
  });

  await test('SSH: create a link, point it elsewhere, never over a file', async () => {
    await write(`${base}/releases/42/version.txt`, '42');
    await write(`${base}/releases/43/version.txt`, '43');
    await app('server', id, 'createLink', ['releases/42', `${base}/current`]);
    assert((await app('fp', 'readText', [id, `${base}/current/version.txt`])) === '42', 'current does not lead to releases/42');
    await app('server', id, 'createLink', ['releases/43', `${base}/current`, true]);
    assert((await app('fp', 'readText', [id, `${base}/current/version.txt`])) === '43', 'current was not moved to releases/43');
    await write(`${base}/real.txt`, 'a real file');
    const refused = await app('server', id, 'createLink', ['releases/42', `${base}/real.txt`, true]).then(
      () => null,
      (e) => String(e)
    );
    assert(refused, 'A link replaced a real file');
    assert((await app('fp', 'readText', [id, `${base}/real.txt`])) === 'a real file', 'real.txt was changed');
  });

  await test('SSH: paste a copy on the server: the server copies the folder itself', async () => {
    await write(`${base}/site/index.html`, 'home');
    await write(`${base}/site/css/a.css`, 'a');
    assert((await app('server', id, 'copyWithin', [`${base}/site`, `${base}/site - Copy`])) === true, 'The server did not copy it itself');
    assert((await app('fp', 'readText', [id, `${base}/site - Copy/css/a.css`])) === 'a', 'The copy is incomplete');
    assert((await app('fp', 'readText', [id, `${base}/site/index.html`])) === 'home', 'The original changed');
    const into = await app('server', id, 'copyWithin', [`${base}/site`, `${base}/site/inner`]).then(() => null, (e) => String(e));
    assert(into && /into itself/.test(into), `A folder was copied into itself: ${into}`);
  });

  await test("SSH: new files and folders get the connection's permissions", async () => {
    const modesId = await app(
      'saveProfile',
      { name: 'E2E SSH modes', protocol: 'sftp', host: '127.0.0.1', port: 2223, username: 'tester', options: { host_key_policy: 'accept_any', upload_file_mode: '640', upload_dir_mode: '750' } },
      'password'
    );
    await app('fp', 'mkdir', [modesId, `${base}/modes/inner`]);
    await app('fp', 'writeText', [modesId, `${base}/modes/inner/new.txt`, 'new']);
    const out = await app('fp', 'ssh', [id, `stat -c '%a %n' ${base}/modes/inner ${base}/modes/inner/new.txt`]);
    const text = String(out.stdout ?? out);
    assert(/^750 .*\/inner$/m.test(text), `The new folder: ${text}`);
    assert(/^640 .*new\.txt$/m.test(text), `The new file: ${text}`);
    // Replaced, a file keeps what it had.
    await app('fp', 'ssh', [id, `chmod 604 ${base}/modes/inner/new.txt`]);
    await app('fp', 'writeText', [modesId, `${base}/modes/inner/new.txt`, 'changed']);
    const again = await app('fp', 'ssh', [id, `stat -c '%a' ${base}/modes/inner/new.txt`]);
    assert(String(again.stdout ?? again).trim() === '604', `A replaced file took the new-file mode: ${JSON.stringify(again)}`);
  });

  await test('SSH: permissions for a whole folder: folders and files each get their own mode', async () => {
    await write(`${base}/perm/a.php`, 'a');
    await write(`${base}/perm/sub/b.css`, 'b');
    const done = await app('server', id, 'chmodTree', [`${base}/perm`, '750', '640']);
    assert(done.by_server && done.folders === 2 && done.files === 2, `Unexpected summary: ${JSON.stringify(done)}`);
    const modes = await app('fp', 'ssh', [id, `stat -c '%a %n' ${base}/perm ${base}/perm/sub ${base}/perm/a.php ${base}/perm/sub/b.css`]);
    const text = String(modes.stdout ?? modes);
    // A folder may keep its set-group-ID bit (2750): GNU chmod keeps it on folders, as on shared hosting.
    assert(/^[0-7]?750 .*\/perm$/m.test(text) && /^[0-7]?750 .*\/sub$/m.test(text), `Folders: ${text}`);
    assert(/^640 .*a\.php$/m.test(text) && /^640 .*b\.css$/m.test(text), `Files: ${text}`);
    const bad = await app('server', id, 'chmodTree', [`${base}/perm`, '79x', '644']).then(() => null, (e) => String(e));
    assert(bad && /Not a permission mode/.test(bad), `A bad mode was taken: ${bad}`);
  });

  await test('SSH: download packed (pack, download, unpack, clean up)', async () => {
    for (let i = 0; i < 40; i++) await write(`${base}/many/f${i}.txt`, `file ${i}`);
    await write(`${base}/many/sub/deep.txt`, 'deep');
    const into = mkdtempSync(join(tmpdir(), 'filepilot-e2e-packed-'));
    try {
      await app('server', id, 'downloadPacked', [`${base}/many`, into]);
      const got = join(into, 'many');
      assert(existsSync(join(got, 'f39.txt')) && readFileSync(join(got, 'f7.txt'), 'utf8') === 'file 7', 'The files did not arrive');
      assert(readFileSync(join(got, 'sub', 'deep.txt'), 'utf8') === 'deep', 'The subfolder did not arrive');
      // Nothing left behind on the server or here.
      const left = await app('fp', 'ssh', [id, "ls -d ${TMPDIR:-/tmp}/.filepilot-pack-* 2>/dev/null | wc -l"]);
      assert(String(left.stdout ?? left).trim() === '0', `Packing left files on the server: ${JSON.stringify(left)}`);
      assert(readdirSync(into).length === 1, `More than the folder arrived here: ${readdirSync(into).join(', ')}`);
    } finally {
      rmSync(into, { recursive: true, force: true });
    }
  });

  await test('SSH: clean up', async () => {
    await app('fp', 'delete', [id, base]);
  });
}

async function wordpressTests(pluginDir) {
  const P = 'com.filepilot.wordpress';
  const wp = '/var/www/html';
  const id = await app(
    'saveProfile',
    { name: 'E2E WordPress', protocol: 'sftp', host: '127.0.0.1', port: 2223, username: 'tester', options: { host_key_policy: 'accept_any' } },
    'password'
  );
  const wpStep = (kind, params = {}) => step(`plugin:${P}/${kind}`, { server: id, folder: wp, ...params });

  await test('WordPress: install the helper plugin', async () => {
    await app('installPlugin', pluginDir, P, ['db-backup', 'maintenance', 'clear-cache']);
  });

  await test('WordPress: unattended runs need SSH consent first', async () => {
    const r = await run(workflow('WordPress without consent', [wpStep('clear-cache')]), 'failed');
    assert(/has not been allowed/.test(r.message), `Refused for another reason: ${r.message}`);
    // What "Allow" in the consent question saves.
    // (Kept where a plugin cannot write its own settings.)
    await app('setSetting', `plugin-consent:${P}:ssh-ok:${id}`, 'true');
  });

  await test('WordPress: back up the database', async () => {
    const file = `/tmp/e2e-${RUN}.sql`;
    const r = await run(workflow('WordPress backup', [wpStep('db-backup', { file })]));
    assert(r.steps[0].message === `Exported to ${file}`, `Step said: ${r.steps[0].message}`);
    const sql = await app('fp', 'readText', [id, file]);
    assert(/CREATE TABLE `wp_options`/.test(sql), `The export does not look like the WordPress database: ${String(sql).slice(0, 200)}`);
  });

  await test('WordPress: maintenance mode on and off', async () => {
    // WordPress helper 1.1: the site is a folder (on any connection, FTP too).
    const site = { connection: id, path: wp };
    await run(workflow('Maintenance on', [wpStep('maintenance', { site, mode: 'on' })]));
    assert(await exists(id, `${wp}/.maintenance`), 'No .maintenance file after switching it on');
    await run(workflow('Maintenance off', [wpStep('maintenance', { site, mode: 'off' })]));
    // Off: no file, or one whose time has long passed ($upgrading = 0), which WordPress ignores.
    if (await exists(id, `${wp}/.maintenance`)) {
      const text = String(await app('fp', 'readText', [id, `${wp}/.maintenance`]));
      assert(/\$upgrading\s*=\s*0\s*;/.test(text), `Maintenance mode is still on after switching it off: ${text.slice(0, 200)}`);
    }
  });

  await test('WordPress: clear caches', async () => {
    await run(workflow('Clear caches', [wpStep('clear-cache')]));
  });

  await sshTests(id);

  await test('WordPress: right-click "Check this site"', async () => {
    const message = await app('pluginCommand', P, 'check', [{ name: 'wp-config.php', path: `${wp}/wp-config.php`, isDir: false }], id);
    assert(/^WordPress 6\.7\.1/.test(message ?? ''), `The command said: ${message}`);
  });
}

// ── AI agents: the MCP server runs workflows in the app ───────────────────

/** `filepilot mcp`, as an agent app starts it, with the same data folder. */
function startMcp() {
  const child = spawn(APP, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
  const waiting = new Map();
  let buffer = '';
  let next = 1;
  child.stdin.on('error', () => {}); // writing after it quit: the exit handler reports it
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  // If the server quits, fail what waits for it at once (it used to hang the run).
  let exited = null;
  child.on('exit', (code) => {
    exited = new Error(`filepilot mcp quit (exit code ${code})`);
    for (const reject of rejects.values()) reject(exited);
    rejects.clear();
  });
  const rejects = new Map();
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      if (exited) return reject(exited);
      const id = next++;
      waiting.set(id, (msg) => {
        rejects.delete(id);
        resolve(msg);
      });
      rejects.set(id, reject);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  /** A tool call: { failed, text }. */
  const call = async (name, args) => {
    const r = await request('tools/call', { name, arguments: args });
    return { failed: !!r.result?.isError || !!r.error, text: r.result?.content?.[0]?.text ?? JSON.stringify(r.error) };
  };
  return { request, call, close: () => child.kill() };
}

/** The next question an agent asks the user in the app. */
async function nextAgentQuestion(seconds = 30) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const [q] = await app('agentQuestions');
    if (q) return q;
    if (Date.now() > deadline) throw new Error('No question from the agent appeared in FilePilot');
    await sleep(300);
  }
}

async function agentTests() {
  await test('AI agents: list and run workflows over MCP, with approvals', async () => {
    const out = join(local, 'agent');
    mkdirSync(out, { recursive: true });
    const note = workflow('Agent note', [step('write-text', { file: at('local', join(out, 'note.txt')), text: 'Hello {input.who}' })], {
      inputs: [{ key: 'who', label: 'Who?', type: 'text', default: 'nobody' }],
    });
    const asks = workflow('Agent asks', [step('write-text', { file: at('local', join(out, 'asked.txt')), text: 'allowed' })]);
    const hidden = workflow('Agent hidden', [step('write-text', { file: at('local', join(out, 'hidden.txt')), text: 'x' })]);
    const later = workflow('Agent later', [step('write-text', { file: at('local', join(out, 'later.txt')), text: 'x' })]);
    const all = [note, asks, hidden, later];
    for (const wf of all) await app('saveWorkflow', wf);
    await app('setSetting', 'mcp_enabled', 'true');
    await app('setSetting', 'mcp_workflows', JSON.stringify({ [note.id]: 'run', [hidden.id]: 'none' }));
    // The window copies workflows to the database shortly after saving them.
    await sleep(1500);
    await app('agentQuestions');

    const mcp = startMcp();
    try {
      await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e-agent', version: '1' } });
      const list = await mcp.call('list_workflows', {});
      assert(!list.failed, list.text);
      const listed = JSON.parse(list.text).workflows.map((w) => w.name);
      assert(listed.includes('Agent note') && listed.includes('Agent asks') && !listed.includes('Agent hidden'), `Listed: ${listed.join(', ')}`);

      // "Run without asking": runs in the app, with the agent's answer.
      const ran = await mcp.call('run_workflow', { workflow: 'agent note', inputs: { who: 'the agent' }, wait_seconds: 60 });
      assert(!ran.failed && JSON.parse(ran.text).status === 'success', ran.text);
      const text = readFileSync(join(out, 'note.txt'), 'utf8');
      assert(text === 'Hello the agent', `note.txt says “${text}”`);
      const last = await mcp.call('get_workflow_run', { workflow: 'Agent note' });
      assert(!last.failed && JSON.parse(last.text).run_id === JSON.parse(ran.text).run_id, last.text);

      // "Ask me": the user says no, then yes once.
      const denied = mcp.call('run_workflow', { workflow: 'Agent asks', wait_seconds: 40 });
      const q = await nextAgentQuestion();
      assert(q.kind === 'workflow' && q.connection === 'Agent asks' && String(q.client).startsWith('e2e-agent'), JSON.stringify(q));
      await app('answerAgent', q.id, 'deny');
      const no = await denied;
      assert(no.failed && /did not allow/.test(no.text), no.text);
      assert(!existsSync(join(out, 'asked.txt')), 'The workflow ran although the user said no');

      const allowed = mcp.call('run_workflow', { workflow: 'Agent asks', wait_seconds: 40 });
      await app('answerAgent', (await nextAgentQuestion()).id, 'once');
      const yes = await allowed;
      assert(!yes.failed, yes.text);
      assert(existsSync(join(out, 'asked.txt')), 'The allowed run did not write asked.txt');

      // The user answers after the agent's call returned: it follows the run by its id.
      const early = await mcp.call('run_workflow', { workflow: 'Agent later', wait_seconds: 1 });
      const pending = JSON.parse(early.text);
      assert(!early.failed && pending.status === 'waiting' && pending.run_id, early.text);
      await app('answerAgent', (await nextAgentQuestion()).id, 'once');
      const followed = await mcp.call('get_workflow_run', { run_id: pending.run_id, wait_seconds: 30 });
      assert(!followed.failed && JSON.parse(followed.text).status === 'success', followed.text);
      assert(existsSync(join(out, 'later.txt')), 'The run allowed later did not write later.txt');

      // The agent withdraws a run before the user answers: it never starts.
      rmSync(join(out, 'later.txt'));
      const second = JSON.parse((await mcp.call('run_workflow', { workflow: 'Agent later', wait_seconds: 1 })).text);
      await nextAgentQuestion();
      const withdrawn = await mcp.call('stop_workflow_run', { run_id: second.run_id });
      assert(!withdrawn.failed && JSON.parse(withdrawn.text).status === 'stopped', withdrawn.text);
      const after = await mcp.call('get_workflow_run', { run_id: second.run_id });
      assert(after.failed && /Withdrawn/.test(after.text), after.text);
      await sleep(1000);
      assert(!existsSync(join(out, 'later.txt')), 'The withdrawn run ran');

      // Hidden: as if it did not exist.
      const refused = await mcp.call('run_workflow', { workflow: 'Agent hidden' });
      assert(refused.failed && !existsSync(join(out, 'hidden.txt')), refused.text);
    } finally {
      mcp.close();
      for (const wf of all) await app('removeWorkflow', wf.id);
      await app('setSetting', 'mcp_enabled', 'false');
    }
  });
}

// ── Run ───────────────────────────────────────────────────────────────────

const driver = await startDriver();
let failed = 0;
try {
  session = (
    await wd('POST', '/session', {
      capabilities: { alwaysMatch: { browserName: 'wry', 'tauri:options': { application: APP } } },
    })
  ).sessionId;
  await wd('POST', `/session/${session}/timeouts`, { script: 600_000 });
  await findMainWindow();
  console.log(`FilePilot is up. Servers: ${wanted.join(', ') || 'none'}. Local files in ${local}\n`);

  await localTests();
  await agentTests();
  for (const key of wanted) await serverTests(key);
  if (process.env.E2E_WORDPRESS_PLUGIN) await wordpressTests(process.env.E2E_WORDPRESS_PLUGIN);
  await app('disconnectAll');
} catch (e) {
  console.error(`\nThe tests could not run: ${e.stack || e}`);
  failed++;
} finally {
  if (session) await wd('DELETE', `/session/${session}`).catch(() => {});
  driver.kill();
  rmSync(local, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

failed += results.filter((r) => !r.ok).length;
console.log(`\n${results.filter((r) => r.ok).length} passed, ${results.filter((r) => !r.ok).length} failed.`);
process.exit(failed ? 1 : 0);
