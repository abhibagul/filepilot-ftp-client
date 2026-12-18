/**
 * The files of a new plugin ("New plugin…"), and the type definitions of
 * FilePilotAPI for plugin authors' editors. Both come from packages/: the
 * published types (filepilot-plugin-types) and the starter repository, so
 * the app, npm and the template never differ. The guide shows the same.
 */
import PLUGIN_TYPES_FILE from '../../packages/plugin-types/index.d.ts?raw';
import STARTER_MANIFEST from '../../packages/plugin-starter/manifest.json?raw';
import STARTER_INDEX from '../../packages/plugin-starter/index.js?raw';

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

/** manifest.json, index.js, README.md, the types and jsconfig.json, for a working first plugin. */
export function starterFiles(name: string): Record<string, string> {
  const slug = slugify(name);
  const manifest = { ...JSON.parse(STARTER_MANIFEST), id: `local.${slug}`, name };

  // The starter's code with its name; the types sit next to it (no npm here).
  const index = STARTER_INDEX.replace(/^\/\/ My plugin: a FilePilot plugin\./m, `// ${name}: a FilePilot plugin.`).replace(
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
