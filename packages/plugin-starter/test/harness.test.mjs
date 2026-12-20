// How to test settings, panels and connection types, shown on the small
// plugin in test/fixtures/everything. Run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlugin } from './harness.mjs';

const dir = new URL('./fixtures/everything/', import.meta.url);

test('settings: from manifest.json and the code, with their defaults', async () => {
  const plugin = await loadPlugin({ dir });
  assert.deepEqual(
    plugin.settings().map((s) => s.key),
    ['greeting', 'shout', 'lang'],
  );
  // Not filled in yet: the default.
  assert.equal((await plugin.runStep('greet', { who: 'Sam' })).message, 'Hello, Sam');
  // As the user fills them in on the plugin's page.
  plugin.setSetting('greeting', 'Hi');
  plugin.setSetting('shout', true);
  assert.equal((await plugin.runStep('greet', { who: 'Sam' }, { testRun: true })).message, 'HI, SAM');
  // Or set from the start.
  const quiet = await loadPlugin({ dir, settings: { greeting: 'Hey' } });
  assert.equal((await quiet.runStep('greet', { who: 'Al' })).message, 'Hey, Al');
});

test('panels: draw, and click buttons with the inputs', async () => {
  const plugin = await loadPlugin({ dir });
  assert.match(await plugin.renderPanel('notes'), /0 note\(s\)/);
  const { redraw, html } = await plugin.panelAction('notes', 'add', { text: '<b>buy milk</b>' });
  assert.equal(redraw, true);
  assert.match(html, /1 note\(s\)/);
  assert.ok(html.includes('&lt;b>buy milk'));
  // onAction returned false: FilePilot keeps the panel as it is.
  assert.deepEqual(await plugin.panelAction('notes', 'nothing'), { redraw: false, html: undefined });
});

test('connection type: folders, uploads, downloads, renames', async () => {
  const plugin = await loadPlugin({ dir });
  const conn = await plugin.connect({ host: 'example' });
  assert.equal(conn.capabilities.can_rename, true);
  await conn.mkdir('/docs');
  await conn.write('/docs/a.txt', 'hello world', { chunkSize: 5 });
  const [folder] = await conn.list('/');
  assert.equal(folder.entry_type, 'directory');
  assert.deepEqual(
    (await conn.list('/docs')).map((e) => [e.name, e.size]),
    [['a.txt', 11]],
  );
  assert.equal(await conn.readText('/docs/a.txt'), 'hello world');
  assert.equal(new TextDecoder().decode(await conn.read('/docs/a.txt', 6)), 'world');
  await conn.rename('/docs/a.txt', '/docs/b.txt');
  assert.equal((await conn.stat('/docs/b.txt')).size, 11);
  await assert.rejects(conn.read('/docs/a.txt'), /No such file/);
  await conn.delete('/docs/b.txt');
  assert.deepEqual(await conn.list('/docs'), []);
});

test('the harness says what FilePilot would not accept', async () => {
  const plugin = await loadPlugin({ dir });
  const conn = await plugin.connect();
  // A listing entry without its full path, for example.
  plugin.registered.protocol.handler.stat = async () => ({ name: 'x', entry_type: 'file' });
  await assert.rejects(conn.stat('/x'), /"path" must be the full path/);
});

test('settings: the Test button, and choices the plugin fills in', async () => {
  const plugin = await loadPlugin({ dir });
  assert.deepEqual(await plugin.settingChoices('lang'), [
    { value: 'en', label: 'English' },
    { value: 'fr', label: 'fr' },
  ]);
  assert.deepEqual(await plugin.check(), { ok: false, message: 'Choose a language', details: ['Settings → Language'] });
  plugin.setSetting('lang', 'fr');
  assert.deepEqual(await plugin.check(), { ok: true, message: 'Greeting in fr', details: [] });
});

test('commands that ask: the answers, cancelling, and never in workflow steps', async () => {
  const plugin = await loadPlugin({ dir });
  // Unanswered fields keep their defaults, as the dialog starts with them.
  assert.equal((await plugin.runCommand('stamp', ['/a.txt'])).message, 'OK: a.txt');
  const loud = await plugin.runCommand('stamp', ['/a.txt', '/b.txt'], { answers: { word: 'done', loud: true } });
  assert.equal(loud.message, 'DONE: a.txt, b.txt');
  assert.equal(loud.asked[0].title, 'Stamp');
  // Cancel: the command returns nothing, and FilePilot says nothing.
  assert.equal((await plugin.runCommand('stamp', ['/a.txt'], { answers: null })).message, undefined);
});
