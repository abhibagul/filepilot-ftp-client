// Tests of this plugin: node --test (or npm test).
// The harness loads index.js as FilePilot does; see test/harness.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlugin } from './harness.mjs';

const files = {
  '/notes/todo.txt': 'buy milk\ncall Sam\nship the plugin',
  '/notes/readme.md': 'Two words',
  '/data/prices.csv': 'item,price\napple,1\n<b>pear</b>,2',
};

test('step: counts the lines of the file it is given', async () => {
  const plugin = await loadPlugin({ files });
  const { message, log } = await plugin.runStep('count-lines', { file: plugin.place('/notes/todo.txt') });
  assert.equal(message, '3 lines');
  assert.deepEqual(log, ['/notes/todo.txt has 3 lines']);
  // It changes nothing, so it also runs in test runs.
  assert.equal((await plugin.runStep('count-lines', { file: plugin.place('/notes/todo.txt') }, { testRun: true })).message, '3 lines');
});

test('step: reads only the file it is given', async () => {
  const plugin = await loadPlugin({ files });
  // A step that tried to read another file would fail like this in FilePilot.
  await assert.rejects(plugin.runStep('count-lines', { file: plugin.place('/notes/missing.txt') }), /No such file/);
});

test('command: counts the words of the chosen files', async () => {
  const plugin = await loadPlugin({ files });
  const { message } = await plugin.runCommand('word-count', ['/notes/todo.txt', '/notes/readme.md']);
  assert.equal(message, '9 words in 2 file(s)');
});

test('preview: a table, with the file text escaped', async () => {
  const plugin = await loadPlugin({ files });
  const html = await plugin.renderPreview('csv-table', '/data/prices.csv');
  assert.match(html, /^<table><tr><th>item<\/th><th>price<\/th><\/tr>/);
  assert.ok(html.includes('&lt;b&gt;pear&lt;/b&gt;'));
  assert.ok(!html.includes('<b>'));
});
