// @ts-check
// A small plugin with a setting, a panel and a connection type, for
// test/harness.test.mjs. Not part of your plugin: delete it if you like.

FilePilotAPI.registerSetting('shout', { label: 'Shout', type: 'boolean', default: false });
FilePilotAPI.registerSetting('lang', { label: 'Language', type: 'select', required: true, options: async () => [{ value: 'en', label: 'English' }, 'fr'] });

// Test settings: says what works, or what to fix.
FilePilotAPI.registerCheck(async () => {
  const lang = await FilePilotAPI.getSetting('lang');
  if (!lang) return { ok: false, message: 'Choose a language', details: ['Settings → Language'] };
  return `Greeting in ${lang}`;
});

// A command that asks first.
FilePilotAPI.registerCommand('stamp', async (ctx) => {
  const answer = await ctx.ask({ title: 'Stamp', fields: [{ key: 'word', label: 'Word', default: 'OK' }, { key: 'loud', label: 'Loud', type: 'toggle' }] });
  if (!answer) return;
  const word = answer.loud ? String(answer.word).toUpperCase() : String(answer.word);
  return `${word}: ${ctx.files.map((f) => f.name).join(', ')}`;
});

FilePilotAPI.registerStep('greet', async (params) => {
  const greeting = (await FilePilotAPI.getSetting('greeting')) ?? 'Hi';
  const text = `${greeting}, ${params.who}`;
  return (await FilePilotAPI.getSetting('shout')) === 'true' ? text.toUpperCase() : text;
});

/** @type {string[]} */
const notes = [];
FilePilotAPI.registerPanel('notes', {
  title: 'Notes',
  icon: 'List',
  render: () => `<p>${notes.length} note(s)</p><ul>${notes.map((n) => `<li>${n.replace(/</g, '&lt;')}</li>`).join('')}</ul>
    <input name="text"><button data-action="add">Add</button><button data-action="nothing">Nothing</button>`,
  onAction: (action, values) => {
    if (action !== 'add') return false;
    notes.push(String(values.text ?? ''));
  },
});

// A connection type keeping its files in memory.
/** @type {Map<string, Uint8Array | null>} path → content, null for a folder */
const disk = new Map([['/', null]]);
const parent = (/** @type {string} */ p) => p.replace(/\/[^/]+$/, '') || '/';
const entry = (/** @type {string} */ path) => {
  const data = disk.get(path);
  if (data === undefined) throw new Error(`No such file: ${path}`);
  return {
    name: path.split('/').pop() || '/',
    path,
    entry_type: /** @type {'file' | 'directory'} */ (data === null ? 'directory' : 'file'),
    size: data === null ? null : data.length,
    modified: new Date(0).toISOString(),
  };
};

FilePilotAPI.registerProtocol('memfs', {
  connect: async () => ({ capabilities: { can_rename: true } }),
  listDir: async (path) => [...disk.keys()].filter((p) => p !== '/' && parent(p) === path).sort().map(entry),
  stat: async (path) => entry(path),
  mkdir: async (path) => void disk.set(path, null),
  rmdir: async (path) => void disk.delete(path),
  deleteFile: async (path) => void disk.delete(path),
  rename: async (from, to) => {
    disk.set(to, /** @type {Uint8Array | null} */ (disk.get(from)));
    disk.delete(from);
  },
  // Sends the file in chunks of 4 bytes, as a real connection sends parts.
  readFile: async (path, offset, onChunk, onEnd, onError) => {
    const data = disk.get(path);
    if (!data) return onError(new Error(`No such file: ${path}`));
    for (let i = offset; i < data.length; i += 4) await onChunk(data.slice(i, i + 4));
    onEnd();
  },
  writeFileStart: async (path) => {
    /** @type {Uint8Array[]} */
    const parts = [];
    return {
      writeChunk: (chunk) => void parts.push(chunk),
      writeEnd: () => {
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
          all.set(p, at);
          at += p.length;
        }
        disk.set(path, all);
      },
    };
  },
});
