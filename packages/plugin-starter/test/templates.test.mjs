// The templates of New plugin… (templates/), run as FilePilot runs them.
// node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { loadPlugin, nodeNet } from './harness.mjs';

const dir = (t) => new URL(`../templates/${t}/`, import.meta.url);

test('panel app: notes added in a dialog, kept with the plugin, opened in a tab, removed after asking', async () => {
  const p = await loadPlugin({ dir: dir('panel') });
  assert.match(await p.renderPanel('main'), /No notes yet/);
  assert.match((await p.panelAction('main', 'new')).html, /<fp-dialog heading="New note" open/);
  const added = await p.panelAction('main', 'add', { title: ' Backups ', text: 'Every night at **2:00**' });
  assert.deepEqual(added.toast, { text: 'Note added', tone: 'ok' });
  assert.doesNotMatch(added.html, /<fp-dialog/);
  const [note] = p.record.storage.notes;
  assert.equal(note.title, 'Backups');
  assert.deepEqual(p.record.parts.lists.notes.rows.map((r) => r.label), ['Backups']);
  assert.deepEqual(p.record.badges.main, { badge: '1', tone: undefined });
  await p.panelAction('main', `open:${note.id}`);
  const tab = p.record.tabs.at(-1);
  assert.deepEqual([tab.panelId, tab.title], ['note', 'Backups']);
  assert.match(await p.renderPanel('note', { state: tab.state }), /<fp-markdown>Every night at \*\*2:00\*\*<\/fp-markdown>/);
  await p.panelAction('main', 'copy');
  assert.equal(p.record.ui.at(-1).asked, '# Backups\n\nEvery night at **2:00**\n');
  const declined = await loadPlugin({ dir: dir('panel'), storage: { notes: [note] }, ui: { confirm: false } });
  await declined.panelAction('main', 'clear');
  assert.equal(declined.record.storage.notes.length, 1);
  await p.panelAction('main', 'clear');
  assert.deepEqual(p.record.storage.notes, []);
});

test('service over the network: connects, sends lines, shows the answers as a log', async () => {
  const server = net.createServer((s) => {
    s.write('+READY\r\n');
    s.on('data', (d) => s.write(`+${String(d).trim().toUpperCase()}\r\n`));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const link = nodeNet();
  try {
    const p = await loadPlugin({ dir: dir('service'), net: link });
    assert.match(await p.renderPanel('main'), /Directly from this computer/);
    await p.panelAction('main', 'connect', { host: '127.0.0.1', port: String(port), tls: false, via: '' });
    await p.panelAction('main', 'send', { line: 'ping' });
    const lines = p.record.parts.logs.out.map((l) => l.text);
    assert.deepEqual(lines.slice(0, 4), [`Connected to 127.0.0.1:${port}`, '+READY', '> ping', '+PING']);
    assert.equal(p.record.storage.port, String(port));
  } finally {
    link.closeAll();
    server.close();
  }
});

test('connection type: lists, uploads, downloads and renames its files', async () => {
  const p = await loadPlugin({ dir: dir('connection') });
  const fs = await p.connect();
  assert.deepEqual((await fs.list('/')).map((e) => e.name), ['hello.txt']);
  await fs.write('/notes.txt', 'hi there', { chunkSize: 3 });
  await fs.rename('/notes.txt', '/n.txt');
  assert.equal(await fs.readText('/n.txt'), 'hi there');
});

test('file preview: a .csv as a table, quoted values kept whole, text escaped', async () => {
  const p = await loadPlugin({ dir: dir('preview'), files: { '/a.csv': 'name,note\n"Lovelace, Ada","<b>first</b>"\n' } });
  const html = await p.renderPreview('csv-table', '/a.csv');
  assert.match(html, /<th>name<\/th><th>note<\/th>/);
  assert.match(html, /<td>Lovelace, Ada<\/td><td>&lt;b&gt;first&lt;\/b&gt;<\/td>/);
});
