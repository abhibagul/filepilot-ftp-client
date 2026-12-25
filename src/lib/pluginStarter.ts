/**
 * The files of a new plugin ("New plugin…"), and the type definitions of
 * FilePilotAPI for plugin authors' editors. Both come from packages/: the
 * published types (filepilot-plugin-types) and the starter repository, so
 * the app, npm and the template never differ. The guide shows the same.
 */
import PLUGIN_TYPES_FILE from '../../packages/plugin-types/index.d.ts?raw';
import STARTER_MANIFEST from '../../packages/plugin-starter/manifest.json?raw';
import STARTER_INDEX from '../../packages/plugin-starter/index.js?raw';
import PANEL_MANIFEST from '../../packages/plugin-starter/templates/panel/manifest.json?raw';
import PANEL_INDEX from '../../packages/plugin-starter/templates/panel/index.js?raw';
import SERVICE_MANIFEST from '../../packages/plugin-starter/templates/service/manifest.json?raw';
import SERVICE_INDEX from '../../packages/plugin-starter/templates/service/index.js?raw';
import CONNECTION_MANIFEST from '../../packages/plugin-starter/templates/connection/manifest.json?raw';
import CONNECTION_INDEX from '../../packages/plugin-starter/templates/connection/index.js?raw';
import PREVIEW_MANIFEST from '../../packages/plugin-starter/templates/preview/manifest.json?raw';
import PREVIEW_INDEX from '../../packages/plugin-starter/templates/preview/index.js?raw';
import BLANK_MANIFEST from '../../packages/plugin-starter/templates/blank/manifest.json?raw';
import BLANK_INDEX from '../../packages/plugin-starter/templates/blank/index.js?raw';

export type TemplateId = 'panel' | 'steps' | 'service' | 'connection' | 'preview' | 'blank';

/** The kinds of plugin "New plugin…" makes (the same in the starter repository's templates/). */
export const TEMPLATES: { id: TemplateId; title: string; text: string; icon: string; files: string[] }[] = [
  { id: 'panel', title: 'Panel app', text: 'A side panel and a tab: a list, a dialog, a menu, things kept with the plugin', icon: 'LayoutPanelLeft', files: ['src: a panel, a tab, a dialog'] },
  { id: 'steps', title: 'Workflow steps', text: 'A workflow block, a right-click command and a file preview', icon: 'Workflow', files: ['a step, a command, a preview'] },
  { id: 'service', title: 'Service over the network', text: 'Talk to your own app or a server’s service in its protocol', icon: 'Network', files: ['a console over FilePilotAPI.net'] },
  { id: 'connection', title: 'Connection type', text: 'A service’s files in the file pane, like a server’s', icon: 'Server', files: ['a connection type'] },
  { id: 'preview', title: 'File preview', text: 'Show a kind of file in the preview sidebar', icon: 'Eye', files: ['a preview of .csv files'] },
  { id: 'blank', title: 'Blank', text: 'manifest.json and an empty index.js', icon: 'FileText', files: [] },
];

const SOURCES: Record<TemplateId, [string, string]> = {
  steps: [STARTER_MANIFEST, STARTER_INDEX],
  panel: [PANEL_MANIFEST, PANEL_INDEX],
  service: [SERVICE_MANIFEST, SERVICE_INDEX],
  connection: [CONNECTION_MANIFEST, CONNECTION_INDEX],
  preview: [PREVIEW_MANIFEST, PREVIEW_INDEX],
  blank: [BLANK_MANIFEST, BLANK_INDEX],
};

/** The permissions a template's plugin asks for. */
export const templatePermissions = (template: TemplateId): string[] => JSON.parse(SOURCES[template][0]).permissions ?? [];

/** FilePilotAPI as plugins see it (also written as filepilot-plugin.d.ts). */
export const PLUGIN_TYPES = PLUGIN_TYPES_FILE;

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

/** manifest.json, index.js, README.md, the types and jsconfig.json, for a working first plugin of that kind. */
export function starterFiles(name: string, template: TemplateId = 'steps', id?: string): Record<string, string> {
  const slug = slugify(name);
  const [manifestText, indexText] = SOURCES[template];
  const manifest = { ...JSON.parse(manifestText), id: id || `local.${slug}`, name };
  // The first panel takes the plugin's name.
  if (Array.isArray(manifest.panels) && manifest.panels[0]) manifest.panels[0] = { ...manifest.panels[0], title: name };
  if (manifest.protocol) manifest.protocol = { ...manifest.protocol, name };

  // The starter's code with its name; the types sit next to it (no npm here).
  const index = indexText.replace(/^\/\/ My plugin: a FilePilot plugin\./m, `// ${name}: a FilePilot plugin.`).replace(
    /^\/\/ The API: FilePilotAPI \(types in filepilot-plugin-types;/m,
    '// The API: FilePilotAPI (types in filepilot-plugin.d.ts;',
  );

  const readme = `# ${name}

A FilePilot plugin.

- \`manifest.json\` says what it adds (contributes) and what it may do (permissions).
- \`index.js\` is its code; FilePilot reloads it when you save.
- \`filepilot-plugin.d.ts\` gives your editor the FilePilotAPI types.

For tests and a release workflow, start from the plugin starter repository instead
(https://github.com/abhibagul/filepilot-plugin-starter): it has the same plugin.

To share it: zip this folder, publish the zip (e.g. a GitHub release) and add it to a plugin
catalogue (see the guide, "Publishing").
`;

  return {
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.js': index,
    'README.md': readme,
    'filepilot-plugin.d.ts': PLUGIN_TYPES,
    // So editors check index.js against the types beside it.
    'jsconfig.json': `${JSON.stringify(
      { compilerOptions: { checkJs: true, noEmit: true, target: 'ES2022', lib: ['ES2022', 'WebWorker'], types: [] }, files: ['index.js', 'filepilot-plugin.d.ts'] },
      null,
      2,
    )}\n`,
  };
}
