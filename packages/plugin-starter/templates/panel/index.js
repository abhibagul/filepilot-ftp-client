// @ts-check
// My plugin: a FilePilot plugin.
// A side panel of notes kept with the plugin (FilePilotAPI.storage), a dialog to add one, each note opened in a
// tab as Markdown. Built only from the plugin kit's parts (Plugins → ⋯ → Plugin guide → Plugin kit).
// FilePilot reloads it every time you save this file.

/** @typedef {{ id: string, title: string, text: string, at: number }} Note */

let adding = false;

/** @param {unknown} s */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** @returns {Promise<Note[]>} */
const load = () => FilePilotAPI.storage?.get('notes', []) ?? Promise.resolve([]);

/** @param {Note[]} notes */
async function save(notes) {
  await FilePilotAPI.storage?.set('notes', notes);
  // Their count on the panel's button.
  await FilePilotAPI.panel('main').setBadge(notes.length || null);
}

FilePilotAPI.registerPanel('main', {
  title: 'Notes',
  icon: 'FileText',
  async render() {
    const notes = await load();
    const list = notes.length
      ? '<fp-list data-list="notes" data-action="open" style="height:360px"></fp-list>'
      : '<div class="fp-empty"><i data-icon="FileText"></i><h2>No notes yet</h2><p>Server details, commands, to-dos: kept here.</p><button class="primary small" data-action="new"><i data-icon="Plus"></i> New note</button></div>';
    const dialog = adding
      ? `<fp-dialog heading="New note" open data-close="cancel">
          <label class="fp-field"><span>Title</span><input name="title" data-required data-maxlength="80" placeholder="prod-web backups"></label>
          <label class="fp-field"><span>Text</span><textarea name="text" rows="6" placeholder="Markdown: **bold**, - lists, \`code\`"></textarea></label>
          <footer><button class="quiet" data-action="cancel">Cancel</button><button class="primary" data-action="add">Add note</button></footer>
        </fp-dialog>`
      : '';
    return {
      html: `<div class="fp-row"><button class="primary" data-action="new"><i data-icon="Plus"></i> New note</button><span class="fp-spacer"></span>
          <button class="quiet icon" data-menu="more" aria-label="More"><i data-icon="Ellipsis"></i></button></div>
        ${list}${dialog}
        <fp-menu id="more"><button data-action="copy" data-icon="Copy">Copy all as Markdown</button><hr><button class="danger" data-action="clear" data-icon="Trash2">Remove all…</button></fp-menu>`,
      lists: notes.length ? { notes: { rows: notes.map((n) => ({ id: n.id, label: n.title, sub: new Date(n.at).toLocaleString(), icon: 'FileText' })) } } : undefined,
    };
  },
  async onAction(action, values, ctx) {
    if (action === 'new') adding = true;
    else if (action === 'cancel') adding = false;
    else if (action === 'add') {
      // The fields were checked already (data-required): the title is there.
      const notes = await load();
      notes.unshift({ id: String(Date.now()), title: String(values.title).trim(), text: String(values.text ?? ''), at: Date.now() });
      await save(notes);
      adding = false;
      return { toast: { text: 'Note added', tone: 'ok' } };
    } else if (action.startsWith('open:')) {
      const note = (await load()).find((n) => n.id === action.slice(5));
      if (note && ctx) await ctx.openTab('note', { title: note.title, state: { id: note.id } });
      return false;
    } else if (action === 'copy') {
      const notes = await load();
      await FilePilotAPI.ui?.copy(notes.map((n) => `# ${n.title}\n\n${n.text}\n`).join('\n'));
      return { toast: { text: `Copied ${notes.length} notes`, tone: 'ok' } };
    } else if (action === 'clear') {
      const answer = await FilePilotAPI.ui?.confirm({ title: 'Remove all notes?', text: 'They cannot be brought back.', danger: true, confirmLabel: 'Remove all' });
      if (answer?.ok) await save([]);
    }
  },
});

// A note in a tab (manifest: "tabOnly"), opened with ctx.openTab.
FilePilotAPI.registerPanel('note', {
  title: 'Note',
  async render(ctx) {
    const note = (await load()).find((n) => n.id === ctx?.state?.id);
    if (!note) return '<div class="fp-empty"><i data-icon="FileText"></i><h2>This note was removed</h2></div>';
    return `<div class="fp-stack" style="max-width:760px">
      <h1>${esc(note.title)}</h1><p class="fp-muted">${esc(new Date(note.at).toLocaleString())}</p>
      <fp-markdown>${esc(note.text)}</fp-markdown></div>`;
  },
});
