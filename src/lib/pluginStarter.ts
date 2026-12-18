/**
 * The files of a new plugin ("New plugin…"), and the type definitions of
 * FilePilotAPI for plugin authors' editors. The guide shows the same.
 */

/** FilePilotAPI as plugins see it (also written as filepilot-plugin.d.ts). */
export const PLUGIN_TYPES = `// FilePilot plugin API. Put this file next to your index.js for editor help.
// Guide: FilePilot → Settings → Plugins → Guide.

/** A file or folder a step or command was given. */
interface PluginFile {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
}

/** What a step or command may use while it runs. Every call is checked. */
interface PluginContext {
  /** Write a line to the run log (workflows) or the plugin's log. */
  log(message: string): Promise<void>;
  /** Read a file you were given (needs "files:read"). */
  readFile(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  /** Save a file next to the files you were given (needs "files:write"). */
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  /** Run a shell command on the server you were given (needs "ssh"; the user allows it once per server). */
  ssh(command: string): Promise<string>;
}

interface StepContext extends PluginContext {
  /** A test run: say what you would do, change nothing (only steps with "changes": false are called in test runs). */
  testRun: boolean;
}

interface CommandContext extends PluginContext {
  /** The files the user chose. */
  files: PluginFile[];
  /** The server they are on (its name), or null for this computer. */
  server: string | null;
}

interface PreviewFile {
  name: string;
  path: string;
  size: number;
  bytes: Uint8Array;
  /** The bytes as UTF-8 text. */
  text(): string;
}

/** A step's values: text with {values} filled in, places as { path, server }. */
type StepParams = Record<string, any>;
/** What a step or command reports: a message, or nothing. */
type Outcome = string | { message?: string } | void;

declare const FilePilotAPI: {
  /** A workflow step listed in manifest.json "contributes.steps". */
  registerStep(id: string, run: (params: StepParams, ctx: StepContext) => Promise<Outcome> | Outcome): void;
  /** A command listed in "contributes.commands" (right-click menu of files, command palette). */
  registerCommand(id: string, run: (ctx: CommandContext) => Promise<Outcome> | Outcome): void;
  /** A file preview listed in "contributes.previews": return HTML (no scripts). */
  registerPreview(id: string, render: (file: PreviewFile) => Promise<string> | string): void;
  /** A connection type (manifest "protocol"). */
  registerProtocol(scheme: string, handler: object): void;
  /** A panel (manifest "panels"): render() returns HTML; buttons with data-action call onAction. */
  registerPanel(id: string, options: { title: string; icon?: string; render(): Promise<string> | string; onAction?(action: string, values: Record<string, string | boolean>): any }): void;
  registerSetting(key: string, options: { label: string; type?: 'text' | 'password' | 'number' | 'boolean'; default?: unknown }): void;
  getSetting(key: string): Promise<string | null>;
  saveSetting(key: string, value: string): Promise<void>;
  /** A short message in FilePilot. */
  notify(title: string, body?: string): Promise<void>;
  /**
   * A web request made by FilePilot (needs "network"). Unlike fetch(), it is
   * not blocked by browser cross-site rules, so any API or webhook works.
   * Only internet addresses: never this computer or the local network.
   */
  http(url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; ok: boolean; headers: Record<string, string>; body: string }>;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  refreshPanel(id: string): void;
};
`;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 40) || 'my-plugin'
  );
}

/** manifest.json, index.js, README.md and the types, for a working first plugin. */
export function starterFiles(name: string): Record<string, string> {
  const slug = slugify(name);
  const manifest = {
    id: `local.${slug}`,
    name,
    version: '0.1.0',
    description: 'What this plugin does, in one line.',
    author: '',
    entry: 'index.js',
    permissions: ['files:read'],
    contributes: {
      steps: [
        {
          id: 'count-lines',
          title: 'Count lines',
          description: 'Counts the lines of a text file and writes the number to the run log.',
          group: 'Files',
          summary: 'Count the lines of {file}',
          changes: false,
          fields: [{ key: 'file', label: 'File', type: 'location', pick: 'file' }],
        },
      ],
      commands: [{ id: 'word-count', title: 'Count words', where: ['file-menu', 'palette', 'toolbar'], files: '*.txt, *.md' }],
      previews: [{ id: 'csv-table', title: 'Table', extensions: ['csv'] }],
    },
  };

  const index = `// ${name}: a FilePilot plugin.
// FilePilot reloads it every time you save this file.
// Guide and API: Settings → Plugins → Guide (also filepilot-plugin.d.ts).

// A workflow step (listed in manifest.json under contributes.steps).
// params.file is the place chosen in the step: { path, server }.
FilePilotAPI.registerStep('count-lines', async (params, ctx) => {
  const text = await ctx.readText(params.file.path);
  const lines = text.split('\\n').length;
  await ctx.log(params.file.path + ' has ' + lines + ' lines');
  return lines + ' lines';
});

// A command in the right-click menu of .txt and .md files.
FilePilotAPI.registerCommand('word-count', async (ctx) => {
  let words = 0;
  for (const file of ctx.files) {
    const text = await ctx.readText(file.path);
    words += text.split(/\\s+/).filter(Boolean).length;
  }
  return words + ' words in ' + ctx.files.length + ' file(s)';
});

// A preview of .csv files: return HTML (no scripts; it is shown in the preview sidebar).
FilePilotAPI.registerPreview('csv-table', (file) => {
  const rows = file.text().split(/\\r?\\n/).filter(Boolean).slice(0, 50);
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const cells = (row, tag) => row.split(',').map((c) => '<' + tag + '>' + esc(c) + '</' + tag + '>').join('');
  return '<table>' + rows.map((r, i) => '<tr>' + cells(r, i === 0 ? 'th' : 'td') + '</tr>').join('') + '</table>';
});
`;

  const readme = `# ${name}

A FilePilot plugin.

- \`manifest.json\` says what it adds (contributes) and what it may do (permissions).
- \`index.js\` is its code; FilePilot reloads it when you save.
- \`filepilot-plugin.d.ts\` gives your editor the FilePilotAPI types.

To share it: zip this folder, publish the zip (e.g. a GitHub release) and add it to a plugin
catalogue (see the guide, "Publishing").
`;

  return {
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.js': index,
    'README.md': readme,
    'filepilot-plugin.d.ts': PLUGIN_TYPES,
  };
}
