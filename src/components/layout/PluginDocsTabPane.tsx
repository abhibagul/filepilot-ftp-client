import { useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { KitGallery } from '../plugins/KitGallery';
import { Globe, Puzzle, Download, ShieldCheck, Power, Rocket, FileJson, Workflow, MousePointerClick, Eye, Server, LayoutPanelLeft, KeyRound, Bug, Send, Code2, Copy, AppWindow, Waypoints, GitBranch, SquareTerminal, Database, Table2, Keyboard, Network, Bell, Radio, FolderOpen, Palette } from 'lucide-react';
import { PERMISSIONS, PERMISSION_TEXT } from '../../lib/pluginContributions';
import { PLUGIN_TYPES, starterFiles } from '../../lib/pluginStarter';
import { PANEL_ICON_NAMES } from '../plugins/PluginParts';
import { useToastStore } from '../../stores/toastStore';

/** The plugin guide: using plugins, and building them. */

const PARTS = [
  {
    title: 'Using plugins',
    sections: [
      { id: 'what', label: 'What plugins add', icon: Puzzle },
      { id: 'install', label: 'Installing', icon: Download },
      { id: 'permissions', label: 'What a plugin may do', icon: ShieldCheck },
      { id: 'manage', label: 'Turning off and removing', icon: Power },
    ],
  },
  {
    title: 'Building plugins',
    sections: [
      { id: 'start', label: 'Start in a minute', icon: Rocket },
      { id: 'manifest', label: 'manifest.json', icon: FileJson },
      { id: 'steps', label: 'Workflow steps', icon: Workflow },
      { id: 'commands', label: 'Commands', icon: MousePointerClick },
      { id: 'keys', label: 'Keyboard shortcuts', icon: Keyboard },
      { id: 'previews', label: 'File previews', icon: Eye },
      { id: 'protocols', label: 'Connection types', icon: Server },
      { id: 'panels', label: 'Panels', icon: LayoutPanelLeft },
      { id: 'web', label: 'Calling the internet', icon: Globe },
      { id: 'programs', label: 'Opening programs', icon: AppWindow },
      { id: 'routes', label: 'Routing connections', icon: Waypoints },
      { id: 'folders', label: 'Folder views and Git', icon: GitBranch },
      { id: 'grids', label: 'Spreadsheets in panels', icon: Table2 },
      { id: 'servers', label: 'Server panels and the terminal', icon: SquareTerminal },
      { id: 'databases', label: 'Databases', icon: Database },
      { id: 'network', label: 'Network connections', icon: Network },
      { id: 'settings', label: 'Settings', icon: KeyRound },
    ],
  },
  {
    title: 'The plugin kit (0.9.1)',
    sections: [
      { id: 'kit', label: 'Panel parts', icon: LayoutPanelLeft },
      { id: 'look', label: 'Your own look', icon: Palette },
      { id: 'ui', label: 'Dialogs, toasts, quick picks', icon: MousePointerClick },
      { id: 'storage', label: 'Storage', icon: Database },
      { id: 'frame', label: 'Badges and the status bar', icon: Bell },
      { id: 'events', label: 'App events and file marks', icon: Radio },
      { id: 'pickers', label: 'Files people pick', icon: FolderOpen },
    ],
  },
  {
    title: 'Testing and publishing',
    sections: [
      { id: 'debug', label: 'Testing and debugging', icon: Bug },
      { id: 'publish', label: 'Publishing', icon: Send },
      { id: 'api', label: 'The whole API', icon: Code2 },
    ],
  },
] as const;

const c = 'px-1 py-0.5 rounded bg-surface-2 border border-border font-mono text-[11px] text-text-primary';

const P = ({ children }: { children: ReactNode }) => <p className="text-[13px] text-text-secondary leading-relaxed">{children}</p>;

function Code({ children, copy = false }: { children: string; copy?: boolean }) {
  return (
    <div className="relative">
      {/* Focusable: long lines scroll sideways with the arrow keys. */}
      <pre tabIndex={0} aria-label="Code example" className="m-0 p-3 rounded-xl bg-surface-1 border border-border text-[11px] font-mono text-text-primary whitespace-pre overflow-x-auto leading-relaxed">{children}</pre>
      {copy && (
        <button
          type="button"
          onClick={() =>
            navigator.clipboard.writeText(children).then(
              () => useToastStore.getState().addToast('Copied', 'success', 1500),
              () => useToastStore.getState().addToast('Could not copy', 'error')
            )
          }
          aria-label="Copy"
          title="Copy"
          className="absolute top-2 right-2 w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary bg-surface-2 border border-border cursor-pointer"
        >
          <Copy size={12} />
        </button>
      )}
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`pguide-${id}`} aria-labelledby={`pguide-${id}-title`} className="space-y-4 scroll-mt-4">
      <h2 id={`pguide-${id}-title`} tabIndex={-1} className="text-lg font-bold text-text-primary focus:outline-none">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Table({ rows, head }: { rows: [string, string][]; head: [string, string] }) {
  return (
    <table className="w-full text-left border-collapse text-[12px]">
      <thead>
        <tr>
          <th className="py-1.5 pr-3 font-semibold text-text-muted border-b border-border">{head[0]}</th>
          <th className="py-1.5 font-semibold text-text-muted border-b border-border">{head[1]}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([a, b]) => (
          <tr key={a} className="align-top">
            <td className="py-1.5 pr-3 border-b border-border">
              <code className={c}>{a}</code>
            </td>
            <td className="py-1.5 border-b border-border text-text-secondary">{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const starter = starterFiles('Word tools');

/** Which the guide's tab shows: the guide, or the plugin kit's gallery (Plugins → ⋯ → Plugin kit). */
export const useDocsView = create<{ view: 'guide' | 'kit' }>(() => ({ view: 'guide' }));

export function PluginDocsTabPane() {
  const view = useDocsView((s) => s.view);
  const tab = (v: 'guide' | 'kit', label: string, Icon: typeof Puzzle) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === v}
      onClick={() => useDocsView.setState({ view: v })}
      className={`h-7 px-3 inline-flex items-center gap-1.5 rounded-md border-none text-xs font-semibold cursor-pointer ${view === v ? 'bg-surface-3 text-text-primary shadow-sm' : 'bg-transparent text-text-secondary hover:text-text-primary'}`}
    >
      <Icon size={13} aria-hidden /> {label}
    </button>
  );
  return (
    <div className="flex-1 flex flex-col min-h-0 bg-surface-2">
      <div className="shrink-0 flex items-center gap-3 px-4 h-11 border-b border-border">
        <div role="tablist" aria-label="Plugin guide or kit" className="flex p-0.5 rounded-lg border border-border bg-surface-1">
          {tab('guide', 'Guide', Puzzle)}
          {tab('kit', 'Plugin kit', LayoutPanelLeft)}
        </div>
        <span className="text-[11.5px] text-text-muted truncate">
          {view === 'kit' ? 'Every part and API, live: try it, copy its code.' : 'How plugins work, and how to make one.'}
        </span>
      </div>
      {view === 'kit' ? (
        <div className="@container flex-1 min-h-0 flex p-3">
          <KitGallery />
        </div>
      ) : (
        <PluginGuide />
      )}
    </div>
  );
}

function PluginGuide() {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState('what');
  const go = (id: string) => {
    setCurrent(id);
    const el = bodyRef.current?.querySelector<HTMLElement>(`#pguide-${id}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };

  return (
    <div className="flex-1 flex min-h-0 bg-surface-2 text-left text-text-primary">
      <nav aria-label="Plugin guide contents" className="w-56 shrink-0 border-r border-border bg-surface-1/50 p-3 overflow-y-auto hidden md:block">
        <div className="flex items-center gap-2 px-2 pt-1 pb-2">
          <Puzzle size={15} className="text-teal-500" aria-hidden />
          <span className="text-sm font-bold">Plugin guide</span>
        </div>
        {PARTS.map((part) => (
          <div key={part.title} className="pt-2">
            <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">{part.title}</div>
            {part.sections.map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => go(s.id)}
                  aria-current={current === s.id ? 'true' : undefined}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs border-none cursor-pointer ${
                    current === s.id ? 'bg-brand-500/12 text-text-primary font-semibold' : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                  }`}
                >
                  <Icon size={13} aria-hidden className={current === s.id ? 'text-brand-500' : 'text-text-muted'} />
                  {s.label}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div ref={bodyRef} className="flex-1 min-w-0 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8 space-y-12">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted -mb-8">Using plugins</div>

          <Section id="what" title="What plugins add">
            <P>Plugins are small add-ons that give FilePilot something new:</P>
            <ul className="list-disc pl-5 space-y-1.5 text-[13px] text-text-secondary">
              <li>
                <b>Workflow steps</b>, like “Clear Cloudflare cache” or “Resize images”, in the blocks of your workflows.
              </li>
              <li>
                <b>Commands</b> in the right-click menu of files or in the command palette (Ctrl+K).
              </li>
              <li>
                <b>File previews</b> for kinds of files FilePilot doesn’t show itself.
              </li>
              <li>
                <b>Connection types</b> for storage FilePilot doesn’t know (a company’s own API, for example), and <b>panels</b> in the sidebar.
              </li>
            </ul>
          </Section>

          <Section id="install" title="Installing">
            <P>
              Open <b>Plugins</b> in the sidebar (the puzzle piece). <i>Installed</i> lists your plugins, <i>Available</i> the catalogue’s:
              click a plugin to see what it adds and may do, or <b>Install</b> it with one click. FilePilot downloads the exact file the
              catalogue reviewed (its fingerprint is checked) and refuses anything else. <b>Reviewed</b> plugins were read line by line by
              FilePilot’s maintainers.
            </P>
            <P>
              <b>⋯ → Install from a folder…</b> installs a plugin someone gave you. Before anything is installed, FilePilot shows what the plugin
              adds and what it may do; install only plugins you trust.
            </P>
          </Section>

          <Section id="permissions" title="What a plugin may do">
            <P>
              Each plugin runs in its own sandbox: no access to your saved connections, passwords, other files or the rest of FilePilot. It
              can only use what it asked for when you installed it:
            </P>
            <div className="rounded-2xl border border-border divide-y divide-border bg-surface-3">
              {PERMISSIONS.map((p) => (
                <div key={p} className="px-4 py-3">
                  <div className="text-xs font-bold text-text-primary">{PERMISSION_TEXT[p].title}</div>
                  <div className="text-[12px] text-text-secondary">{PERMISSION_TEXT[p].detail}</div>
                </div>
              ))}
            </div>
            <P>
              A plugin never decides on its own which files it gets: you choose them (right-click), or a workflow step gives them (the
              places you set in the step). On a production server, FilePilot asks before a plugin may change anything.
            </P>
          </Section>

          <Section id="manage" title="Turning off and removing">
            <P>
              Click a plugin in the Plugins view to open its page: its switch turns it off (its steps then show as “from a plugin that is
              not installed” in workflows until you turn it back on), <b>Remove</b> deletes its files (its settings are kept in case you
              install it again), and <b>Settings</b> and <b>Log</b> show what it lets you set, what it did and why it failed. Right-click
              a plugin for the same. A plugin’s panels each get a button in the activity bar and open in the side panel; drag the panel’s
              edge to make it wider, or open it in a tab.
            </P>
          </Section>

          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted -mb-8 pt-4">Building plugins</div>

          <Section id="start" title="Start in a minute">
            <ol className="list-decimal pl-5 space-y-2 text-[13px] text-text-secondary leading-relaxed">
              <li>
                <b>Plugins → ⋯ → New plugin…</b>: choose what kind (a panel app, workflow steps, a service over the network, a
                connection type, a file preview, or blank), give it a name and a folder. FilePilot makes a working plugin of that kind
                there and loads it.
              </li>
              <li>
                Open the folder in your editor. <code className={c}>filepilot-plugin.d.ts</code> gives it the API’s types.
              </li>
              <li>
                Change <code className={c}>index.js</code> and save: FilePilot reloads the plugin at once (marked <b>Developing</b>).
              </li>
              <li>Try it: a panel app’s button is in the activity bar; workflow steps show among the blocks of a workflow.</li>
              <li>
                Its page (Plugins → the plugin) has an <b>Inspector</b>: every call it makes, how long each took, and for one that failed,
                why and which line of your code made it.
              </li>
            </ol>
            <P>Already have a plugin folder? <b>Plugins → ⋯ → Load a plugin folder…</b> runs it from where it is, with the same reloading.</P>
            <P>
              For a plugin you will publish, start from the <b>plugin starter</b> repository instead
              (github.com/abhibagul/filepilot-plugin-starter, “Use this template”): the same plugin with tests that run it as FilePilot
              does, a type check, and a workflow that publishes each release with its zip and SHA-256. Its types come from the npm package{' '}
              <code className={c}>filepilot-plugin-types</code>, which also checks <code className={c}>manifest.json</code> in your editor.
            </P>
          </Section>

          <Section id="manifest" title="manifest.json">
            <P>Says who the plugin is, what it adds and what it may do. The one “New plugin…” makes:</P>
            <Code copy>{starter['manifest.json']}</Code>
            <Table
              head={['Field', 'Meaning']}
              rows={[
                ['id', 'Unique, letters, digits, . _ - (e.g. com.yourname.tool). Must match the catalogue entry.'],
                ['name, version, description, author', 'Shown in the Plugins view, on the plugin’s page and in the catalogue.'],
                ['icon', 'Its icon in the Plugins view, the catalogue and on its page: a file next to manifest.json (icon.svg or icon.png, square, up to 64 KB, its own colours), or a name from the list under Panels (default: its first panel’s or step’s).'],
                ['README.md, CHANGELOG.md', 'Files next to manifest.json, shown on the plugin’s page (Overview, Changelog) in Markdown. Images and HTML are not shown.'],
                ['entry', 'The JavaScript file (default index.js), inside the folder.'],
                ['permissions', `Any of: ${PERMISSIONS.join(', ')}. Ask for as little as you can.`],
                ['accent', 'Its own colour, "#rrggbb" (FilePilot 0.9.1): its panels use it in place of FilePilot’s green for primary buttons, what is chosen, charts and icons; text on it stays readable, errors and warnings keep FilePilot’s colours.'],
                ['permission_reasons', 'Why it asks for each permission, one short sentence each (at most 200 characters): { "network": "To reach Cloudflare’s API with the token you give it." }. Shown under the permission when people install or update it (FilePilot 0.9.1); FilePilot’s own limits are shown with it.'],
                ['contributes.steps', 'Workflow steps (see below).'],
                ['contributes.commands', 'Right-click and palette commands.'],
                ['contributes.previews', 'File previews.'],
                ['protocol, panels', 'A connection type, and sidebar panels.'],
              ]}
            />
          </Section>

          <Section id="steps" title="Workflow steps">
            <P>
              Declare a step in <code className={c}>contributes.steps</code> and give it code with{' '}
              <code className={c}>registerStep</code>. FilePilot draws its fields (so people don’t write code), fills in values like{' '}
              <code className={c}>{'{date}'}</code>, and gives your code the places chosen in it as{' '}
              <code className={c}>{'{ path, server }'}</code>. Your step may read and save only in those places.
            </P>
            <Table
              head={['Step field', 'Meaning']}
              rows={[
                ['id, title, description', 'What people see in the block library.'],
                ['group', 'Files, Find, Logic, Server, Messages or Advanced (default: “From plugins”).'],
                ['summary', 'How it reads in the editor, with {field} for values: "Clear the cache of {zone}".'],
                ['changes', 'true (default): a test run only says it would run. false: it only looks, and runs in test runs too.'],
                ['fields', 'What it asks for: { key, label, type, help?, placeholder?, default?, options?, pick?, sshOnly?, required? }'],
                ['type', 'text, textarea, number, select, toggle, secret, location (a place: pick file / folder / any), connection (a server).'],
              ]}
            />
            <Code copy>{`FilePilotAPI.registerStep('count-lines', async (params, ctx) => {
  const text = await ctx.readText(params.file.path);
  await ctx.log('It has ' + text.split('\\n').length + ' lines');
  return 'Done';            // shown as the step's result
});`}</Code>
            <P>Throw an error to make the step fail; the message shows in the workflow.</P>
                      <P>
              A step can give values to later steps: list them in the manifest as{' '}
              <code className={c}>{'"outputs": [{ "key": "gitCommit", "label": "The commit after pulling" }]'}</code> and return{' '}
              <code className={c}>{"{ message, values: { gitCommit: 'abc1234' } }"}</code>; later steps use <code className={c}>{'{gitCommit}'}</code>,
              and the token picker offers it. With <code className={c}>git</code>, a step may also change a repository (pull, commit, push):
              the step the person added is the consent, and the run's log lists each command.
            </P>
          </Section>

          <Section id="commands" title="Commands">
            <P>
              A command acts on files the user chose: in the right-click menu (<code className={c}>"file-menu"</code>, the default),
              the command palette (<code className={c}>"palette"</code>) and/or the Plugins menu of the toolbar (
              <code className={c}>"toolbar"</code>), as listed in <code className={c}>where</code>. <code className={c}>files</code> limits it to names like{' '}
              <code className={c}>*.jpg, *.png</code>; <code className={c}>folders: true</code> also offers it for folders, and <code className={c}>parentFolder: true</code> lets it work
              on the folder around what was chosen too (a site's folder when its <code className={c}>wp-config.php</code> is right-clicked;
              said when installing). A plugin's commands show with its own icon: alone as one
              row of the right-click menu, several in a submenu named after the plugin, where <code className={c}>icon</code> (a name from
              the list below) marks each one. When the selection fits, the toolbar's plugin button and the preview sidebar offer them too.
            </P>
            <P>
              <code className={c}>count</code> offers it only when that many are chosen (<code className={c}>2</code> for “Compare these
              two”). <code className={c}>on</code> limits where it is offered: <code className={c}>["sftp"]</code> for SSH servers only,{' '}
              <code className={c}>["local"]</code> for this computer, or other connection types (<code className={c}>"ftp"</code>,{' '}
              <code className={c}>"s3"</code>…). <code className={c}>here: true</code> also offers it for the folder you are in: in the menu of
              the empty space of a file list, and in the toolbar when nothing is selected (it gets that folder as its one file).{' '}
              <code className={c}>otherPane: true</code> also gives it the folder open in the other pane, as{' '}
              <code className={c}>ctx.otherPane</code> (<code className={c}>{'{ path, server, connection }'}</code>); read there with{' '}
              <code className={c}>{"ctx.list(ctx.otherPane.path, { pane: 'other' })"}</code>, e.g. to compare a file with the one of the
              same name.
            </P>
            <Code copy>{`FilePilotAPI.registerCommand('word-count', async (ctx) => {
  // ctx.files: [{ name, path, isDir, size }]; ctx.server: its server's name or null
  let words = 0;
  for (const f of ctx.files) words += (await ctx.readText(f.path)).split(/\\s+/).length;
  return words + ' words';   // shown to the user
});`}</Code>
            <P>
              A folder it was given (or a step’s folder field) can be looked into:{' '}
              <code className={c}>{'await ctx.list(folder.path)'}</code> gives its files and folders as{' '}
              <code className={c}>{'{ name, path, isDir, size }'}</code>, one level at a time; everything in it may be read. With{' '}
              <code className={c}>files:write</code> it may save new files next to them:{' '}
              <code className={c}>{"await ctx.writeFile(f.path + '.txt', 'text or Uint8Array')"}</code>. With{' '}
              <code className={c}>ssh</code> it may run commands on their server: <code className={c}>{"await ctx.ssh('uptime')"}</code>.
            </P>
            <h3 className="m-0 text-sm font-bold text-text-primary">Asking first, progress and the result</h3>
            <P>
              <code className={c}>ctx.ask(form)</code> asks before going on, in a FilePilot dialog with your fields (text, textarea,
              number, select, toggle, range). A select can be tiles with a hint each (<code className={c}>style: 'cards'</code>) or a
              row of buttons (<code className={c}>'buttons'</code>); <code className={c}>half</code> puts two fields side by side,{' '}
              <code className={c}>showIf</code> shows a field only for some answers of another, <code className={c}>more</code> tucks it
              under More options, and <code className={c}>facts</code> says what was chosen under the title.{' '}
              <code className={c}>remember</code> starts with the last answer. It gives the values, or{' '}
              <code className={c}>null</code> when the person cancels: then return without a result and FilePilot says nothing.{' '}
              <code className={c}>ctx.progress(done, total, text)</code> shows a card with a bar and Stop; it gives{' '}
              <code className={c}>false</code> once Stop is pressed (and file and SSH calls fail from then on). Return a title, figures,
              details or a link and the person gets a result window; a plain sentence is a short notice.
            </P>
            <Code copy>{`FilePilotAPI.registerCommand('resize', async (ctx) => {
  const answer = await ctx.ask({
    title: 'Resize pictures', submit: 'Resize', remember: 'resize',
    facts: [ctx.files.length + ' pictures'],          // short facts under the title
    fields: [
      { key: 'size', label: 'Size', type: 'select', style: 'cards', default: 'web', options: [
        { value: 'web', label: 'Web pages', hint: '1600 px' },
        { value: 'custom', label: 'Custom', hint: 'Your width' },
      ] },
      { key: 'width', label: 'Width', type: 'number', unit: 'px', half: true, default: 1200,
        showIf: { key: 'size', is: ['custom'] } },     // only while "Custom" is chosen
      { key: 'format', label: 'Save as', type: 'select', style: 'buttons', options: ['webp', 'jpeg'], default: 'webp' },
      { key: 'quality', label: 'Quality', type: 'range', min: 30, max: 100, default: 82 },
      { key: 'suffix', label: 'Add to the name', default: '-small', more: true },   // under More options
    ],
  });
  if (!answer) return;                              // cancelled
  const details = [];
  for (const [i, f] of ctx.files.entries()) {
    if (!(await ctx.progress(i, ctx.files.length, f.name))) break;   // Stop pressed
    details.push({ text: f.name + ' resized', status: 'ok' });
  }
  return {
    title: 'Pictures resized',
    stats: [{ label: 'Pictures', value: details.length }, { label: 'Smaller by', value: '75%' }],
    details,                                        // a line each; status ok, warn or error
    link: { label: 'About WebP', url: 'https://developers.google.com/speed/webp' },
  };
});`}</Code>
            <P>
              In workflow steps <code className={c}>ctx.progress</code> writes a line to the run’s log now and then, figures and details
              go to the log too, and <code className={c}>status: 'error'</code> fails the step. Steps cannot ask: give them fields.
            </P>
            <h3 className="m-0 text-sm font-bold text-text-primary">Websites</h3>
            <P>
              <code className={c}>ctx.connection</code> is the connection the files are on: its saved profile’s{' '}
              <code className={c}>id</code> (stable, unlike its name), <code className={c}>name</code> and{' '}
              <code className={c}>website</code> (<code className={c}>{'{ url, root }'}</code> from the connection’s settings → Website,
              or null; and <code className={c}>production</code>). Each file then has its <code className={c}>url</code> (null outside that folder). When a connection has no
              website, <code className={c}>await ctx.askWebsite({'{ url, root }'})</code> has FilePilot ask for it, with your suggestion
              filled in, and save it in the connection; it gives the website, or null when the person cancels.
            </P>
            <h3 className="m-0 text-sm font-bold text-text-primary">Changes on servers</h3>
            <P>
              With the <code className={c}>uploads</code> permission, <code className={c}>FilePilotAPI.onChange(handler)</code> hears about
              files uploaded, deleted, renamed or brought back from the bin on servers, a few seconds after the changes stop, in one
              batch (<code className={c}>onUpload</code>: uploads only). Each item has <code className={c}>change</code>,{' '}
              <code className={c}>path</code>, <code className={c}>isDir</code>, <code className={c}>url</code>, its{' '}
              <code className={c}>connection</code>, and for a rename <code className={c}>from</code> and <code className={c}>fromUrl</code>.
              Return a sentence to show it, or nothing to stay quiet. In workflow steps, <code className={c}>ctx.changed</code> lists the
              same for what earlier steps of the run changed (Copy, Sync, Move, Write, Delete, Rename), e.g. to clear a cache of just those
              files.
            </P>
          </Section>

          <Section id="keys" title="Keyboard shortcuts">
            <P>
              Give a command or a side panel a key in <code className={c}>manifest.json</code> with <code className={c}>"shortcut"</code>. A
              command's runs it on what is selected in the pane in front, as the command palette does (a <code className={c}>here</code> command
              runs on that folder when nothing is selected); a panel's shows it in the side panel. People see them in the command palette, the
              right-click menu and the list of keyboard shortcuts.
            </P>
            <Code copy>{`"contributes": { "commands": [
  { "id": "open-site-db", "title": "Open this site's database", "files": "wp-config.php", "shortcut": "Ctrl+Alt+D" }
] },
"panels": [{ "id": "databases", "title": "Databases", "shortcut": "Ctrl+Alt+B" }]`}</Code>
            <P>
              Ctrl or Alt and a key (a–z, 0–9 or one of <code className={c}>{", . / ; ' [ ] - = `"}</code>), with Shift if you like, or F1–F12 alone:
              letters alone would take people's typing. On a Mac, Ctrl means ⌘. FilePilot's own keys always come first, then the plugin
              installed first; a shortcut that is taken does nothing, and the plugin's page says why. Code editors and terminals keep their keys,
              and AltGr (which types @, € and the like on many keyboards) is never taken.
            </P>
            <P>
              Keys inside a panel while it has the keys are <code className={c}>data-shortcut</code> on a button (see Panels).
            </P>
          </Section>

          <Section id="previews" title="File previews">
            <P>
              A preview is HTML drawn in the preview sidebar for the extensions you list. It needs <code className={c}>files:read</code>{' '}
              (it reads the file shown; files over 5 MB are not previewed). Scripts, event attributes, frames and forms are removed.
            </P>
            <Code copy>{`FilePilotAPI.registerPreview('csv-table', (file) => {
  // file: { name, path, size, bytes (Uint8Array), text() }
  const rows = file.text().split('\\n').slice(0, 50);
  return '<table>' + rows.map((r) => '<tr><td>' + r + '</td></tr>').join('') + '</table>';
});`}</Code>
          </Section>

          <Section id="protocols" title="Connection types">
            <P>
              A connection type lets people connect to storage FilePilot doesn’t know. Declare <code className={c}>{'"protocol": { "scheme": "vault", "name": "My vault" }'}</code>{' '}
              and register an object with these functions (FilePilot calls them; files stream in chunks):
            </P>
            <Table
              head={['Function', 'Does']}
              rows={[
                ['connect(config)', 'Connect with the connection’s settings; return { capabilities: { can_rename, can_resume, … } }.'],
                ['disconnect()', 'Close it.'],
                ['listDir(path)', 'Return [{ name, path, entry_type: "file" | "directory" | "symlink", size, modified }].'],
                ['stat(path)', 'One entry like those of listDir.'],
                ['mkdir(path, recursive), rmdir(path, recursive)', 'Make or remove a folder.'],
                ['deleteFile(path), rename(from, to)', 'Delete or rename.'],
                ['readFile(path, offset, onChunk, onEnd, onError)', 'Send the file from offset: onChunk(Uint8Array) for each part, then onEnd().'],
                ['writeFileStart(path, offset, totalSize)', 'Return { writeChunk(bytes), writeEnd() } to receive an upload.'],
              ]}
            />
            <P>
              To have several open at once (FilePilot 0.9.1+), register <code className={c}>{'open(config, conn)'}</code> instead of connect:
              it returns one object per connection with the functions above, and <code className={c}>close()</code>. A panel opens it in a file
              tab with <code className={c}>{"ctx.openConnection({ title, options: { container: 'web' }, path: '/' })"}</code>, through the
              server the panel is for: then <code className={c}>{'conn.ssh(command)'}</code> runs there (needs <code className={c}>ssh</code>),
              which is how the Docker plugin shows a container's files. The object may show a note above the files,{' '}
              <code className={c}>{"banner: { text, tone: 'warn', actions: [{ id: 'restart', label: 'Restart web' }] }"}</code>; its
              buttons call <code className={c}>{'onAction(id)'}</code>, then the folder is listed again.
            </P>
          </Section>

          <Section id="panels" title="Panels">
            <P>
              A panel gets its own button in the sidebar’s activity bar and opens in the side panel, which the user can widen or open as a
              tab, so lay it out for about 250 pixels and up. Give it an <code className={c}>icon</code>: {PANEL_ICON_NAMES.join(', ')}
              (others show a panel icon). Declare it under <code className={c}>panels</code>, then register a{' '}
              <code className={c}>render()</code> that returns HTML. Buttons with <code className={c}>data-action</code> call{' '}
              <code className={c}>onAction(action, values)</code> with every named input; the panel is drawn again afterwards (return{' '}
              <code className={c}>false</code> to skip that).
            </P>
            <Code copy>{`let count = 0;
FilePilotAPI.registerPanel('counter', {
  title: 'Counter',
  render: () => '<p>Clicked ' + count + ' times</p><button data-action="add">Add one</button>',
  onAction: async (action) => { if (action === 'add') count++; },
});`}</Code>
            <h3 className="m-0 text-sm font-bold text-text-primary">In FilePilot’s look</h3>
            <P>
              Panels follow the theme, light or dark. Plain headings, paragraphs, buttons, inputs, tables and{' '}
              <code className={c}>&lt;details&gt;</code> already look like the app; these classes add the rest. Icons: write{' '}
              <code className={c}>{'<i data-icon="Cloud"></i>'}</code> with a name from the list above. A clicked button turns into a
              spinner until <code className={c}>onAction</code> is done; <code className={c}>data-confirm="Clear everything?"</code> asks
              first in FilePilot’s own dialog.
            </P>
            <Table
              head={['Class', 'What it is']}
              rows={[
                ['fp-card', 'A card (fp-card flat: on the panel’s colour); fp-card-title for its heading row.'],
                ['fp-stack, fp-row, fp-grid, fp-between, fp-spacer', 'Lay out: a column, a row that wraps, a grid of equal tiles, two ends, a gap that fills.'],
                ['button.primary / .danger / .quiet / .small / .icon / .wide', 'Button kinds and sizes. A plain button is the app’s ordinary button.'],
                ['fp-field + label + input + fp-hint', 'A field with its label above and a hint under it. fp-check: a checkbox with its words.'],
                ['fp-badge ok / warn / error / info', 'A small coloured label; fp-dot: a status light in the same colours.'],
                ['fp-stat, fp-stat-value, fp-stat-label', 'A figure with its label (94% · Served from cache).'],
                ['fp-tile ok / warn / error / info', 'An icon on a soft coloured square, for list rows and card heads.'],
                ['fp-list > li, fp-item-main, fp-item-title, fp-item-sub', 'A list in a box, a row each: icon, title and a line under it, something at the end.'],
                ['fp-table-box', 'A box around a table that scrolls sideways when narrow; td.num: figures aligned right.'],
                ['fp-notice ok / warn / error / info', 'A notice with an icon (its first child) and text.'],
                ['fp-empty', 'Nothing yet: an icon, a heading, a sentence, a button.'],
                ['progress (ok / warn / error)', 'A thin bar: <progress value="3" max="10">.'],
                ['fp-muted, fp-soft, fp-small, fp-mono, fp-truncate', 'Quieter text, smaller text, code font, one line with …'],
                ['li > button.fp-item, fp-chevron', 'A whole list row you click (data-action on the button), with a › at its end.'],
                ['button.fp-switch[role=switch][aria-checked]', 'A switch: give it data-action and aria-label; draw it again with aria-checked changed.'],
                ['fp-narrow / fp-wide', 'Shown only when the panel is narrow (the side bar) or 600 px and wider (opened in a tab): one panel, two layouts.'],
                ['input[data-filter="x"], [data-filter-item="x"], [data-filter-empty="x"]', 'Filter as you type, done by FilePilot: items whose text (or data-filter-text) lacks a typed word hide; the empty note shows when none is left.'],
                ['select or checkbox with data-action', 'Acts as soon as it changes, with the panel’s values.'],
                ['data-autofocus', 'The field the keys go to when the panel is drawn (e.g. a quick-open box).'],
                ['button[data-while-busy]', 'Shown only while another action of the panel runs, and clickable then, e.g. Stop: its action reaches the plugin while the first still runs (cancel what that one waits for). The panel is drawn again when the first ends.'],
                ['button[data-shortcut="ctrl+p"]', 'That key runs the button’s action while the panel has the keys (Ctrl, Alt, Shift and a key, or F1–F12).'],
                ['data-resize="list"', 'A part of a flex row (or column) people drag to size: FilePilot puts a handle on its edge and keeps the size, per panel, each time it is drawn. data-resize-edge: right (default), left, bottom or top; data-resize-min / data-resize-max in pixels. Double-click the handle for the plugin’s own size again; arrow keys work too.'],
                ['data-tip="…", fp-info, tip-below', 'A tooltip on hover and keyboard focus, drawn by FilePilot above the whole panel: no card or scrolling box cuts it off, and it moves to stay in the window. tip-below puts it under the element. fp-info is a small “i” to hang an explanation on (give it tabindex="0").'],
                ['data-tip-title="…", data-tip with lines', 'A tooltip as a small card (FilePilot 0.9.1): data-tip-title is its bold title, and each line of data-tip is a row: "Label⇥value" (a tab between them) for a label and its value, any other line a note. Text only, never HTML. Older FilePilot shows the lines as one paragraph.'],
                ['data-tip-sub, data-tip-tone, data-tip-tags', 'More of the card: a line under the title; its colour (ok, warn, error, info, brand or #rrggbb: the stripe on top, the dot, the tags); tags as small pills ("Fast, Stable").'],
                ['data-tip-part="id"', 'The card shows a copy of a part you drew, under its title, in place of data-tip’s lines: put it in the panel hidden, <div hidden id="…">…</div> (its first child may set its own display). Your styles and SVG apply; --tip-tone is the card’s colour. In the copy ids, data-action and tabindex are taken out and buttons and fields made inert, so draw without url(#id) references. Keep data-tip: it is what older FilePilot shows.'],
                ['fp-tabs > button[aria-selected]', 'A row of tabs inside the panel (each a button with data-action).'],
              ]}
            />
            <Code copy>{`render: () => \`
  <div class="fp-card">
    <div class="fp-between">
      <h2>shop.example.com</h2>
      <span class="fp-badge ok"><span class="fp-dot ok"></span> Active</span>
    </div>
    <div class="fp-grid">
      <div class="fp-stat"><span class="fp-stat-value">94%</span><span class="fp-stat-label">From cache</span></div>
    </div>
    <button class="primary" data-action="purge" data-confirm="Clear everything?">
      <i data-icon="RefreshCw"></i> Clear everything
    </button>
  </div>\``}</Code>
          </Section>

          <Section id="web" title="Calling the internet">
            <P>
              With the <code className={c}>network</code> permission, use <code className={c}>FilePilotAPI.http(url, {'{ method, headers, body }'})</code>{' '}
              to call an API or a webhook. FilePilot makes the request itself, so APIs that don’t allow browsers (Cloudflare, Slack
              webhooks) work. It reaches internet addresses only, never this computer or the local network, and returns{' '}
              <code className={c}>{'{ status, ok, headers, body }'}</code>.
            </P>
            <Code copy>{`const token = await FilePilotAPI.getSetting('token');
const res = await FilePilotAPI.http('https://api.example.com/purge', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ everything: true }),
});
if (!res.ok) throw new Error('The API answered ' + res.status);`}</Code>
          </Section>

          <Section id="programs" title="Opening programs">
            <P>
              With the <code className={c}>programs</code> permission a plugin opens programs on this computer: an SSH client, a terminal,
              an editor, a compare tool. FilePilot starts them itself, never through a shell, and asks the person the first time a plugin
              opens each program (they see the command line, and can take it back on the plugin's Permissions page). In a workflow,
              only programs already allowed open.
            </P>
            <Table
              head={['Call', 'What it does']}
              rows={[
                ["ctx.findProgram(['putty', '%ProgramFiles%\\PuTTY\\putty.exe'])", 'The first that is on this computer, as { path, name }, else null. Names are looked for on PATH; paths may use %VAR%, $VAR and ~.'],
                ['ctx.launch(program, args, options)', 'Starts it. Text arguments as they are, and files FilePilot makes (below). With { wait: true } it gets no window and resolves to { code, stdout, stderr } when it ends.'],
                ['{ password: true }', 'The connection’s password in a file only you can read (for PuTTY’s -pwfile). The plugin never sees it.'],
                ["{ key: 'ppk' } / { key: 'openssh' }", 'The connection’s private key as that kind of file: its own file when it already is, else a converted copy without its passphrase.'],
                ["{ file: 'cd /var/www', name: 'cd.sh' }", 'A file with this text (executable: true for a script a terminal runs; {{keyFile}} in it becomes the key’s path). All these files are deleted after keepFiles seconds (default 60).'],
                ['ctx.localCopy(path)', 'A file it was given as a file on this computer (a server’s file is downloaded), e.g. for a compare tool.'],
                ['ctx.connection.details', '{ protocol, host, port, user, auth, keyFormat, hasPassword, hostKey, jump, folder } of the connection the command runs on: its address, never its password.'],
                ['ctx.platform', '"windows", "mac" or "linux".'],
              ]}
            />
            <Code copy>{`FilePilotAPI.registerCommand('open', async (ctx) => {
  const d = ctx.connection.details;              // { host, port, user, auth, hostKey… }
  const putty = await ctx.findProgram([await FilePilotAPI.getSetting('putty') || 'putty',
    '%ProgramFiles%\\PuTTY\\putty.exe']);
  if (!putty) return { status: 'error', message: 'PuTTY is not installed' };
  const folder = ctx.files[0].path;
  await ctx.launch(putty.path, [
    '-ssh', d.user + '@' + d.host, '-P', String(d.port),
    ...(d.auth === 'key' ? ['-i', { key: 'ppk' }] : ['-pwfile', { password: true }]),
    '-t', '-m', { file: "cd '" + folder + "' && exec $SHELL -l", name: 'cd.sh' },
  ]);
});`}</Code>
            <P>
              A setting of type <code className={c}>program</code> gives the person a path field with Browse, for when{' '}
              <code className={c}>findProgram</code> finds nothing.
            </P>
          </Section>

          <Section id="routes" title="Routing connections">
            <P>
              With the <code className={c}>proxy</code> permission a plugin sends connections through a proxy it provides, such as
              Tor: <code className={c}>{"FilePilotAPI.setRoute({ label: 'Tor', host: '127.0.0.1', port: 9150, connections: [ids] })"}</code>, or{' '}
              <code className={c}>all: true</code>. FilePilot applies it to every connection it opens (SFTP, FTP, cloud storage, the SSH
              terminal, scheduled syncs, AI agents), marks them with the label, and while the proxy does not answer they fail rather than
              connect without it. <code className={c}>FilePilotAPI.connections()</code> lists the saved connections by name for the person
              to choose; <code className={c}>reconnect()</code> moves open ones onto the route (their tabs stay);{' '}
              <code className={c}>probeProxy(port)</code> says whether a SOCKS proxy answers on this computer;{' '}
              <code className={c}>{"http(url, { viaRoute: true })"}</code> asks the internet through the route (which address do servers see?).
            </P>
            <P>
              Tor gives each SOCKS user name its own circuit: set the route again with a new <code className={c}>username</code> and{' '}
              <code className={c}>{'reconnect({ renew: true })'}</code> for a new address. With <code className={c}>programs</code>,{' '}
              <code className={c}>startProgram(name, program, args)</code> keeps a program such as tor running without a window (FilePilot
              stops it when the plugin is turned off and when FilePilot closes), <code className={c}>programStatus(name)</code> gives its last
              lines, and <code className={c}>dataFolder()</code> a folder of the plugin's own for its state. A program starts in that folder,
              or with <code className={c}>{'{ cwd }'}</code> set to the program's own folder (where tor finds its bridge program by a relative path).
            </P>
            <P>
              FilePilot 0.9.1 and later: with <code className={c}>all: true</code>, <code className={c}>except: [ids]</code> lets some saved
              connections go directly (a server that refuses Tor) while every other, new ones too, stays on the route.{' '}
              <code className={c}>connections()</code> also says whether each is <code className={c}>open</code>, and its{' '}
              <code className={c}>failure</code>: why it last failed through your route, its address left out.{' '}
              <code className={c}>tryConnection(id)</code> connects a saved connection your route carries and closes it again:{' '}
              <code className={c}>{'{ ok }'}</code> or <code className={c}>{'{ ok: false, error }'}</code>, e.g. to try it on a new circuit.
            </P>
            <Code copy>{`const folder = await FilePilotAPI.dataFolder();
await FilePilotAPI.startProgram('tor', torPath, ['--SocksPort', '127.0.0.1:9350', '--DataDirectory', folder + '/tor']);
await FilePilotAPI.setRoute({ label: 'Tor', host: '127.0.0.1', port: 9350, username: 'circuit-1', all: true });
const st = await FilePilotAPI.programStatus('tor');   // { running, lines: ['… Bootstrapped 100% (done): Done'] }
const r = await FilePilotAPI.http('https://check.torproject.org/api/ip', { viaRoute: true });
JSON.parse(r.body);                                      // { IsTor: true, IP: '185.…' }`}</Code>
          </Section>

          <Section id="folders" title="Folder views and Git">
            <P>
              A folder view is a bar above the file list in the folders your manifest names:{' '}
              <code className={c}>{'"folderViews": [{ "id": "bar", "title": "Git", "has": ".git" }]'}</code> shows it in every folder that
              holds <code className={c}>.git</code> and in the folders inside it, on this computer and on SFTP servers. FilePilot finds those
              folders itself, so the plugin hears only of them. Draw it with{' '}
              <code className={c}>{'FilePilotAPI.registerFolderView(id, { render(ctx), onAction(action, values, ctx) })'}</code>: one compact
              row, like a panel's HTML. <code className={c}>ctx.folder</code> is <code className={c}>{'{ root, path, pane, server, connection }'}</code>.
            </P>
            <P>
              A panel with <code className={c}>{'"folderView": "bar"'}</code> in the manifest follows that folder: its render(ctx) gets the folder
              of the pane in front (or <code className={c}>ctx.folder</code> null). <code className={c}>{"ctx.openTab('history', { title, state })"}</code>{' '}
              opens a panel in a full-width tab for the folder, with a state of yours (<code className={c}>ctx.state</code>, e.g. the commit it shows).{' '}
              <code className={c}>{'ctx.showDiff({ title, fileName, left: { title, text }, right: { title, text } })'}</code> shows two texts in
              FilePilot's compare view.
            </P>
            <P>
              With the <code className={c}>git</code> permission, <code className={c}>{"ctx.git(['log', '-n', '50', '--format=%H%x1f%s'])"}</code> runs
              git in the folder (over SSH on a server) and gives <code className={c}>{'{ code, stdout, stderr }'}</code>. Reading (log, show, diff,
              status, blame, branch…) runs at once; pull, fetch, commit, checkout, push, add, merge and stash are shown to the person, who
              confirms each one. Options that point git at other files or programs (<code className={c}>-c</code>, <code className={c}>--output</code>,{' '}
              <code className={c}>--no-index</code>…) are refused, and tokens in remote addresses are left out of what git prints.
            </P>
          </Section>

          <Section id="grids" title="Spreadsheets in panels">
            <P>
              A panel can show a spreadsheet FilePilot runs itself: put <code className={c}>{'<fp-grid data-grid="rows"></fp-grid>'}</code> in its HTML
              and return <code className={c}>{'{ html, grids: { rows: { columns, rows, version, editable, insert, delete } } }'}</code> from render.
              People select cells and ranges, type or double-click to edit, drag the corner square to fill down, copy and paste (with Excel too),
              undo, resize columns, and right-click for more. Changes wait in the grid until Save; then onAction gets{' '}
              <code className={c}>grid-save</code> with <code className={c}>values.changes</code> (updates, inserts and deletes by row, and the <code className={c}>version</code> of the rows they are of: refuse them if you have read other rows since). Also{' '}
              <code className={c}>grid-preview</code> (show what Save will do in <code className={c}>preview</code>), <code className={c}>grid-sort</code>{' '}
              and <code className={c}>grid-filter</code>. Draw it again with a new <code className={c}>version</code> once the rows are new.
            </P>
            <P>
              A column chooses its editor: <code className={c}>options</code> (<code className={c}>{'[{ value, label }]'}</code>) gives a list,{' '}
              <code className={c}>nullable</code> offers NULL, <code className={c}>readOnly</code> keeps it as it is, and{' '}
              <code className={c}>ref</code> (another table&rsquo;s name) adds a ↗ link that sends <code className={c}>grid-ref</code> with{' '}
              <code className={c}>values.name</code> and <code className={c}>values.value</code>. Dates, times, yes/no and JSON get their own editors from the column&rsquo;s type.
            </P>
            <P>
              <code className={c}>{'<fp-code name="sql" data-language="sql" data-submit="run"></fp-code>'}</code> puts the app&rsquo;s code editor in a
              panel; its text arrives as <code className={c}>values.sql</code> and what is selected as <code className={c}>values.sql_selection</code>.
              Return <code className={c}>{'code: { sql: { language, completions } }'}</code> from render to offer words as people type.
            </P>
            <P>
              <code className={c}>{'<div class="fp-fill">'}</code> as the first element makes a panel fill its tab edge to edge, for an app-like layout;
              a text box with <code className={c}>{'data-submit="run"'}</code> runs that action on Enter (Ctrl+Enter in a text area).
            </P>
          </Section>

          <Section id="servers" title="Server panels and the terminal">
            <P>
              A panel with <code className={c}>{'"server": true'}</code> in the manifest follows the SSH server open in the pane in front (else
              in the other pane): its render(ctx) gets <code className={c}>{'ctx.connection'}</code> (<code className={c}>{'{ id, name, production }'}</code>,
              or null when no SSH server is open), and <code className={c}>ctx.ssh(command)</code> runs there. That is how a plugin shows what
              runs on a server, such as its Docker containers. <code className={c}>{"ctx.openTab('logs', { title, state, server: true })"}</code>{' '}
              opens a tab that stays with that server, and <code className={c}>{'ctx.openConnection(…)'}</code> opens your connection type through
              it (see Connection types).
            </P>
            <P>
              <code className={c}>{"ctx.terminal('docker exec -it web sh', { title: 'web' })"}</code> opens FilePilot's own SSH terminal on the
              server in a new tab and types the command once the shell is ready (needs <code className={c}>ssh</code>, only while the person is
              there). The terminal signs in with the connection's password or key; the plugin never sees them.
            </P>
          </Section>

          <Section id="databases" title="Databases">
            <P>
              With the <code className={c}>database</code> permission a plugin opens MySQL, MariaDB, PostgreSQL and SQLite databases (and MongoDB, below) through{' '}
              <code className={c}>FilePilotAPI.db</code>. <code className={c}>{"open({ engine, host, port, user, password, database, via })"}</code>{' '}
              connects directly, or with <code className={c}>via</code> (a saved SSH connection's id from <code className={c}>db.servers()</code>)
              through that server, so a database only the server can reach (127.0.0.1:3306) works from here. The person allows each server once.
              Keep passwords with <code className={c}>saveSecret</code> and open with <code className={c}>{"{ secret: 'name' }"}</code>: FilePilot
              reads the keychain, not the plugin.
            </P>
            <P>
              <code className={c}>{'query(handle, sql, params, { maxRows })'}</code> runs one or more statements and gives a result each:{' '}
              <code className={c}>{'{ columns, rows, rowCount, truncated, rowsAffected, lastInsertId }'}</code>. Each <code className={c}>?</code>{' '}
              outside strings and comments takes the next value of <code className={c}>params</code>, written as a literal nothing can break
              out of. Binary values come as <code className={c}>{'{ $bytes, size }'}</code>, very long text cut as{' '}
              <code className={c}>{'{ $text, size }'}</code>. <code className={c}>cancel(handle)</code> stops a running query on the server.
            </P>
            <P>
              <code className={c}>export</code> (CSV, JSON or INSERTs), <code className={c}>dump</code> (structure and data as SQL, .sql.gz) and{' '}
              <code className={c}>import</code> (a .sql file, MySQL DELIMITER and pg_dump COPY included) read and write files the person picks,
              with a progress card and Stop; FilePilot asks before an import. SQLite files are those the person chose (
              <code className={c}>db.pickFile()</code>, or a command run on the file with <code className={c}>ctx.openDatabase</code>); a file on
              a server is opened as a copy that <code className={c}>saveBack(handle)</code> puts back.
            </P>
            <P>
              <code className={c}>{'db.findConfigs(server)'}</code> reads the sites' database settings files on a server you may reach
              databases through (wp-config.php, .env, configuration.php), so a plugin can offer every site's database there.
            </P>
            <Code copy>{`const [server] = await FilePilotAPI.db.servers();
const db = await FilePilotAPI.db.open({ engine: 'mysql', via: server.id, host: '127.0.0.1', user: 'shop', secret: 'shop-db', database: 'shop' });
const [r] = await FilePilotAPI.db.query(db.handle, 'SELECT id, email FROM customers WHERE country = ? LIMIT 50', ['DE']);
r.columns;   // [{ name: 'id', type: 'INT' }, { name: 'email', type: 'VARCHAR' }]
r.rows;      // [[1, 'a@example.com'], …]
await FilePilotAPI.db.dump(db.handle, { name: 'shop' });   // the person picks where`}</Code>
            <P>
              In a workflow step nothing is asked (the workflow is the consent): <code className={c}>ctx.dumpDatabase</code> and{' '}
              <code className={c}>ctx.exportRows</code> write into a folder the step was given, <code className={c}>ctx.importDatabase(handle, {'{ from }'})</code>{' '}
              runs a .sql or .sql.gz file the step was given (e.g. an earlier step's backup), and{' '}
              <code className={c}>ctx.copyDatabase(from, to, {'{ tables }'})</code> copies one database into another of the same kind. Before
              importing or copying, FilePilot backs the database changed up into its backups (<code className={c}>backupName</code>, as{' '}
              <code className={c}>db.snapshots</code> lists them); a database on a production server only when the workflow may change
              production servers.
            </P>
            <P>
              <b>MongoDB</b> (FilePilot 0.9.1, the same permission): <code className={c}>FilePilotAPI.mongo</code>.{' '}
              <code className={c}>{"open({ uri | host, port, user, secret, authSource, tls, via, readOnly, production })"}</code> takes a{' '}
              <code className={c}>mongodb://</code> or <code className={c}>mongodb+srv://</code> address (Atlas) or a host, directly or with{' '}
              <code className={c}>via</code> through a saved SSH connection (a direct connection to the server it sees; Atlas only directly).
              Documents are extended JSON both ways: canonical out, so every type is kept (<code className={c}>{'{ $oid }'}</code>,{' '}
              <code className={c}>{'{ $date }'}</code>, <code className={c}>{'{ $numberInt }'}</code>, <code className={c}>{'{ $numberDecimal }'}</code>…),
              canonical or relaxed in. <code className={c}>databases</code>, <code className={c}>collections</code>, <code className={c}>find</code> (at most
              1000), <code className={c}>count</code>, <code className={c}>aggregate</code>, <code className={c}>insertOne</code> …{' '}
              <code className={c}>deleteMany</code> and <code className={c}>command</code> work on it; a <code className={c}>readOnly</code> connection
              refuses writes, writing pipelines ($out, $merge) and commands that change anything, and no plugin runs shutdown or the like.
            </P>
            <P>
              <code className={c}>export</code> (JSON, JSON lines, CSV with dotted columns), <code className={c}>import</code>,{' '}
              <code className={c}>backup</code> and <code className={c}>restore</code> (FilePilot's .mongo.gz: collections with their options,
              validators, indexes and views, every document's types) and <code className={c}>copy</code> use files the person picks, with a progress
              card and Stop; FilePilot asks before changing data. <code className={c}>{'snapshot(handle, { db, collections, filter })'}</code> keeps a
              backup in FilePilot's folder without asking (with a filter, only the documents about to change); steps use{' '}
              <code className={c}>ctx.openMongo</code>, <code className={c}>ctx.mongoBackup</code>, <code className={c}>mongoExport</code>,{' '}
              <code className={c}>mongoRestore</code>, <code className={c}>mongoImport</code> and <code className={c}>mongoCopy</code> as they do for SQL.
            </P>
            <Code copy>{`const m = await FilePilotAPI.mongo.open({ uri: 'mongodb+srv://shop@cluster0.x1y2z.mongodb.net/', secret: 'atlas' });
const docs = await FilePilotAPI.mongo.find(m.handle, 'shop', 'orders', { status: 'paid' }, { sort: { createdAt: -1 }, limit: 20 });
docs[0]._id;   // { $oid: '6768f1c2a91e4b0d3c8e21a3' }
// Change a document only if it is still as you read it:
const r = await FilePilotAPI.mongo.updateOne(m.handle, 'shop', 'orders', { _id: docs[0]._id, status: 'paid' }, { $set: { status: 'refunded' } });
if (r.matched === 0) { /* someone changed it meanwhile */ }`}</Code>
          </Section>

          <Section id="network" title="Network connections">
            <P>
              With the <code className={c}>sockets</code> permission (FilePilot 0.9.1) a plugin connects to any service and speaks its
              protocol itself: Redis, MQTT, SMTP, a game server, your own app. <code className={c}>{'FilePilotAPI.net.connect({ host, port, tls, via })'}</code>{' '}
              gives a connection to <code className={c}>write</code> text or bytes to, and <code className={c}>read</code>,{' '}
              <code className={c}>readExact(n)</code>, <code className={c}>readUntil(delimiter)</code> or <code className={c}>readLine()</code> from.
              FilePilot does the TLS, with the system's certificates (<code className={c}>insecureTls</code> for a self-signed one).
            </P>
            <P>
              Internet addresses connect at once. An address on this computer or the local network (localhost, 192.168…) is asked of the
              person once, for that address and port; FilePilot looks the name up itself and connects to the address it allowed. A service
              only a server reaches (its 127.0.0.1) goes through a saved SSH connection: <code className={c}>via</code> is its id (from{' '}
              <code className={c}>FilePilotAPI.net.servers()</code>, names only), and the person allows that server once. A plugin holds at most 32 connections; they close when it is turned off. Web services there
              need no protocol of your own: <code className={c}>{"FilePilotAPI.http('http://127.0.0.1:9200/_cat/indices', { via })"}</code>.
            </P>
            <Code copy>{`const s = await FilePilotAPI.net.connect({ host: 'cache.example.com', port: 6380, tls: true });
await s.write('*1\\r\\n$4\\r\\nPING\\r\\n');   // Redis's protocol, RESP
await s.readLine();                                  // '+PONG'
await s.close();`}</Code>
          </Section>

          <Section id="settings" title="Settings">
            <P>
              <code className={c}>registerSetting(key, options)</code> adds a field to the plugin’s Settings (its page in the Plugins
              view); listing it under <code className={c}>settings</code> in manifest.json does the same. Read it with{' '}
              <code className={c}>await FilePilotAPI.getSetting(key)</code>: what the user saved, else its default, else null. Save your own
              values with <code className={c}>saveSetting</code>.
            </P>
            <Table
              head={['Option', 'Meaning']}
              rows={[
                ['label, type, default', 'Types: text, password, number, boolean, select, textarea, program (a program’s path, with Browse).'],
                ['help, placeholder', 'A sentence under the field; an example inside it.'],
                ['link: { label, url }', 'A link after the hint, e.g. where a token is made (https only).'],
                ['required: true', 'Until it is filled in, the plugin’s page and its row say “Finish setting up”.'],
                ['group', 'A heading; fields of one group stay together.'],
                ['options', 'For select: a list, or async () => [...] to fill it when the settings open (e.g. the sites a token reaches).'],
              ]}
            />
            <P>
              Values of type <code className={c}>password</code> are kept in the system keychain (encrypted with the master password when
              there is one) and are removed with the plugin; other settings stay. For secrets you name yourself (a token per account),
              use <code className={c}>getSecret(name)</code> and <code className={c}>saveSecret(name, value)</code>: the keychain too. <code className={c}>registerCheck(fn)</code> adds a{' '}
              <b>Test settings</b> button: check the settings without changing anything and return a sentence, or{' '}
              <code className={c}>{"{ ok: false, message, details }"}</code> saying what to fix.
            </P>
            <Code copy>{`FilePilotAPI.registerSetting('token', {
  label: 'API token', type: 'password', required: true,
  help: 'It needs the permission Zone → Cache Purge.',
  link: { label: 'Create a token', url: 'https://dash.cloudflare.com/profile/api-tokens' },
});
FilePilotAPI.registerSetting('zone', {
  label: 'Site', type: 'select', required: true,
  options: async () => (await listZones()).map((z) => ({ value: z.id, label: z.name })),
});
FilePilotAPI.registerCheck(async () => {
  const zones = await listZones();               // throws with a clear message if the token is refused
  return 'Connected: the token reaches ' + zones.length + ' site(s)';
});`}</Code>
          </Section>

          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted -mb-8">The plugin kit (FilePilot 0.9.1)</div>

          <Section id="kit" title="Panel parts">
            <P>
              Beside its look, the kit has parts FilePilot draws and wires itself, so a plugin writes a tag and gives its data, never a
              tree, a chart or a menu of its own. <b>Plugins → ⋯ → Plugin kit</b> shows each one live: try its options, see what onAction
              gets, copy its code. Parts that show data take it from what <code className={c}>render()</code> returns, by the
              element’s name; the others are drawn from their own HTML.
            </P>
            <Table
              head={['Part', 'What it is']}
              rows={[
                ['<fp-tree data-tree="id">', 'A tree from render()’s trees[id]: what is open, chosen and ticked stays; children given \'later\' are asked for with tree-open:<id>.'],
                ['<fp-list data-list="id">', 'A long list from lists[id] ({ rows, total }): only what shows is drawn; data-more asks for the next ones.'],
                ['<fp-chart data-chart="id">', 'Lines, areas, bars, stacked bars, donuts, meters from charts[id], with a legend and a card on hover. <fp-spark values="…"> for a sparkline.'],
                ['<fp-json data-json="id">', 'A value folded open to a depth, its types in colour; data-ejson reads MongoDB’s extended JSON.'],
                ['<fp-log data-log="id">', 'Lines as a log: errors stand out, terminal colours kept, it follows new lines; data-tools adds find, Wrap, Follow.'],
                ['<fp-dialog heading open>', 'A dialog over the panel while it has open; Escape, ✕ and a click outside run data-close.'],
                ['data-menu, <fp-menu id>', 'A menu under its button (icons, keys, ticks, submenus); data-context-menu opens it on a right-click, with values.context.'],
                ['data-popover, <fp-popover id>', 'A small form under its button.'],
                ['data-required, data-min, data-pattern…', 'Fields that check themselves before a primary button’s action: onAction never sees a bad form.'],
                ['<fp-segmented>, <fp-chips>, <fp-pager>, <fp-steps>', 'One of a few choices, tags, pages, set-up steps.'],
                ['<fp-markdown>, <fp-skeleton>, <fp-meter>, <fp-drop>', 'Text as Markdown (safely), loading lines, a meter, files dropped on the panel (values.files, readable in that action).'],
                ['.fp-timeline, dl.fp-props, [data-copy], .fp-tabs > button[data-close]', 'A timeline, labels and values, a copy button, tabs that close.'],
              ]}
            />
            <Code copy>{`FilePilotAPI.registerPanel('files', {
  title: 'Files',
  render: () => ({
    html: '<fp-tree data-tree="site" data-action="open" data-checkboxes></fp-tree>',
    trees: { site: [{ id: 'public', label: 'public', icon: 'Folder', children: 'later' }] },
  }),
  onAction: async (action, values) => {
    // 'tree-open:public' → give its children in the next render; 'open:<id>' when one is chosen
    // values.site: the ticked ids
    return { toast: { text: 'Done', tone: 'ok' } }; // optional: a toast after the action
  },
});`}</Code>
          </Section>

          <Section id="look" title="Your own look">
            <P>
              Panels start in FilePilot’s look, light or dark as the app is. A plugin makes them its own in three ways, from the lightest:
              its colour (<code className={c}>"accent"</code> in the manifest), the kit’s tokens in a <code className={c}>&lt;style&gt;</code> of
              its HTML, and the options of each part. <b>Plugin kit → Theme</b> tries them live and writes the style to copy.
            </P>
            <Code copy>{`render: () => \`<style>
  :host {
    --fp-accent: #7c3aed;     /* or "accent" in the manifest */
    --fp-radius: 4px;         /* corners: --fp-radius-md and -lg follow */
    --fp-font-size: 12.5px;
  }
</style>
<div class="fp-compact">…your panel…</div>\`,`}</Code>
            <Table
              head={['Token', 'What it sets']}
              rows={[
                ['--fp-accent, --fp-brand', 'Primary buttons, what is chosen, focus rings, icons'],
                ['--fp-radius, --fp-radius-md, --fp-radius-lg', 'Corners: controls, cards, dialogs'],
                ['--fp-font, --fp-font-mono, --fp-font-size', 'Text'],
                ['--fp-control-h, --fp-control-h-sm, --fp-row-h', 'Buttons and fields; rows of trees, lists and menus'],
                ['--fp-pad, --fp-gap', 'The panel’s padding; the space between its parts'],
                ['--fp-shadow', 'Menus, popovers, dialogs'],
                ['--fp-chart-1 … --fp-chart-6', 'The colours of chart series without a tone of their own'],
                ['class="fp-compact" | "fp-comfortable"', 'The density: on the first element, of the whole panel; on any other, of that part'],
              ]}
            />
            <P>
              Set on <code className={c}>:host</code> a token holds for the whole panel; set on an element (<code className={c}>style="--fp-row-h: 34px"</code>)
              only for that part. Errors, warnings and the light or dark theme stay FilePilot’s, so a panel still reads as part of the app.
            </P>
            <Table
              head={['Part', 'Its options']}
              rows={[
                ['<fp-list>', 'columns: [{ key, title, width, align, sort }] and row cells (a table; a header click sorts, data-sort="sort" leaves it to you); actions: buttons on each row (<id>:<row id>); a row’s badgeColor ("#rrggbb"); data-multiple; data-row-menu="menu"'],
                ['<fp-tree>', 'trees[id] = { nodes, actions } (buttons on each node); a node’s badge, tone, badgeColor and own actions; data-lines (guide lines), data-indent; data-folders="toggle" (a click opens a folder); data-row-menu'],
                ['<fp-chart>', 'A series’ color ("#rrggbb"); lines: [{ value, label, tone }] across it; smooth; legend: false; grid: false; data-action="point" (point:<index>, values.x)'],
                ['<fp-dialog>', 'data-size="sm | md | lg | full"; data-placement="right" (a drawer); data-no-dismiss (a click outside keeps it)'],
                ['data-menu, data-popover', 'data-align="end": lined up with the button’s right edge'],
                ['<fp-json>, <fp-log>', 'data-tools: expand, collapse and copy; find, a level filter (all, warnings, errors), wrap and follow'],
                ['<fp-segmented>', 'Options as value:Label:Icon (value::Icon shows the icon only, its label as a tip); data-size="small"'],
              ]}
            />
          </Section>

          <Section id="ui" title="Dialogs, toasts and quick picks">
            <P>
              <code className={c}>FilePilotAPI.ui</code> shows FilePilot’s own dialogs from anywhere in a plugin: a panel, a timer, an
              event. Each says which plugin asks; one question at a time.
            </P>
            <Code copy>{`const { ok, checked } = await FilePilotAPI.ui.confirm({ title: 'Flush the cache?', text: 'Its keys go.', danger: true, confirmLabel: 'Flush', checkbox: 'Keep sessions' });
const values = await FilePilotAPI.ui.form({ title: 'New check', fields: [{ key: 'url', label: 'Address', type: 'text', required: true }] }); // as ctx.ask
const id = await FilePilotAPI.ui.pick({ placeholder: 'Choose a server', items: [{ id: 'web', title: 'prod-web', sub: 'production', icon: 'Server' }] });
const choice = await FilePilotAPI.ui.toast({ title: 'mail is down', text: 'No answer for 4 minutes.', tone: 'error', actions: [{ id: 'open', label: 'Open it' }] });
await FilePilotAPI.ui.openLink('https://status.example.com');   // http(s) or mailto, one every 2 seconds
await FilePilotAPI.ui.copy('https://status.example.com');`}</Code>
          </Section>

          <Section id="storage" title="Storage">
            <P>
              JSON values by name, kept with the plugin and removed with it: lists, what was last chosen, caches. Up to 1 MB a value,
              500 names and 5 MB in all. For a secret (a token, a password), use <code className={c}>saveSecret</code>: it goes to the
              system keychain.
            </P>
            <Code copy>{`const checks = await FilePilotAPI.storage.get('checks', []);
checks.push({ url, every: 5 });
await FilePilotAPI.storage.set('checks', checks);   // undefined removes it
await FilePilotAPI.storage.delete('old');
const names = await FilePilotAPI.storage.keys();`}</Code>
          </Section>

          <Section id="frame" title="Badges and the status bar">
            <P>
              A count (or a short word) on a panel’s button in the activity bar, its title now, and up to 3 items in the status bar;
              clicking an item opens the panel or runs the command it names. They go when the plugin is turned off.
            </P>
            <Code copy>{`await FilePilotAPI.panel('checks').setBadge(1, 'error');   // null, 0 or '' removes it
await FilePilotAPI.panel('checks').setTitle('Uptime · 1 down');
await FilePilotAPI.statusBar.set('down', { text: '1 down', icon: 'Activity', tone: 'error', tip: 'mail.example.com', panel: 'checks' });
await FilePilotAPI.statusBar.remove('down');`}</Code>
          </Section>

          <Section id="events" title="App events and file marks">
            <P>
              <code className={c}>FilePilotAPI.events.on</code> hears what happens in FilePilot. Following the file list needs{' '}
              <code className={c}>files:read</code>; connections need <code className={c}>files:read</code>,{' '}
              <code className={c}>ssh</code> or <code className={c}>proxy</code> (names only, never addresses).
            </P>
            <Table
              head={['Event', 'With']}
              rows={[
                ['theme-changed', '{ theme: \'dark\' | \'light\' }'],
                ['connection-opened, connection-closed', '{ id, name, protocol }'],
                ['folder-changed', '{ pane, connection, path }'],
                ['selection-changed', '{ pane, connection, paths } (at most 500)'],
              ]}
            />
            <P>
              <code className={c}>registerDecorations</code> puts small marks after file names in the file list (needs{' '}
              <code className={c}>files:read</code>): it is asked for each folder a pane shows, its first 2,000 entries by name, and
              answers within 3 seconds.
            </P>
            <Code copy>{`FilePilotAPI.events.on('folder-changed', ({ pane, path }) => FilePilotAPI.refreshPanel('main'));
await FilePilotAPI.registerDecorations(({ connection, path, files }) =>
  files.filter((f) => f.name === '.env').map((f) => ({ name: f.name, badge: 'secret', tone: 'info', tip: 'Holds passwords' })),
);`}</Code>
          </Section>

          <Section id="pickers" title="Files people pick">
            <P>
              In a panel or a command, the person picks a file or a folder on this computer, and the plugin may read it in that run (with{' '}
              <code className={c}>files:read</code>), or picks where to save something (with <code className={c}>files:write</code>).
              Files dropped on an <code className={c}>&lt;fp-drop&gt;</code> may be read the same way.
            </P>
            <Code copy>{`const file = await ctx.pickFile({ title: 'Choose a backup', extensions: ['sql', 'gz'] });
if (file) rows = parse(await ctx.readText(file.path));
const folder = await ctx.pickFolder();
const saved = await ctx.saveFile('report.csv', csv, { extensions: ['csv'] });   // { path, name } or null`}</Code>
          </Section>

          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted -mb-8">Testing and publishing</div>

          <Section id="debug" title="Testing and debugging">
            <ul className="list-disc pl-5 space-y-1.5 text-[13px] text-text-secondary">
              <li>
                <code className={c}>FilePilotAPI.log('info', …)</code> and <code className={c}>ctx.log(…)</code> write to the plugin’s log in
                its page (Plugins view → your plugin → Log). Errors that stop your plugin from loading show there too, and in the list.
              </li>
              <li>
                The plugin’s page has an <b>Inspector</b> (FilePilot 0.9.1): every call it makes to FilePilot and everything FilePilot asks
                of it (panels drawn, actions, steps, events), with how long each took. A call that failed says why, a missing permission
                by name, and which line of your code made it. It records while it is open, and always for plugins you are developing.
              </li>
              <li>A step’s log lines also appear in the workflow’s run log.</li>
              <li>Test workflow steps with Test run: steps with “changes”: false run; others say they would.</li>
              <li>
                Without FilePilot: the plugin starter’s <code className={c}>npm test</code> runs your steps, commands, previews and
                panels against files in memory, with the same permissions and file rules, and stand-ins for dialogs, storage, events,
                databases and network connections. <code className={c}>npm run preview</code> draws your panels as FilePilot does, dark
                and light, in a browser; <code className={c}>npm run check</code> finds permissions you ask for but never use, or use
                without asking.
              </li>
              <li>
                A call your plugin may not make fails with a clear message (“may only read the files it was given”), so you see at once
                what permission or place is missing.
              </li>
            </ul>
          </Section>

          <Section id="publish" title="Publishing">
            <ol className="list-decimal pl-5 space-y-2 text-[13px] text-text-secondary leading-relaxed">
              <li>Zip the plugin folder (manifest.json at the top, or in one folder inside the zip).</li>
              <li>Publish the zip, for example as a GitHub release asset, and note its SHA-256.</li>
              <li>
                Add an entry to the catalogue’s <code className={c}>registry.json</code> with a pull request: id, name, version, the https
                download link, its sha256 and the permissions it asks for. Maintainers review it; “verified” is set only after reading the
                code of that exact version.
              </li>
            </ol>
          </Section>

          <Section id="api" title="The whole API">
            <P>
              This is also the file filepilot-plugin.d.ts that “New plugin…” puts in your folder, and the npm package
              filepilot-plugin-types.
            </P>
            <Code copy>{PLUGIN_TYPES}</Code>
          </Section>
        </div>
      </div>
    </div>
  );
}
